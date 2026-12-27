import { Response, Router } from "express";
import prisma from "../../core/prisma";
import { authenticateToken, AuthRequest } from "../../core/middlewares/auth";
import { finDelDiaGT, parsearFechaNegocioOpcional } from "../../core/tiempo";
import {
  balanceCosechasCsv,
  balanceCosechasService,
  leerFiltrosBalanceCosechas,
} from "./balanceCosechasService";
import { boletasCosechaService, CrearDesgloseInput } from "./boletasCosechaService";
import { soloCosechas } from "./cosechasAuth";
import { CosechasError, responderErrorCosechas } from "./cosechasErrors";
import { cosechasService, FiltrosCosecha } from "./cosechasService";

const router = Router();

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

function queryString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function filtrosCosecha(req: AuthRequest): FiltrosCosecha {
  const fechaInicioText = queryString(req.query.fechaInicio);
  const fechaFinText = queryString(req.query.fechaFin);
  const fechaInicio = fechaInicioText
    ? leerFecha(fechaInicioText, "fechaInicio")
    : undefined;
  const fechaFinBase = fechaFinText
    ? leerFecha(fechaFinText, "fechaFin")
    : undefined;
  const fechaFin = fechaFinBase ? finDelDiaGT(fechaFinBase) : undefined;
  if (fechaInicio && fechaFin && fechaInicio > fechaFin) {
    throw new CosechasError("fechaInicio no puede ser posterior a fechaFin.", 400, "RANGO_FECHAS_INVALIDO");
  }

  return {
    boletaCosechaId: queryString(req.query.boletaCosechaId),
    cicloLoteId: queryString(req.query.cicloLoteId),
    loteId: queryString(req.query.loteId),
    fincaId: queryString(req.query.fincaId),
    cultivoId: queryString(req.query.cultivoId),
    fechaInicio,
    fechaFin,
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

router.get("/empacadoras", authenticateToken, soloCosechas, async (_req: AuthRequest, res: Response) => {
  try {
    const empacadoras = await prisma.empacadora.findMany({
      where: { activo: true },
      orderBy: { nombre: "asc" },
      select: { id: true, nombre: true },
    });
    return res.json(empacadoras);
  } catch (error) {
    return responderErrorCosechas(res, error, "GET /api/cosechas/empacadoras");
  }
});

router.get("/balance/export", authenticateToken, soloCosechas, async (req: AuthRequest, res: Response) => {
  try {
    const filtros = leerFiltrosBalanceCosechas(req.query as Record<string, unknown>);
    const balance = await balanceCosechasService.obtener(filtros);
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
    const cosechas = await cosechasService.getListadoCosechas(filtrosCosecha(req));
    return res.json({ ok: true, cosechas });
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
