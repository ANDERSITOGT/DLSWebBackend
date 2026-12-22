import { Prisma } from "@prisma/client";
import { Response, Router } from "express";
import prisma from "../../core/prisma";
import { authenticateToken, AuthRequest } from "../../core/middlewares/auth";
import { requireRole } from "../../core/middlewares/roles";
import {
  calcularFechaEstimadaCosecha,
  CicloLoteError,
} from "../../core/ciclosLote";
import {
  parsearFechaNegocio,
  parsearFechaNegocioOpcional,
} from "../../core/tiempo";

const router = Router();

function responderError(res: Response, error: unknown, contexto: string): void {
  if (error instanceof CicloLoteError) {
    res.status(error.statusCode).json({
      message: error.message,
      codigo: error.codigo,
    });
    return;
  }

  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === "P2002") {
      res.status(409).json({
        message: "El lote ya tiene un ciclo ABIERTO o el código de ciclo ya existe.",
        codigo: "CICLO_ABIERTO_EXISTENTE",
      });
      return;
    }
    if (error.code === "P2003") {
      res.status(400).json({
        message: "El cultivo indicado no existe.",
        codigo: "CULTIVO_NO_ENCONTRADO",
      });
      return;
    }
    if (error.code === "P2034") {
      res.status(409).json({
        message: "El ciclo del lote cambió durante la operación; vuelve a intentarlo.",
        codigo: "CONFLICTO_CONCURRENTE",
      });
      return;
    }
  }

  console.error(`Error en ${contexto}:`, error);
  res.status(500).json({ message: "Error al procesar el ciclo del lote." });
}

function leerArea(value: unknown, campo: string): Prisma.Decimal | null {
  if (value === undefined || value === null || value === "") return null;
  const numero = Number(value);
  if (!Number.isFinite(numero) || numero < 0) {
    throw new CicloLoteError(`El campo '${campo}' debe ser un número no negativo.`, 400, "CAMPO_INVALIDO");
  }
  return new Prisma.Decimal(numero);
}

function leerFecha(value: unknown, campo: string): Date | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string" && !(value instanceof Date)) {
    throw new CicloLoteError(`El campo '${campo}' no es válido.`, 400, "FECHA_INVALIDA");
  }
  const fechaValidada = parsearFechaNegocioOpcional(value, false);
  if (!fechaValidada) {
    throw new CicloLoteError(`El campo '${campo}' no es una fecha válida.`, 400, "FECHA_INVALIDA");
  }
  return parsearFechaNegocio(fechaValidada, false);
}

function cicloConAliases<
  T extends {
    id: string;
    codigo: string;
    estado: string;
    dias_atraso: number;
    lbs_mz_estimado: Prisma.Decimal | null;
    fecha_estimada_cosecha: Date | null;
  },
>(
  ciclo: T,
  activo: boolean,
) {
  return {
    ...ciclo,
    cicloLoteId: ciclo.id,
    cicloCodigo: ciclo.codigo,
    cicloEstado: ciclo.estado,
    diasAtraso: ciclo.dias_atraso,
    lbsMzEstimado: ciclo.lbs_mz_estimado?.toNumber() ?? null,
    fechaEstimadaCosecha: ciclo.fecha_estimada_cosecha,
    activo,
  };
}

function tieneCampo(body: Record<string, unknown>, camel: string, snake: string): boolean {
  return Object.prototype.hasOwnProperty.call(body, camel) ||
    Object.prototype.hasOwnProperty.call(body, snake);
}

function valorCampo(body: Record<string, unknown>, camel: string, snake: string): unknown {
  if (Object.prototype.hasOwnProperty.call(body, camel)) return body[camel];
  return body[snake];
}

function leerDiasAtraso(value: unknown): number {
  if (value === undefined || value === null || value === "") return 0;
  const dias = Number(value);
  if (!Number.isInteger(dias) || dias < 0) {
    throw new CicloLoteError(
      "diasAtraso debe ser un entero no negativo.",
      400,
      "CAMPO_INVALIDO",
    );
  }
  return dias;
}

async function verificarLote(loteId: string) {
  const lote = await prisma.lote.findUnique({
    where: { id: loteId },
    select: { id: true, codigo: true, activo: true },
  });
  if (!lote) {
    throw new CicloLoteError(`Lote ${loteId} no encontrado.`, 404, "LOTE_NO_ENCONTRADO");
  }
  return lote;
}

