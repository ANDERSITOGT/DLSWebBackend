import { Response, Router } from "express";
import prisma from "../../core/prisma";
import { authenticateToken, AuthRequest } from "../../core/middlewares/auth";
import { serializarCsv } from "../../core/csv";
import { parsearFechaNegocioOpcional } from "../../core/tiempo";
import { analisisCosechaService, FiltrosAnalisisCosecha } from "./analisisCosechaService";
import {
  balanceCosechasCsv,
  balanceCosechasService,
  leerFiltrosBalanceCosechas,
} from "./balanceCosechasService";
import { boletasCosechaService, CrearDesgloseInput } from "./boletasCosechaService";
import { soloCosechas } from "./cosechasAuth";
import { CosechasError, responderErrorCosechas } from "./cosechasErrors";
import { cosechasService, FiltrosCosecha, SortCosecha } from "./cosechasService";
import { empacadorasService } from "./empacadorasService";
import {
  leerBooleanoCosechas,
  leerFechaCosechas,
  leerNumeroCosechas,
  leerOrdenCosechas,
  leerPaginacionCosechas,
  leerTextoCosechas,
} from "./cosechasQuery";

const router = Router();
const ESTADOS_BOLETA = ["PENDIENTE", "DESGLOSADA", "LIQUIDADA", "ANULADA"] as const;
const ESTADOS_CICLO = ["ABIERTO", "CERRADO"] as const;
const ORDENES = [
  "fecha",
  "librasCampo",
  "librasVendidas",
  "librasRechazo",
  "fechaEnvio",
  "numeroBoleta",
  "empacadora",
  "finca",
  "lote",
  "ciclo",
  "cultivo",
  "estadoBoleta",
  "createdat",
] as const satisfies readonly SortCosecha[];
const ORDENES_ANALISIS = [
  "fecha",
  "librasCampo",
  "librasVendidas",
  "librasRechazo",
  "numeroBoleta",
  "empacadora",
] as const;

function campo(body: Record<string, unknown>, camel: string, snake: string): unknown {
  if (Object.prototype.hasOwnProperty.call(body, camel)) return body[camel];
  return body[snake];
}

function decimal(
  value: unknown,
  campoNombre: string,
  optional = false,
): number | null | undefined {
  if (value === undefined && optional) return undefined;
  if (value === null && optional) return null;
  if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) {
    throw new CosechasError(`${campoNombre} es obligatorio y debe ser numérico.`, 400, "CAMPO_INVALIDO");
  }
  const result = Number(value);
  if (!Number.isFinite(result) || result < 0 || (campoNombre === "librasCampo" && result === 0)) {
    throw new CosechasError(`${campoNombre} debe ser un número válido.`, 400, "CAMPO_INVALIDO");
  }
  return result;
}

function texto(value: unknown, campoNombre: string): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") {
    throw new CosechasError(`${campoNombre} debe ser texto.`, 400, "CAMPO_INVALIDO");
  }
  return value;
}

function leerFecha(value: unknown, campoNombre: string, optional = false): Date | undefined {
  if (value === undefined && optional) return undefined;
  if (value === null && optional) return undefined;
  if (typeof value !== "string" && !(value instanceof Date)) {
    throw new CosechasError(`${campoNombre} debe ser una fecha válida.`, 400, "FECHA_INVALIDA");
  }
  const parsed = parsearFechaNegocioOpcional(value, false);
  if (!parsed) {
    throw new CosechasError(`${campoNombre} debe ser una fecha válida.`, 400, "FECHA_INVALIDA");
  }
  return parsed;
}

