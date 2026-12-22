import { Prisma } from "@prisma/client";
import prisma from "../../core/prisma";
import { boletasCosechaService, CrearDesgloseInput } from "./boletasCosechaService";

export type CrearCosechaInput = CrearDesgloseInput & {
  boletaCosechaId: string;
};

export type FiltrosCosecha = {
  boletaCosechaId?: string;
  cicloLoteId?: string;
  loteId?: string;
  fincaId?: string;
  cultivoId?: string;
  fechaInicio?: Date;
  fechaFin?: Date;
};

export const cosechasService = {
  crearCosecha(data: CrearCosechaInput, userId: string) {
    return boletasCosechaService.crearDesglose(data.boletaCosechaId, data, userId);
  },

  async getListadoCosechas(filtros: FiltrosCosecha = {}) {
    const where: Prisma.cosechaWhereInput = {};
    if (filtros.boletaCosechaId) where.boleta_cosechaid = filtros.boletaCosechaId;
    if (filtros.fechaInicio || filtros.fechaFin) {
      where.fecha = {
        ...(filtros.fechaInicio ? { gte: filtros.fechaInicio } : {}),
        ...(filtros.fechaFin ? { lte: filtros.fechaFin } : {}),
      };
    }

    const cicloWhere: Prisma.ciclo_loteWhereInput = {};
    if (filtros.cicloLoteId) cicloWhere.id = filtros.cicloLoteId;
    if (filtros.loteId) cicloWhere.loteid = filtros.loteId;
    if (filtros.cultivoId) cicloWhere.cultivoid = filtros.cultivoId;
    if (filtros.fincaId) {
      cicloWhere.lote = { is: { finca: { is: { id: filtros.fincaId } } } };
    }

    if (Object.keys(cicloWhere).length > 0) {
      where.ciclo_lote = { is: cicloWhere };
    }

    const cosechas = await prisma.cosecha.findMany({
      where,
      orderBy: [{ fecha: "desc" }, { createdat: "desc" }],
      include: {
        boleta_cosecha: {
          select: {
            id: true,
            numero_boleta: true,
            fecha_envio: true,
            estado: true,
            libras: true,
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
    });

    return cosechas.map((cosecha) => ({
      ...cosecha,
      cicloLoteId: cosecha.ciclo_lote.id,
      cicloCodigo: cosecha.ciclo_lote.codigo,
      cicloEstado: cosecha.ciclo_lote.estado,
      lote: cosecha.ciclo_lote.lote,
      cultivo: cosecha.ciclo_lote.cultivo,
    }));
  },
};