router.get(
  "/:loteId/ciclos",
  authenticateToken,
  async (req: AuthRequest, res: Response) => {
    try {
      const { loteId } = req.params;
      const lote = await verificarLote(loteId);
      const estadoQuery = req.query.estado;
      if (
        estadoQuery !== undefined &&
        estadoQuery !== "ABIERTO" &&
        estadoQuery !== "CERRADO"
      ) {
        return res.status(400).json({
          message: "El filtro estado debe ser ABIERTO o CERRADO.",
          codigo: "ESTADO_CICLO_INVALIDO",
        });
      }

      const ciclos = await prisma.ciclo_lote.findMany({
        where: {
          loteid: loteId,
          ...(estadoQuery ? { estado: estadoQuery } : {}),
        },
        orderBy: [{ fechasiembra: "desc" }, { createdat: "desc" }],
        include: {
          cultivo: { select: { id: true, nombre: true, variedad: true } },
        },
      });
      return res.json(ciclos.map((ciclo) => cicloConAliases(ciclo, lote.activo)));
    } catch (error) {
      responderError(res, error, "GET /api/lotes/:loteId/ciclos");
    }
  },
);

router.get(
  "/:loteId/ciclo-activo",
  authenticateToken,
  async (req: AuthRequest, res: Response) => {
    try {
      const { loteId } = req.params;
      const lote = await verificarLote(loteId);
      const ciclo = await prisma.ciclo_lote.findFirst({
        where: { loteid: loteId, estado: "ABIERTO" },
        include: {
          cultivo: { select: { id: true, nombre: true, variedad: true } },
        },
      });
      return res.json(ciclo ? cicloConAliases(ciclo, lote.activo) : null);
    } catch (error) {
      responderError(res, error, "GET /api/lotes/:loteId/ciclo-activo");
    }
  },
);

