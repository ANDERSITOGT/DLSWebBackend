import { Router } from "express";
import { finDelDiaGT, parsearFechaNegocioOpcional } from "../../core/tiempo";
import { authenticateToken, AuthRequest } from "../../core/middlewares/auth";
import { CosechasError, responderErrorCosechas } from "./cosechasErrors";
import { soloCosechas } from "./cosechasAuth";
import {
  boletasCosechaService,
  CrearBoletaCosechaInput,
  CrearDesgloseInput,
  EditarBoletaCosechaInput,
  FiltrosBoletaCosecha,
} from "./boletasCosechaService";

const router = Router();
const ESTADOS = ["PENDIENTE", "DESGLOSADA", "LIQUIDADA", "ANULADA"] as const;

function campo(body: Record<string, unknown>, camel: string, snake: string): unknown {
  if (Object.prototype.hasOwnProperty.call(body, camel)) return body[camel];
  return body[snake];
}

function tieneCampo(body: Record<string, unknown>, camel: string, snake: string): boolean {
  return Object.prototype.hasOwnProperty.call(body, camel) ||
    Object.prototype.hasOwnProperty.call(body, snake);
}

function textoOpcional(value: unknown, campoNombre: string): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") {
    throw new CosechasError(`El campo ${campoNombre} debe ser texto.`, 400, "CAMPO_INVALIDO");
  }
  return value;
}

function decimalOpcional(
  value: unknown,
  campoNombre: string,
  permitirCero = true,
): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value === "string" && value.trim() === "") {
    throw new CosechasError(`El campo ${campoNombre} debe ser numérico.`, 400, "CAMPO_INVALIDO");
  }
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || (!permitirCero && number === 0)) {
    throw new CosechasError(`El campo ${campoNombre} debe ser un número válido.`, 400, "CAMPO_INVALIDO");
  }
  return number;
}

function fechaRequerida(value: unknown, campoNombre: string): Date {
  if (typeof value !== "string" && !(value instanceof Date)) {
    throw new CosechasError(`El campo ${campoNombre} es obligatorio.`, 400, "CAMPO_REQUERIDO");
  }
  const fecha = parsearFechaNegocioOpcional(value, false);
  if (!fecha) {
    throw new CosechasError(`El campo ${campoNombre} no es una fecha válida.`, 400, "FECHA_INVALIDA");
  }
  return fecha;
}