function filtrosCosecha(req: AuthRequest): FiltrosCosecha {
  const query = req.query as Record<string, unknown>;
  const { page, limit } = leerPaginacionCosechas(query);
  const { sortBy, sortDir } = leerOrdenCosechas(query, ORDENES, "fecha");
  const fechaInicio = leerFechaCosechas(query.fechaInicio, "fechaInicio");
  const fechaFin = leerFechaCosechas(query.fechaFin, "fechaFin", true);
  const fechaEnvioInicio = leerFechaCosechas(query.fechaEnvioInicio, "fechaEnvioInicio");
  const fechaEnvioFin = leerFechaCosechas(query.fechaEnvioFin, "fechaEnvioFin", true);
  if (fechaInicio && fechaFin && fechaInicio > fechaFin) {
    throw new CosechasError("fechaInicio no puede ser posterior a fechaFin.", 400, "RANGO_FECHAS_INVALIDO");
  }

  if (fechaEnvioInicio && fechaEnvioFin && fechaEnvioInicio > fechaEnvioFin) {
    throw new CosechasError(
      "fechaEnvioInicio no puede ser posterior a fechaEnvioFin.",
      400,
      "RANGO_FECHAS_INVALIDO",
    );
  }
  const estadoBoleta = leerTextoCosechas(query, "estadoBoleta");
  if (estadoBoleta && !ESTADOS_BOLETA.includes(estadoBoleta as (typeof ESTADOS_BOLETA)[number])) {
    throw new CosechasError("estadoBoleta no es válido.", 400, "ESTADO_BOLETA_INVALIDO");
  }
  const estadoCiclo = leerTextoCosechas(query, "estadoCiclo");
  if (estadoCiclo && !ESTADOS_CICLO.includes(estadoCiclo as (typeof ESTADOS_CICLO)[number])) {
    throw new CosechasError("estadoCiclo no es válido.", 400, "ESTADO_CICLO_INVALIDO");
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
    boletaCosechaId: leerTextoCosechas(query, "boletaCosechaId"),
    cicloLoteId: leerTextoCosechas(query, "cicloLoteId"),
    loteId: leerTextoCosechas(query, "loteId"),
    fincaId: leerTextoCosechas(query, "fincaId"),
    cultivoId: leerTextoCosechas(query, "cultivoId"),
    empacadoraId: leerTextoCosechas(query, "empacadoraId"),
    estadoBoleta: estadoBoleta as FiltrosCosecha["estadoBoleta"],
    estadoCiclo: estadoCiclo as FiltrosCosecha["estadoCiclo"],
    fechaInicio,
    fechaFin,
    fechaEnvioInicio,
    fechaEnvioFin,
    conRechazo: leerBooleanoCosechas(query, "conRechazo"),
    lbsMin,
    lbsMax,
    q: leerTextoCosechas(query, "q"),
  };
}

function filtrosAnalisis(req: AuthRequest): FiltrosAnalisisCosecha {
  const query = req.query as Record<string, unknown>;
  const { page, limit } = leerPaginacionCosechas(query);
  const { sortBy, sortDir } = leerOrdenCosechas(query, ORDENES_ANALISIS, "fecha");
  const fechaInicio = leerFechaCosechas(query.fechaInicio, "fechaInicio");
  const fechaFin = leerFechaCosechas(query.fechaFin, "fechaFin", true);
  if (fechaInicio && fechaFin && fechaInicio > fechaFin) {
    throw new CosechasError("fechaInicio no puede ser posterior a fechaFin.", 400, "RANGO_FECHAS_INVALIDO");
  }
  return {
    cicloLoteId: req.params.cicloLoteId,
    fechaInicio,
    fechaFin,
    empacadoraId: leerTextoCosechas(query, "empacadoraId"),
    page,
    limit,
    sortBy,
    sortDir,
  };
}

function validarAltaCosecha(body: Record<string, unknown>): CrearDesgloseInput & { boletaCosechaId: string } {
  const boletaCosechaId = campo(body, "boletaCosechaId", "boleta_cosechaid");
  const cicloLoteId = campo(body, "cicloLoteId", "ciclo_loteid");
  if (typeof boletaCosechaId !== "string" || !boletaCosechaId.trim()) {
    throw new CosechasError("boletaCosechaId es obligatorio.", 400, "CAMPO_REQUERIDO");
  }
  if (typeof cicloLoteId !== "string" || !cicloLoteId.trim()) {
    throw new CosechasError("cicloLoteId es obligatorio.", 400, "CAMPO_REQUERIDO");
  }
  return {
    boletaCosechaId: boletaCosechaId.trim(),
    cicloLoteId: cicloLoteId.trim(),
    fecha: leerFecha(campo(body, "fecha", "fecha"), "fecha", true),
    librasCampo: decimal(campo(body, "librasCampo", "libras_campo"), "librasCampo")!,
    librasRechazo: decimal(campo(body, "librasRechazo", "libras_rechazo"), "librasRechazo", true),
    librasVendidas: decimal(campo(body, "librasVendidas", "libras_vendidas"), "librasVendidas", true),
    observaciones: texto(campo(body, "observaciones", "observaciones"), "observaciones"),
  };
}