router.post(
  "/:loteId/ciclos",
  authenticateToken,
  requireRole("ADMIN", "BODEGUERO"),
  async (req: AuthRequest, res: Response) => {
    try {
      const { loteId } = req.params;
      const codigo = typeof req.body?.codigo === "string" ? req.body.codigo.trim() : "";
      const cultivoid = req.body?.cultivoId ?? req.body?.cultivoid;
      if (!codigo || typeof cultivoid !== "string" || !cultivoid.trim()) {
        return res.status(400).json({
          message: "Los campos codigo y cultivoId son obligatorios.",
          codigo: "CAMPOS_REQUERIDOS",
        });
      }

      const fechasiembra = leerFecha(req.body?.fechasiembra ?? req.body?.fechaSiembra, "fechasiembra");
      const areamanzanas = leerArea(req.body?.areamanzanas ?? req.body?.areaManzanas, "areamanzanas");
      const areametroslineales = leerArea(
        req.body?.areametroslineales ?? req.body?.areaMetrosLineales,
        "areametroslineales",
      );
      const areahectareas = leerArea(
        req.body?.areahectareas ?? req.body?.areaHectareas,
        "areahectareas",
      );
      const diasAtraso = leerDiasAtraso(req.body?.diasAtraso ?? req.body?.dias_atraso);
      const lbsMzEstimado = leerArea(
        req.body?.lbsMzEstimado ?? req.body?.lbs_mz_estimado,
        "lbsMzEstimado",
      );
      const body = (req.body ?? {}) as Record<string, unknown>;
      const fechaEstimadaExplicita = tieneCampo(
        body,
        "fechaEstimadaCosecha",
        "fecha_estimada_cosecha",
      );
      const fechaEstimadaInput = fechaEstimadaExplicita
        ? leerFecha(valorCampo(body, "fechaEstimadaCosecha", "fecha_estimada_cosecha"), "fechaEstimadaCosecha")
        : undefined;
      const observaciones =
        typeof req.body?.observaciones === "string" && req.body.observaciones.trim()
          ? req.body.observaciones.trim()
          : null;

      const ciclo = await prisma.$transaction(
        async (tx) => {
          const lote = await tx.lote.findUnique({
            where: { id: loteId },
            select: { id: true, activo: true },
          });
          if (!lote) {
            throw new CicloLoteError(
              `Lote ${loteId} no encontrado.`,
              404,
              "LOTE_NO_ENCONTRADO",
            );
          }
          if (!lote.activo) {
            throw new CicloLoteError(
              "No se puede abrir un ciclo en un lote desactivado.",
              409,
              "LOTE_INACTIVO",
            );
          }
          const cultivo = await tx.cultivo.findUnique({
            where: { id: cultivoid.trim() },
            select: { id: true, dias_a_cosecha: true },
          });
          if (!cultivo) {
            throw new CicloLoteError(
              "El cultivo indicado no existe.",
              404,
              "CULTIVO_NO_ENCONTRADO",
            );
          }

          const nuevo = await tx.ciclo_lote.create({
            data: {
              loteid: lote.id,
              cultivoid: cultivo.id,
              codigo,
              areamanzanas,
              areametroslineales,
              areahectareas,
              fechasiembra,
              dias_atraso: diasAtraso,
              lbs_mz_estimado: lbsMzEstimado,
              fecha_estimada_cosecha: fechaEstimadaExplicita
                ? fechaEstimadaInput
                : calcularFechaEstimadaCosecha(
                    fechasiembra,
                    cultivo.dias_a_cosecha,
                    diasAtraso,
                  ),
              fechacierre: null,
              estado: "ABIERTO",
              observaciones,
            },
            include: {
              cultivo: { select: { id: true, nombre: true, variedad: true } },
            },
          });

          await tx.lote.update({
            where: { id: lote.id },
            data: {
              cultivoid: nuevo.cultivoid,
              areamanzanas: nuevo.areamanzanas,
              areametroslineales: nuevo.areametroslineales,
              areahectareas: nuevo.areahectareas,
              fechasiembra: nuevo.fechasiembra,
              fechacierre: null,
              estado: "ABIERTO",
            },
          });

          return nuevo;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );

      return res.status(201).json(cicloConAliases(ciclo, true));
    } catch (error) {
      responderError(res, error, "POST /api/lotes/:loteId/ciclos");
    }
  },
);

router.patch(
  "/:loteId/ciclos/:id",
  authenticateToken,
  requireRole("ADMIN", "BODEGUERO"),
  async (req: AuthRequest, res: Response) => {
    try {
      const { loteId, id } = req.params;
      const body = (req.body ?? {}) as Record<string, unknown>;
      const hasDiasAtraso = tieneCampo(body, "diasAtraso", "dias_atraso");
      const hasLbsMzEstimado = tieneCampo(body, "lbsMzEstimado", "lbs_mz_estimado");
      const hasFechaEstimada = tieneCampo(body, "fechaEstimadaCosecha", "fecha_estimada_cosecha");
      const hasFechasiembra = tieneCampo(body, "fechasiembra", "fechaSiembra");
      const hasAreaManzanas = tieneCampo(body, "areamanzanas", "areaManzanas");
      const hasAreaMetros = tieneCampo(body, "areametroslineales", "areaMetrosLineales");
      const hasAreaHectareas = tieneCampo(body, "areahectareas", "areaHectareas");
      const hasObservaciones = Object.prototype.hasOwnProperty.call(body, "observaciones");

      if (
        !hasDiasAtraso &&
        !hasLbsMzEstimado &&
        !hasFechaEstimada &&
        !hasFechasiembra &&
        !hasAreaManzanas &&
        !hasAreaMetros &&
        !hasAreaHectareas &&
        !hasObservaciones
      ) {
        throw new CicloLoteError(
          "Envía al menos un campo editable.",
          400,
          "CAMPOS_REQUERIDOS",
        );
      }

      const diasAtraso = hasDiasAtraso
        ? leerDiasAtraso(valorCampo(body, "diasAtraso", "dias_atraso"))
        : undefined;
      const lbsMzEstimado = hasLbsMzEstimado
        ? leerArea(valorCampo(body, "lbsMzEstimado", "lbs_mz_estimado"), "lbsMzEstimado")
        : undefined;
      const fechaEstimada = hasFechaEstimada
        ? leerFecha(valorCampo(body, "fechaEstimadaCosecha", "fecha_estimada_cosecha"), "fechaEstimadaCosecha")
        : undefined;
      const fechasiembra = hasFechasiembra
        ? leerFecha(valorCampo(body, "fechasiembra", "fechaSiembra"), "fechasiembra")
        : undefined;
      const areamanzanas = hasAreaManzanas
        ? leerArea(valorCampo(body, "areamanzanas", "areaManzanas"), "areamanzanas")
        : undefined;
      const areametroslineales = hasAreaMetros
        ? leerArea(valorCampo(body, "areametroslineales", "areaMetrosLineales"), "areametroslineales")
        : undefined;
      const areahectareas = hasAreaHectareas
        ? leerArea(valorCampo(body, "areahectareas", "areaHectareas"), "areahectareas")
        : undefined;
      const observacionesValue = body.observaciones;
      if (hasObservaciones && observacionesValue !== null && typeof observacionesValue !== "string") {
        throw new CicloLoteError("observaciones debe ser texto o null.", 400, "CAMPO_INVALIDO");
      }
      const observaciones = typeof observacionesValue === "string"
        ? observacionesValue.trim() || null
        : observacionesValue as null | undefined;

      const actualizado = await prisma.$transaction(
        async (tx) => {
          const ciclo = await tx.ciclo_lote.findUnique({
            where: { id },
            include: {
              lote: { select: { id: true, activo: true } },
              cultivo: { select: { dias_a_cosecha: true } },
            },
          });
          if (!ciclo || ciclo.loteid !== loteId) {
            throw new CicloLoteError(
              "El ciclo no pertenece al lote indicado.",
              404,
              "CICLO_NO_ENCONTRADO",
            );
          }

          const data: Prisma.ciclo_loteUncheckedUpdateInput = {};
          if (hasDiasAtraso) data.dias_atraso = diasAtraso!;
          if (hasLbsMzEstimado) data.lbs_mz_estimado = lbsMzEstimado;
          if (hasFechasiembra) data.fechasiembra = fechasiembra;
          if (hasAreaManzanas) data.areamanzanas = areamanzanas;
          if (hasAreaMetros) data.areametroslineales = areametroslineales;
          if (hasAreaHectareas) data.areahectareas = areahectareas;
          if (hasObservaciones) data.observaciones = observaciones;

          if (hasFechaEstimada) {
            data.fecha_estimada_cosecha = fechaEstimada;
          } else if ((hasFechasiembra || hasDiasAtraso) && ciclo.cultivo.dias_a_cosecha !== null) {
            data.fecha_estimada_cosecha = calcularFechaEstimadaCosecha(
              hasFechasiembra ? fechasiembra! : ciclo.fechasiembra,
              ciclo.cultivo.dias_a_cosecha,
              hasDiasAtraso ? diasAtraso! : ciclo.dias_atraso,
            );
          }

          const resultado = await tx.ciclo_lote.update({
            where: { id },
            data,
            include: {
              cultivo: { select: { id: true, nombre: true, variedad: true } },
            },
          });

          if (ciclo.estado === "ABIERTO") {
            const loteData: Prisma.loteUncheckedUpdateInput = {};
            if (hasFechasiembra) loteData.fechasiembra = fechasiembra;
            if (hasAreaManzanas) loteData.areamanzanas = areamanzanas;
            if (hasAreaMetros) loteData.areametroslineales = areametroslineales;
            if (hasAreaHectareas) loteData.areahectareas = areahectareas;
            if (Object.keys(loteData).length > 0) {
              await tx.lote.update({ where: { id: loteId }, data: loteData });
            }
          }

          return { ciclo: resultado, activo: ciclo.lote.activo };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );

      return res.json(cicloConAliases(actualizado.ciclo, actualizado.activo));
    } catch (error) {
      responderError(res, error, "PATCH /api/lotes/:loteId/ciclos/:id");
    }
  },
);

router.patch(
  "/:loteId/ciclos/:id/cerrar",
  authenticateToken,
  requireRole("ADMIN", "BODEGUERO"),
  async (req: AuthRequest, res: Response) => {
    try {
      const { loteId, id } = req.params;
      const resultado = await prisma.$transaction(
        async (tx) => {
          const ciclo = await tx.ciclo_lote.findUnique({
            where: { id },
            include: {
              lote: { select: { id: true, activo: true } },
              cultivo: { select: { id: true, nombre: true, variedad: true } },
            },
          });
          if (!ciclo || ciclo.loteid !== loteId) {
            throw new CicloLoteError(
              "El ciclo no pertenece al lote indicado.",
              404,
              "CICLO_NO_ENCONTRADO",
            );
          }
          if (ciclo.estado !== "ABIERTO") {
            throw new CicloLoteError("El ciclo ya está cerrado.", 409, "CICLO_YA_CERRADO");
          }

          const fechacierre = parsearFechaNegocio(undefined, false);
          const actualizado = await tx.ciclo_lote.updateMany({
            where: { id, loteid: loteId, estado: "ABIERTO" },
            data: { estado: "CERRADO", fechacierre },
          });
          if (actualizado.count !== 1) {
            throw new CicloLoteError("El ciclo ya está cerrado.", 409, "CICLO_YA_CERRADO");
          }

          await tx.lote.update({
            where: { id: loteId },
            data: {
              cultivoid: ciclo.cultivoid,
              areamanzanas: ciclo.areamanzanas,
              areametroslineales: ciclo.areametroslineales,
              areahectareas: ciclo.areahectareas,
              fechasiembra: ciclo.fechasiembra,
              fechacierre,
              estado: "CERRADO",
            },
          });

          const cicloCerrado = await tx.ciclo_lote.findUniqueOrThrow({
            where: { id },
            include: {
              cultivo: { select: { id: true, nombre: true, variedad: true } },
            },
          });
          return { ciclo: cicloCerrado, activo: ciclo.lote.activo };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );

      return res.json(cicloConAliases(resultado.ciclo, resultado.activo));
    } catch (error) {
      responderError(res, error, "PATCH /api/lotes/:loteId/ciclos/:id/cerrar");
    }
  },
);

export default router;
