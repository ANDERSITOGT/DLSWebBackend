import { Router } from "express";
import { claveDiaGT, parsearFechaNegocioOpcional } from "../../core/tiempo";
import { authenticateToken, AuthRequest } from "../../core/middlewares/auth";
import { serializarCsv } from "../../core/csv";
import { CosechasError, responderErrorCosechas } from "./cosechasErrors";
import { soloCosechas } from "./cosechasAuth";
import {
  leerBooleanoCosechas,
  leerFechaCosechas,
  leerNumeroCosechas,
  leerOrdenCosechas,
  leerPaginacionCosechas,
  leerTextoCosechas,
} from "./cosechasQuery";
import {
  boletasCosechaService,
  CrearBoletaCosechaInput,
  CrearDesgloseInput,
  EditarBoletaCosechaInput,
  FiltrosBoletaCosecha,
} from "./boletasCosechaService";

const router = Router();
const ESTADOS = ["PENDIENTE", "DESGLOSADA", "LIQUIDADA", "ANULADA"] as const;
const ESTADOS_CICLO = ["ABIERTO", "CERRADO"] as const;
const MODOS_AJUSTE_DESGLOSES = ["NINGUNO", "PROPORCIONAL", "MANUAL"] as const;
const ORDENES = [
  "fechaEnvio",
  "numeroBoleta",
  "empacadora",
  "estado",
  "libras",
  "librasRechazo",
  "librasVendidas",
  "createdat",
] as const;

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

function leerFiltros(req: AuthRequest): FiltrosBoletaCosecha {
  const query = req.query as Record<string, unknown>;
  const { page, limit } = leerPaginacionCosechas(query);
  const { sortBy, sortDir } = leerOrdenCosechas(query, ORDENES, "fechaEnvio");
  const estado = leerTextoCosechas(query, "estado");
  if (estado && !ESTADOS.includes(estado as (typeof ESTADOS)[number])) {
    throw new CosechasError("El filtro estado no es válido.", 400, "ESTADO_BOLETA_INVALIDO");
  }
  const estadoCiclo = leerTextoCosechas(query, "estadoCiclo");
  if (estadoCiclo && !ESTADOS_CICLO.includes(estadoCiclo as (typeof ESTADOS_CICLO)[number])) {
    throw new CosechasError("El filtro estadoCiclo no es válido.", 400, "ESTADO_CICLO_INVALIDO");
  }
  const fechaInicio = leerFechaCosechas(query.fechaInicio, "fechaInicio");
  const fechaFin = leerFechaCosechas(query.fechaFin, "fechaFin", true);
  if (fechaInicio && fechaFin && fechaInicio > fechaFin) {
    throw new CosechasError("fechaInicio no puede ser posterior a fechaFin.", 400, "RANGO_FECHAS_INVALIDO");
  }
  const lbsMin = leerNumeroCosechas(query, "lbsMin");
  const lbsMax = leerNumeroCosechas(query, "lbsMax");
  if (lbsMin !== undefined && lbsMax !== undefined && lbsMin > lbsMax) {
    throw new CosechasError("lbsMin no puede ser mayor que lbsMax.", 400, "RANGO_LIBRAS_INVALIDO");
  }

  return {
    page,
    limit,
    sortBy,
    sortDir,
    estado: estado as FiltrosBoletaCosecha["estado"],
    estadoCiclo: estadoCiclo as FiltrosBoletaCosecha["estadoCiclo"],
    empacadoraId: leerTextoCosechas(query, "empacadoraId"),
    fincaId: leerTextoCosechas(query, "fincaId"),
    loteId: leerTextoCosechas(query, "loteId"),
    cicloLoteId: leerTextoCosechas(query, "cicloLoteId"),
    cultivoId: leerTextoCosechas(query, "cultivoId"),
    fechaInicio,
    fechaFin,
    soloPendientes: leerBooleanoCosechas(query, "soloPendientes"),
    conRechazo: leerBooleanoCosechas(query, "conRechazo"),
    lbsMin,
    lbsMax,
    q: leerTextoCosechas(query, "q"),
  };
}