function queryTexto(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function parsearFechaFiltro(value: unknown, campoNombre: string, fin = false): Date | undefined {
  const texto = queryTexto(value);
  if (!texto) return undefined;
  const fecha = parsearFechaNegocioOpcional(texto, false);
  if (!fecha) {
    throw new CosechasError(`El filtro ${campoNombre} no es una fecha válida.`, 400, "FECHA_INVALIDA");
  }
  return fin ? finDelDiaGT(fecha) : fecha;
}

function paginacion(pageRaw: unknown, limitRaw: unknown) {
  const page = pageRaw === undefined ? 1 : Number(pageRaw);
  const limit = limitRaw === undefined ? 20 : Number(limitRaw);
  if (!Number.isInteger(page) || page < 1) {
    throw new CosechasError("page debe ser un entero mayor que cero.", 400, "PAGINACION_INVALIDA");
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new CosechasError("limit debe ser un entero entre 1 y 100.", 400, "PAGINACION_INVALIDA");
  }
  return { page, limit };
}

function leerFiltros(req: AuthRequest): FiltrosBoletaCosecha {
  const { page, limit } = paginacion(req.query.page, req.query.limit);
  const estado = queryTexto(req.query.estado);
  if (estado && !ESTADOS.includes(estado as (typeof ESTADOS)[number])) {
    throw new CosechasError("El filtro estado no es válido.", 400, "ESTADO_BOLETA_INVALIDO");
  }

  const soloPendientesRaw = queryTexto(req.query.soloPendientes);
  if (soloPendientesRaw && !["true", "false"].includes(soloPendientesRaw.toLowerCase())) {
    throw new CosechasError("soloPendientes debe ser true o false.", 400, "FILTRO_INVALIDO");
  }
  const fechaInicio = parsearFechaFiltro(req.query.fechaInicio, "fechaInicio");
  const fechaFin = parsearFechaFiltro(req.query.fechaFin, "fechaFin", true);
  if (fechaInicio && fechaFin && fechaInicio > fechaFin) {
    throw new CosechasError("fechaInicio no puede ser posterior a fechaFin.", 400, "RANGO_FECHAS_INVALIDO");
  }

  return {
    page,
    limit,
    estado: estado as FiltrosBoletaCosecha["estado"],
    empacadoraId: queryTexto(req.query.empacadoraId),
    fechaInicio,
    fechaFin,
    soloPendientes: soloPendientesRaw?.toLowerCase() === "true",
    q: queryTexto(req.query.q),
  };
}

function validarAltaBoleta(body: Record<string, unknown>): CrearBoletaCosechaInput {
  const empacadoraId = campo(body, "empacadoraId", "empacadoraid");
  if (typeof empacadoraId !== "string" || !empacadoraId.trim()) {
    throw new CosechasError("empacadoraId es obligatorio.", 400, "CAMPO_REQUERIDO");
  }
  const libras = decimalOpcional(campo(body, "libras", "libras"), "libras", false);
  const fechaEnvio = fechaRequerida(campo(body, "fechaEnvio", "fecha_envio"), "fechaEnvio");
  return {
    empacadoraId: empacadoraId.trim(),
    numeroBoleta: textoOpcional(campo(body, "numeroBoleta", "numero_boleta"), "numeroBoleta"),
    numeroEnvio: textoOpcional(campo(body, "numeroEnvio", "numero_envio"), "numeroEnvio"),
    fechaEnvio,
    libras: libras!,
    librasRechazo: decimalOpcional(campo(body, "librasRechazo", "libras_rechazo"), "librasRechazo"),
    librasVendidas: decimalOpcional(campo(body, "librasVendidas", "libras_vendidas"), "librasVendidas"),
    motivoRechazo: textoOpcional(campo(body, "motivoRechazo", "motivo_rechazo"), "motivoRechazo"),
    observaciones: textoOpcional(campo(body, "observaciones", "observaciones"), "observaciones"),
    codigoTrazabilidad: textoOpcional(
      campo(body, "codigoTrazabilidad", "codigo_trazabilidad"),
      "codigoTrazabilidad",
    ),
  };
}

function validarEdicionBoleta(body: Record<string, unknown>): EditarBoletaCosechaInput {
  const input: EditarBoletaCosechaInput = {};
  const setTexto = (
    camel: string,
    snake: string,
    key: keyof EditarBoletaCosechaInput,
  ) => {
    if (tieneCampo(body, camel, snake)) {
      (input[key] as string | null | undefined) = textoOpcional(campo(body, camel, snake), camel);
    }
  };

  setTexto("numeroBoleta", "numero_boleta", "numeroBoleta");
  setTexto("numeroEnvio", "numero_envio", "numeroEnvio");
  setTexto("motivoRechazo", "motivo_rechazo", "motivoRechazo");
  setTexto("observaciones", "observaciones", "observaciones");
  setTexto("codigoTrazabilidad", "codigo_trazabilidad", "codigoTrazabilidad");

  if (tieneCampo(body, "empacadoraId", "empacadoraid")) {
    const id = campo(body, "empacadoraId", "empacadoraid");
    if (typeof id !== "string" || !id.trim()) {
      throw new CosechasError("empacadoraId debe ser un identificador válido.", 400, "CAMPO_INVALIDO");
    }
    input.empacadoraId = id.trim();
  }
  if (tieneCampo(body, "fechaEnvio", "fecha_envio")) {
    input.fechaEnvio = fechaRequerida(campo(body, "fechaEnvio", "fecha_envio"), "fechaEnvio");
  }
  if (tieneCampo(body, "libras", "libras")) {
    const value = decimalOpcional(campo(body, "libras", "libras"), "libras", false);
    if (value === null || value === undefined) {
      throw new CosechasError("libras debe ser mayor que cero.", 400, "CAMPO_INVALIDO");
    }
    input.libras = value;
  }
  if (tieneCampo(body, "librasRechazo", "libras_rechazo")) {
    input.librasRechazo = decimalOpcional(
      campo(body, "librasRechazo", "libras_rechazo"),
      "librasRechazo",
    );
  }
  if (tieneCampo(body, "librasVendidas", "libras_vendidas")) {
    input.librasVendidas = decimalOpcional(
      campo(body, "librasVendidas", "libras_vendidas"),
      "librasVendidas",
    );
  }
  if (Object.keys(input).length === 0) {
    throw new CosechasError("Envía al menos un campo editable.", 400, "CAMPOS_REQUERIDOS");
  }
  return input;
}

function validarDesglose(body: Record<string, unknown>): CrearDesgloseInput {
  const cicloLoteId = campo(body, "cicloLoteId", "ciclo_loteid");
  if (typeof cicloLoteId !== "string" || !cicloLoteId.trim()) {
    throw new CosechasError("cicloLoteId es obligatorio.", 400, "CAMPO_REQUERIDO");
  }
  const librasCampo = decimalOpcional(campo(body, "librasCampo", "libras_campo"), "librasCampo", false);
  const fechaValue = campo(body, "fecha", "fecha");
  const fecha = fechaValue === undefined ? undefined : fechaRequerida(fechaValue, "fecha");
  return {
    cicloLoteId: cicloLoteId.trim(),
    fecha,
    librasCampo: librasCampo!,
    librasRechazo: decimalOpcional(campo(body, "librasRechazo", "libras_rechazo"), "librasRechazo"),
    librasVendidas: decimalOpcional(campo(body, "librasVendidas", "libras_vendidas"), "librasVendidas"),
    observaciones: textoOpcional(campo(body, "observaciones", "observaciones"), "observaciones"),
  };
}

router.get("/", authenticateToken, soloCosechas, async (req: AuthRequest, res) => {
  try {
    const listado = await boletasCosechaService.listar(leerFiltros(req));
    return res.json({ ok: true, ...listado });
  } catch (error) {
    return responderErrorCosechas(res, error, "GET /api/boletas-cosecha");
  }
});

router.get("/:id", authenticateToken, soloCosechas, async (req: AuthRequest, res) => {
  try {
    const boleta = await boletasCosechaService.obtener(req.params.id);
    return res.json({ ok: true, boleta });
  } catch (error) {
    return responderErrorCosechas(res, error, "GET /api/boletas-cosecha/:id");
  }
});

router.post("/", authenticateToken, soloCosechas, async (req: AuthRequest, res) => {
  try {
    const boleta = await boletasCosechaService.crear(
      validarAltaBoleta((req.body ?? {}) as Record<string, unknown>),
      req.user!.id,
    );
    return res.status(201).json({ ok: true, boleta });
  } catch (error) {
    return responderErrorCosechas(res, error, "POST /api/boletas-cosecha");
  }
});

router.patch("/:id", authenticateToken, soloCosechas, async (req: AuthRequest, res) => {
  try {
    const boleta = await boletasCosechaService.actualizar(
      req.params.id,
      validarEdicionBoleta((req.body ?? {}) as Record<string, unknown>),
    );
    return res.json({ ok: true, boleta });
  } catch (error) {
    return responderErrorCosechas(res, error, "PATCH /api/boletas-cosecha/:id");
  }
});

router.patch("/:id/anular", authenticateToken, soloCosechas, async (req: AuthRequest, res) => {
  try {
    const motivo = campo((req.body ?? {}) as Record<string, unknown>, "motivoAnulacion", "motivo_anulacion");
    if (typeof motivo !== "string" || !motivo.trim()) {
      throw new CosechasError("motivoAnulacion es obligatorio.", 400, "MOTIVO_ANULACION_REQUERIDO");
    }
    const boleta = await boletasCosechaService.anular(req.params.id, motivo);
    return res.json({ ok: true, boleta });
  } catch (error) {
    return responderErrorCosechas(res, error, "PATCH /api/boletas-cosecha/:id/anular");
  }
});

router.post("/:id/cosechas", authenticateToken, soloCosechas, async (req: AuthRequest, res) => {
  try {
    const resultado = await boletasCosechaService.crearDesglose(
      req.params.id,
      validarDesglose((req.body ?? {}) as Record<string, unknown>),
      req.user!.id,
    );
    return res.status(201).json({ ok: true, ...resultado });
  } catch (error) {
    return responderErrorCosechas(res, error, "POST /api/boletas-cosecha/:id/cosechas");
  }
});

router.delete("/:id/cosechas/:cosechaId", authenticateToken, soloCosechas, async (req: AuthRequest, res) => {
  try {
    const resultado = await boletasCosechaService.eliminarDesglose(
      req.params.id,
      req.params.cosechaId,
    );
    return res.json(resultado);
  } catch (error) {
    return responderErrorCosechas(res, error, "DELETE /api/boletas-cosecha/:id/cosechas/:cosechaId");
  }
});

export default router;
