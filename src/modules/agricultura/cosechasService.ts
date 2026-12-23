import { Prisma } from "@prisma/client";
import prisma from "../../core/prisma";
import { CosechasError } from "./cosechasErrors";
import { boletasCosechaService, CrearDesgloseInput } from "./boletasCosechaService";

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
] as const;

export type SortCosecha = (typeof ORDENES)[number];

export type CrearCosechaInput = CrearDesgloseInput & {
  boletaCosechaId: string;
};

export type FiltrosCosecha = {
  page: number;
  limit: number;
  sortBy: SortCosecha;
  sortDir: "asc" | "desc";
  boletaCosechaId?: string;
  cicloLoteId?: string;
  loteId?: string;
  fincaId?: string;
  cultivoId?: string;
  empacadoraId?: string;
  estadoBoleta?: "PENDIENTE" | "DESGLOSADA" | "LIQUIDADA" | "ANULADA";
  estadoCiclo?: "ABIERTO" | "CERRADO";
  fechaInicio?: Date;
  fechaFin?: Date;
  fechaEnvioInicio?: Date;
  fechaEnvioFin?: Date;
  conRechazo?: boolean;
  lbsMin?: number;
  lbsMax?: number;
  q?: string;
};

function whereCosechas(filtros: FiltrosCosecha): Prisma.cosechaWhereInput {
  const and: Prisma.cosechaWhereInput[] = [];
  const ciclo: Prisma.ciclo_loteWhereInput = {
    ...(filtros.cicloLoteId ? { id: filtros.cicloLoteId } : {}),
    ...(filtros.loteId ? { loteid: filtros.loteId } : {}),
    ...(filtros.fincaId
      ? { lote: { is: { finca: { is: { id: filtros.fincaId } } } } }
      : {}),
    ...(filtros.cultivoId ? { cultivoid: filtros.cultivoId } : {}),
    ...(filtros.estadoCiclo ? { estado: filtros.estadoCiclo } : {}),
  };
  if (Object.keys(ciclo).length > 0) {
    and.push({ ciclo_lote: { is: ciclo } });
  }
  if (filtros.estadoBoleta) {
    and.push({ boleta_cosecha: { is: { estado: filtros.estadoBoleta } } });
  }
  if (filtros.empacadoraId) {
    and.push({ boleta_cosecha: { is: { empacadoraid: filtros.empacadoraId } } });
  }
  if (filtros.fechaEnvioInicio || filtros.fechaEnvioFin) {
    and.push({
      boleta_cosecha: {
        is: {
          fecha_envio: {
            ...(filtros.fechaEnvioInicio ? { gte: filtros.fechaEnvioInicio } : {}),
            ...(filtros.fechaEnvioFin ? { lte: filtros.fechaEnvioFin } : {}),
          },
        },
      },
    });
  }
  if (filtros.conRechazo === true) {
    and.push({ libras_rechazo: { gt: 0 } });
  } else if (filtros.conRechazo === false) {
    and.push({ OR: [{ libras_rechazo: null }, { libras_rechazo: 0 }] });
  }
  if (filtros.q) {
    const contains = { contains: filtros.q, mode: "insensitive" as const };
    and.push({
      OR: [
        { boleta_cosecha: { is: { numero_boleta: contains } } },
        { boleta_cosecha: { is: { numero_envio: contains } } },
        { boleta_cosecha: { is: { codigo_trazabilidad: contains } } },
        { boleta_cosecha: { is: { empacadora: { is: { nombre: contains } } } } },
        { ciclo_lote: { is: { codigo: contains } } },
        { ciclo_lote: { is: { lote: { is: { codigo: contains } } } } },
        {
          ciclo_lote: {
            is: { lote: { is: { finca: { is: { nombre: contains } } } } },
          },
        },
        {
          ciclo_lote: {
            is: { cultivo: { is: { nombre: contains } } },
          },
        },
        {
          ciclo_lote: {
            is: { cultivo: { is: { variedad: contains } } },
          },
        },
        { observaciones: contains },
      ],
    });
  }

  return {
    ...(filtros.boletaCosechaId ? { boleta_cosechaid: filtros.boletaCosechaId } : {}),
    ...(filtros.fechaInicio || filtros.fechaFin
      ? {
          fecha: {
            ...(filtros.fechaInicio ? { gte: filtros.fechaInicio } : {}),
            ...(filtros.fechaFin ? { lte: filtros.fechaFin } : {}),
          },
        }
      : {}),
    ...(filtros.lbsMin !== undefined || filtros.lbsMax !== undefined
      ? {
          libras_campo: {
            ...(filtros.lbsMin !== undefined ? { gte: filtros.lbsMin } : {}),
            ...(filtros.lbsMax !== undefined ? { lte: filtros.lbsMax } : {}),
          },
        }
      : {}),
    ...(and.length > 0 ? { AND: and } : {}),
  };
}