function leerMesResumen(req: AuthRequest): string {
  const valor = (req.query as Record<string, unknown>).mesResumen;
  if (valor === undefined) return claveDiaGT(new Date()).slice(0, 7);
  if (typeof valor !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(valor)) {
    throw new CosechasError(
      "El filtro mesResumen debe tener formato YYYY-MM.",
      400,
      "FILTRO_INVALIDO",
    );
  }
  return valor;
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
  if (tieneCampo(body, "modoAjusteDesgloses", "modo_ajuste_desgloses")) {
    const modo = campo(body, "modoAjusteDesgloses", "modo_ajuste_desgloses");
    if (
      typeof modo !== "string" ||
      !MODOS_AJUSTE_DESGLOSES.includes(modo as (typeof MODOS_AJUSTE_DESGLOSES)[number])
    ) {
      throw new CosechasError(
        "modoAjusteDesgloses debe ser NINGUNO, PROPORCIONAL o MANUAL.",
        400,
        "MODO_AJUSTE_INVALIDO",
      );
    }
    input.modoAjusteDesgloses = modo as EditarBoletaCosechaInput["modoAjusteDesgloses"];
  }

  if (tieneCampo(body, "desglosesManuales", "desgloses_manuales")) {
    const raw = campo(body, "desglosesManuales", "desgloses_manuales");
    if (!Array.isArray(raw)) {
      throw new CosechasError(
        "desglosesManuales debe ser un arreglo.",
        400,
        "CAMPO_INVALIDO",
      );
    }
    input.desglosesManuales = raw.map((item, indice) => {
      if (typeof item !== "object" || item === null) {
        throw new CosechasError(
          `desglosesManuales[${indice}] debe ser un objeto.`,
          400,
          "CAMPO_INVALIDO",
        );
      }
      const registro = item as Record<string, unknown>;
      const id = registro.id;
      if (typeof id !== "string" || !id.trim()) {
        throw new CosechasError(
          `desglosesManuales[${indice}].id es obligatorio.`,
          400,
          "CAMPO_REQUERIDO",
        );
      }
      const librasCampo = decimalOpcional(
        campo(registro, "librasCampo", "libras_campo"),
        `desglosesManuales[${indice}].librasCampo`,
      );
      if (librasCampo === undefined || librasCampo === null) {
        throw new CosechasError(
          `desglosesManuales[${indice}].librasCampo es obligatorio.`,
          400,
          "CAMPO_REQUERIDO",
        );
      }
      return {
        id: id.trim(),
        librasCampo,
        librasVendidas: decimalOpcional(
          campo(registro, "librasVendidas", "libras_vendidas"),
          `desglosesManuales[${indice}].librasVendidas`,
        ),
      };
    });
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

router.get("/export", authenticateToken, soloCosechas, async (req: AuthRequest, res) => {
  try {
    const listado = await boletasCosechaService.exportar(leerFiltros(req));
    const headers = [
      "id", "empacadora_id", "empacadora_nombre", "numero_boleta", "numero_envio",
      "codigo_trazabilidad", "estado", "fecha_envio", "libras", "libras_asignadas",
      "libras_pendientes", "libras_rechazo", "libras_vendidas", "total_cosechas",
      "libras_filtradas", "observaciones",
    ];
    const rows = listado.boletas.map((boleta) => [
      boleta.id,
      boleta.empacadoraid,
      boleta.empacadoraNombre,
      boleta.numero_boleta,
      boleta.numero_envio,
      boleta.codigo_trazabilidad,
      boleta.estado,
      boleta.fecha_envio,
      boleta.libras,
      boleta.librasAsignadas,
      boleta.librasPendientes,
      boleta.libras_rechazo,
      boleta.libras_vendidas,
      boleta.totalCosechas,
      boleta.librasFiltradas,
      boleta.observaciones,
    ]);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="boletas_cosecha.csv"');
    return res.send(serializarCsv(headers, rows));
  } catch (error) {
    return responderErrorCosechas(res, error, "GET /api/boletas-cosecha/export");
  }
});

router.get("/", authenticateToken, soloCosechas, async (req: AuthRequest, res) => {
  try {
    const listado = await boletasCosechaService.listar(leerFiltros(req), leerMesResumen(req));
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
      req.user?.id,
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