router.get("/cultivos", authenticateToken, async (_req: AuthRequest, res: Response) => {
  try {
    const cultivos = await prisma.cultivo.findMany({
      orderBy: { nombre: "asc" },
      select: {
        id: true,
        nombre: true,
        variedad: true,
        dias_a_cosecha: true,
        tipo_cosecha: true,
        curva_semanal: true,
      },
    });
    return res.json(cultivos);
  } catch (error) {
    return responderErrorCosechas(res, error, "GET /api/cosechas/cultivos");
  }
});

function validarEmpacadoraAlta(body: Record<string, unknown>): { nombre: string } {
  const nombre = campo(body, "nombre", "nombre");
  if (typeof nombre !== "string" || !nombre.trim()) {
    throw new CosechasError("El nombre es obligatorio.", 400, "NOMBRE_REQUERIDO");
  }
  return { nombre };
}

function validarEmpacadoraEdicion(body: Record<string, unknown>): { nombre?: string; activo?: boolean } {
  const input: { nombre?: string; activo?: boolean } = {};
  if (Object.prototype.hasOwnProperty.call(body, "nombre")) {
    const nombre = body.nombre;
    if (typeof nombre !== "string" || !nombre.trim()) {
      throw new CosechasError("El nombre es obligatorio.", 400, "NOMBRE_REQUERIDO");
    }
    input.nombre = nombre;
  }
  if (Object.prototype.hasOwnProperty.call(body, "activo")) {
    if (typeof body.activo !== "boolean") {
      throw new CosechasError("activo debe ser booleano.", 400, "CAMPO_INVALIDO");
    }
    input.activo = body.activo;
  }
  if (input.nombre === undefined && input.activo === undefined) {
    throw new CosechasError(
      "Debe indicar al menos un campo válido (nombre o activo).",
      400,
      "CAMPO_REQUERIDO",
    );
  }
  return input;
}

router.get("/empacadoras", authenticateToken, soloCosechas, async (req: AuthRequest, res: Response) => {
  try {
    const query = req.query as Record<string, unknown>;
    const incluirInactivas = leerBooleanoCosechas(query, "incluirInactivas") ?? false;
    const empacadoras = await empacadorasService.listar(incluirInactivas);
    return res.json(empacadoras);
  } catch (error) {
    return responderErrorCosechas(res, error, "GET /api/cosechas/empacadoras");
  }
});

router.post("/empacadoras", authenticateToken, soloCosechas, async (req: AuthRequest, res: Response) => {
  try {
    const input = validarEmpacadoraAlta((req.body ?? {}) as Record<string, unknown>);
    const empacadora = await empacadorasService.crear(input);
    return res.status(201).json({ ok: true, empacadora });
  } catch (error) {
    return responderErrorCosechas(res, error, "POST /api/cosechas/empacadoras");
  }
});

router.patch(
  "/empacadoras/:id",
  authenticateToken,
  soloCosechas,
  async (req: AuthRequest, res: Response) => {
    try {
      const input = validarEmpacadoraEdicion((req.body ?? {}) as Record<string, unknown>);
      const empacadora = await empacadorasService.actualizar(req.params.id, input);
      return res.status(200).json({ ok: true, empacadora });
    } catch (error) {
      return responderErrorCosechas(res, error, "PATCH /api/cosechas/empacadoras/:id");
    }
  },
);