function ordenCosechas(
  sortBy: SortCosecha,
  sortDir: "asc" | "desc",
): Prisma.cosechaOrderByWithRelationInput[] {
  let primary: Prisma.cosechaOrderByWithRelationInput;
  switch (sortBy) {
    case "fecha": primary = { fecha: sortDir }; break;
    case "librasCampo": primary = { libras_campo: sortDir }; break;
    case "librasVendidas": primary = { libras_vendidas: sortDir }; break;
    case "librasRechazo": primary = { libras_rechazo: sortDir }; break;
    case "fechaEnvio": primary = { boleta_cosecha: { fecha_envio: sortDir } }; break;
    case "numeroBoleta": primary = { boleta_cosecha: { numero_boleta: sortDir } }; break;
    case "empacadora": primary = { boleta_cosecha: { empacadora: { nombre: sortDir } } }; break;
    case "finca": primary = { ciclo_lote: { lote: { finca: { nombre: sortDir } } } }; break;
    case "lote": primary = { ciclo_lote: { lote: { codigo: sortDir } } }; break;
    case "ciclo": primary = { ciclo_lote: { codigo: sortDir } }; break;
    case "cultivo": primary = { ciclo_lote: { cultivo: { nombre: sortDir } } }; break;
    case "estadoBoleta": primary = { boleta_cosecha: { estado: sortDir } }; break;
    case "createdat": primary = { createdat: sortDir }; break;
  }
  return [primary, { id: "desc" }];
}

function numero(value: Prisma.Decimal | null | undefined): number {
  return value?.toDecimalPlaces(2).toNumber() ?? 0;
}

async function consultarCosechas(filtros: FiltrosCosecha, paginar: boolean) {
  const where = whereCosechas(filtros);
  const [total, sumas, boletas, rows] = await Promise.all([
    prisma.cosecha.count({ where }),
    prisma.cosecha.aggregate({
      where,
      _sum: {
        libras_campo: true,
        libras_vendidas: true,
        libras_rechazo: true,
      },
    }),
    prisma.cosecha.groupBy({
      by: ["boleta_cosechaid"],
      where,
    }),
    prisma.cosecha.findMany({
      where,
      orderBy: ordenCosechas(filtros.sortBy, filtros.sortDir),
      ...(paginar
        ? {
            skip: (filtros.page - 1) * filtros.limit,
            take: filtros.limit,
          }
        : {}),
      include: {
        boleta_cosecha: {
          select: {
            id: true,
            numero_boleta: true,
            numero_envio: true,
            codigo_trazabilidad: true,
            fecha_envio: true,
            estado: true,
            libras: true,
            libras_rechazo: true,
            libras_vendidas: true,
            empacadora: { select: { id: true, nombre: true } },
          },
        },
        ciclo_lote: {
          select: {
            id: true,
            codigo: true,
            estado: true,
            lote: {
              select: {
                id: true,
                codigo: true,
                finca: { select: { id: true, nombre: true } },
              },
            },
            cultivo: { select: { id: true, nombre: true, variedad: true } },
          },
        },
      },
    }),
  ]);
  const totalLibrasCampo = numero(sumas._sum.libras_campo);
  const totalLibrasRechazo = numero(sumas._sum.libras_rechazo);

  return {
    page: filtros.page,
    limit: filtros.limit,
    total,
    totalPages: Math.ceil(total / filtros.limit),
    resumen: {
      totalRegistros: total,
      totalLibrasCampo,
      totalLibrasVendidas: numero(sumas._sum.libras_vendidas),
      totalLibrasRechazo,
      porcentajeRechazo: totalLibrasCampo > 0
        ? Number(((totalLibrasRechazo / totalLibrasCampo) * 100).toFixed(2))
        : null,
      boletasUnicas: boletas.length,
    },
    cosechas: rows.map((cosecha) => ({
      ...cosecha,
      cicloLoteId: cosecha.ciclo_lote.id,
      cicloCodigo: cosecha.ciclo_lote.codigo,
      cicloEstado: cosecha.ciclo_lote.estado,
      lote: cosecha.ciclo_lote.lote,
      cultivo: cosecha.ciclo_lote.cultivo,
    })),
  };
}

export const cosechasService = {
  crearCosecha(data: CrearCosechaInput, userId: string) {
    return boletasCosechaService.crearDesglose(data.boletaCosechaId, data, userId);
  },

  listar(filtros: FiltrosCosecha) {
    return consultarCosechas(filtros, true);
  },

  exportar(filtros: FiltrosCosecha) {
    return consultarCosechas(filtros, false);
  },
};