router.get("/export", authenticateToken, soloCosechas, async (req: AuthRequest, res: Response) => {
  try {
    const listado = await cosechasService.exportar(filtrosCosecha(req));
    const headers = [
      "id", "fecha", "libras_campo", "libras_vendidas", "libras_rechazo", "observaciones",
      "createdat", "boleta_id", "numero_boleta", "numero_envio", "codigo_trazabilidad",
      "estado_boleta", "fecha_envio", "libras_boleta", "empacadora_id", "empacadora_nombre",
      "ciclo_lote_id", "ciclo_codigo", "estado_ciclo", "lote_id", "lote_codigo", "finca_id",
      "finca_nombre", "cultivo_id", "cultivo_nombre", "cultivo_variedad",
    ];
    const rows = listado.cosechas.map((cosecha) => [
      cosecha.id,
      cosecha.fecha,
      cosecha.libras_campo,
      cosecha.libras_vendidas,
      cosecha.libras_rechazo,
      cosecha.observaciones,
      cosecha.createdat,
      cosecha.boleta_cosecha.id,
      cosecha.boleta_cosecha.numero_boleta,
      cosecha.boleta_cosecha.numero_envio,
      cosecha.boleta_cosecha.codigo_trazabilidad,
      cosecha.boleta_cosecha.estado,
      cosecha.boleta_cosecha.fecha_envio,
      cosecha.boleta_cosecha.libras,
      cosecha.boleta_cosecha.empacadora.id,
      cosecha.boleta_cosecha.empacadora.nombre,
      cosecha.ciclo_lote.id,
      cosecha.ciclo_lote.codigo,
      cosecha.ciclo_lote.estado,
      cosecha.ciclo_lote.lote.id,
      cosecha.ciclo_lote.lote.codigo,
      cosecha.ciclo_lote.lote.finca.id,
      cosecha.ciclo_lote.lote.finca.nombre,
      cosecha.ciclo_lote.cultivo.id,
      cosecha.ciclo_lote.cultivo.nombre,
      cosecha.ciclo_lote.cultivo.variedad,
    ]);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="historial_cosechas.csv"');
    return res.send(serializarCsv(headers, rows));
  } catch (error) {
    return responderErrorCosechas(res, error, "GET /api/cosechas/export");
  }
});

router.get(
  "/ciclos/:cicloLoteId/analisis",
  authenticateToken,
  soloCosechas,
  async (req: AuthRequest, res: Response) => {
    try {
      const analisis = await analisisCosechaService.obtener(filtrosAnalisis(req));
      return res.json(analisis);
    } catch (error) {
      return responderErrorCosechas(res, error, "GET /api/cosechas/ciclos/:cicloLoteId/analisis");
    }
  },
);

router.get("/balance/export", authenticateToken, soloCosechas, async (req: AuthRequest, res: Response) => {
  try {
    const filtros = leerFiltrosBalanceCosechas(req.query as Record<string, unknown>);
    const balance = await balanceCosechasService.exportar(filtros);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="balance_cosechas.csv"');
    return res.send(balanceCosechasCsv(balance));
  } catch (error) {
    return responderErrorCosechas(res, error, "GET /api/cosechas/balance/export");
  }
});

router.get("/balance", authenticateToken, soloCosechas, async (req: AuthRequest, res: Response) => {
  try {
    const filtros = leerFiltrosBalanceCosechas(req.query as Record<string, unknown>);
    const balance = await balanceCosechasService.obtener(filtros);
    return res.json(balance);
  } catch (error) {
    return responderErrorCosechas(res, error, "GET /api/cosechas/balance");
  }
});

router.post("/", authenticateToken, soloCosechas, async (req: AuthRequest, res: Response) => {
  try {
    const input = validarAltaCosecha((req.body ?? {}) as Record<string, unknown>);
    const { boletaCosechaId, ...desglose } = input;
    const resultado = await cosechasService.crearCosecha(
      { ...desglose, boletaCosechaId },
      req.user!.id,
    );
    return res.status(201).json({ ok: true, ...resultado });
  } catch (error) {
    return responderErrorCosechas(res, error, "POST /api/cosechas");
  }
});

router.get("/", authenticateToken, soloCosechas, async (req: AuthRequest, res: Response) => {
  try {
    const listado = await cosechasService.listar(filtrosCosecha(req));
    return res.json({ ok: true, ...listado });
  } catch (error) {
    return responderErrorCosechas(res, error, "GET /api/cosechas");
  }
});

router.delete("/:id", authenticateToken, soloCosechas, async (req: AuthRequest, res: Response) => {
  try {
    const resultado = await boletasCosechaService.eliminarDesglosePorCosecha(req.params.id);
    return res.json(resultado);
  } catch (error) {
    return responderErrorCosechas(res, error, "DELETE /api/cosechas/:id");
  }
});

export default router;
