import { Prisma } from "@prisma/client";
import prisma from "../../core/prisma";
import { parsearFechaNegocio } from "../../core/tiempo";
import { CosechasError } from "./cosechasErrors";

export type CrearBoletaCosechaInput = {
  empacadoraId: string;
  numeroBoleta?: string | null;
  numeroEnvio?: string | null;
  fechaEnvio: string | Date;
  libras: number | string | Prisma.Decimal;
  librasRechazo?: number | string | Prisma.Decimal | null;
  librasVendidas?: number | string | Prisma.Decimal | null;
  motivoRechazo?: string | null;
  observaciones?: string | null;
  codigoTrazabilidad?: string | null;
};

export type CrearDesgloseInput = {
  cicloLoteId: string;
  fecha?: Date;
  librasCampo: number | string | Prisma.Decimal;
  librasRechazo?: number | string | Prisma.Decimal | null;
  librasVendidas?: number | string | Prisma.Decimal | null;
  observaciones?: string | null;
};

export type EditarBoletaCosechaInput = Partial<CrearBoletaCosechaInput>;

export type FiltrosBoletaCosecha = {
  page: number;
  limit: number;
  estado?: "PENDIENTE" | "DESGLOSADA" | "LIQUIDADA" | "ANULADA";
  empacadoraId?: string;
  fechaInicio?: Date;
  fechaFin?: Date;
  soloPendientes: boolean;
  q?: string;
};

function decimal2(value: number | string | Prisma.Decimal): Prisma.Decimal {
  return new Prisma.Decimal(value).toDecimalPlaces(2);
}

function decimalNullable(
  value: number | string | Prisma.Decimal | null | undefined,
): Prisma.Decimal | null | undefined {
  if (value === undefined || value === null) return value;
  return decimal2(value);
}

function normalizarTexto(value: string | null | undefined): string | null | undefined {
  if (value === undefined || value === null) return value;
  return value.trim() || null;
}

export function normalizarNumeroBoleta(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  return value.trim().toUpperCase() || null;
}

function numero(value: Prisma.Decimal): number {
  return value.toDecimalPlaces(2).toNumber();
}

async function saldoDe(
  tx: Prisma.TransactionClient,
  boletaCosechaId: string,
  librasPilar: Prisma.Decimal,
) {
  const agregado = await tx.cosecha.aggregate({
    where: { boleta_cosechaid: boletaCosechaId },
    _sum: { libras_campo: true },
    _count: { _all: true },
  });
  const librasAsignadas = (agregado._sum.libras_campo ?? new Prisma.Decimal(0)).toDecimalPlaces(2);
  const librasPendientes = librasPilar.minus(librasAsignadas).toDecimalPlaces(2);
  return {
    asignadas: librasAsignadas,
    pendientes: librasPendientes,
    totalCosechas: agregado._count._all,
  };
}

function estadoPorSaldo(
  librasAsignadas: Prisma.Decimal,
  librasPilar: Prisma.Decimal,
): "PENDIENTE" | "DESGLOSADA" {
  return librasAsignadas.eq(librasPilar) ? "DESGLOSADA" : "PENDIENTE";
}

function exigirBoletaEditable(estado: string): void {
  if (estado === "ANULADA") {
    throw new CosechasError("La boleta está anulada y no puede modificarse.", 409, "BOLETA_ANULADA");
  }
  if (estado === "LIQUIDADA") {
    throw new CosechasError("La boleta está liquidada y no puede modificarse.", 409, "BOLETA_LIQUIDADA");
  }
}

async function recalcularEstado(
  tx: Prisma.TransactionClient,
  boleta: { id: string; estado: string; libras: Prisma.Decimal },
) {
  const saldo = await saldoDe(tx, boleta.id, boleta.libras);
  if (saldo.pendientes.lt(0)) {
    throw new CosechasError(
      "El desglose excede las libras de la boleta.",
      409,
      "BOLETA_SALDO_EXCEDIDO",
    );
  }

  const estado = estadoPorSaldo(saldo.asignadas, boleta.libras);
  if (estado !== boleta.estado) {
    await tx.boleta_cosecha.update({
      where: { id: boleta.id },
      data: { estado },
    });
  }
  return { ...saldo, estado };
}

async function eliminarDesgloseEnTx(
  tx: Prisma.TransactionClient,
  boletaId: string,
  cosechaId: string,
) {
  const boleta = await tx.boleta_cosecha.findUnique({
    where: { id: boletaId },
    select: { id: true, estado: true, libras: true },
  });
  if (!boleta) {
    throw new CosechasError("Boleta no encontrada.", 404, "BOLETA_NO_ENCONTRADA");
  }
  exigirBoletaEditable(boleta.estado);

  const cosecha = await tx.cosecha.findFirst({
    where: { id: cosechaId, boleta_cosechaid: boletaId },
    select: { id: true },
  });
  if (!cosecha) {
    throw new CosechasError("Desglose no encontrado para esta boleta.", 404, "COSECHA_NO_ENCONTRADA");
  }

  await tx.cosecha.delete({ where: { id: cosechaId } });
  const actualizado = await recalcularEstado(tx, boleta);
  const boletaActualizada = await tx.boleta_cosecha.findUniqueOrThrow({
    where: { id: boletaId },
  });

  return {
    ok: true as const,
    boleta: boletaActualizada,
    librasAsignadas: numero(actualizado.asignadas),
    librasPendientes: numero(actualizado.pendientes),
    totalCosechas: actualizado.totalCosechas,
  };
}

export const boletasCosechaService = {
  async listar(filtros: FiltrosBoletaCosecha) {
    const where: Prisma.boleta_cosechaWhereInput = {};
    if (filtros.estado) where.estado = filtros.estado;
    if (filtros.empacadoraId) where.empacadoraid = filtros.empacadoraId;
    if (filtros.soloPendientes) where.estado = "PENDIENTE";
    if (filtros.fechaInicio || filtros.fechaFin) {
      where.fecha_envio = {
        ...(filtros.fechaInicio ? { gte: filtros.fechaInicio } : {}),
        ...(filtros.fechaFin ? { lte: filtros.fechaFin } : {}),
      };
    }
    if (filtros.q) {
      where.OR = [
        { numero_boleta: { contains: filtros.q, mode: "insensitive" } },
        { numero_envio: { contains: filtros.q, mode: "insensitive" } },
        { codigo_trazabilidad: { contains: filtros.q, mode: "insensitive" } },
      ];
    }

    const [total, boletas] = await prisma.$transaction([
      prisma.boleta_cosecha.count({ where }),
      prisma.boleta_cosecha.findMany({
        where,
        orderBy: [{ fecha_envio: "desc" }, { createdat: "desc" }],
        skip: (filtros.page - 1) * filtros.limit,
        take: filtros.limit,
        include: {
          empacadora: { select: { id: true, nombre: true } },
          cosecha: { select: { libras_campo: true } },
        },
      }),
    ]);

    return {
      page: filtros.page,
      limit: filtros.limit,
      total,
      totalPages: Math.ceil(total / filtros.limit),
      boletas: boletas.map((boleta) => {
        const asignadas = boleta.cosecha.reduce(
          (acumulado, cosecha) => acumulado.plus(cosecha.libras_campo),
          new Prisma.Decimal(0),
        ).toDecimalPlaces(2);
        const { cosecha, ...campos } = boleta;
        return {
          ...campos,
          empacadoraNombre: boleta.empacadora.nombre,
          librasAsignadas: numero(asignadas),
          librasPendientes: numero(boleta.libras.minus(asignadas).toDecimalPlaces(2)),
          totalCosechas: cosecha.length,
        };
      }),
    };
  },

  async obtener(id: string) {
    const boleta = await prisma.boleta_cosecha.findUnique({
      where: { id },
      include: {
        empacadora: true,
        creador: { select: { id: true, nombre: true } },
        cosecha: {
          orderBy: { fecha: "asc" },
          include: {
            ciclo_lote: {
              include: {
                lote: { include: { finca: true } },
                cultivo: true,
              },
            },
          },
        },
      },
    });
    if (!boleta) {
      throw new CosechasError("Boleta no encontrada.", 404, "BOLETA_NO_ENCONTRADA");
    }

    const librasAsignadas = boleta.cosecha.reduce(
      (acumulado, cosecha) => acumulado.plus(cosecha.libras_campo),
      new Prisma.Decimal(0),
    ).toDecimalPlaces(2);

    return {
      ...boleta,
      librasAsignadas: numero(librasAsignadas),
      librasPendientes: numero(boleta.libras.minus(librasAsignadas).toDecimalPlaces(2)),
      totalCosechas: boleta.cosecha.length,
      cosecha: boleta.cosecha.map((cosecha) => ({
        ...cosecha,
        cicloLote: cosecha.ciclo_lote,
        loteCodigo: cosecha.ciclo_lote.lote.codigo,
        fincaNombre: cosecha.ciclo_lote.lote.finca.nombre,
        cultivoNombre: cosecha.ciclo_lote.cultivo.nombre,
        cultivoVariedad: cosecha.ciclo_lote.cultivo.variedad,
      })),
    };
  },

  async crear(input: CrearBoletaCosechaInput, creadorId: string) {
    return prisma.boleta_cosecha.create({
      data: {
        empacadoraid: input.empacadoraId,
        numero_boleta: normalizarNumeroBoleta(input.numeroBoleta),
        numero_envio: normalizarTexto(input.numeroEnvio),
        fecha_envio: parsearFechaNegocio(input.fechaEnvio, false),
        libras: decimal2(input.libras),
        libras_rechazo: decimalNullable(input.librasRechazo),
        libras_vendidas: decimalNullable(input.librasVendidas),
        motivo_rechazo: normalizarTexto(input.motivoRechazo),
        observaciones: normalizarTexto(input.observaciones),
        codigo_trazabilidad: normalizarTexto(input.codigoTrazabilidad),
        estado: "PENDIENTE",
        creadorid: creadorId,
      },
      include: { empacadora: true },
    });
  },

  async actualizar(id: string, input: EditarBoletaCosechaInput) {
    return prisma.$transaction(
      async (tx) => {
        const boleta = await tx.boleta_cosecha.findUnique({
          where: { id },
          select: { id: true, estado: true, libras: true },
        });
        if (!boleta) {
          throw new CosechasError("Boleta no encontrada.", 404, "BOLETA_NO_ENCONTRADA");
        }
        exigirBoletaEditable(boleta.estado);

        const asignadas = await saldoDe(tx, id, boleta.libras);
        const nuevasLibras = input.libras === undefined ? boleta.libras : decimal2(input.libras);
        if (nuevasLibras.lt(asignadas.asignadas)) {
          throw new CosechasError(
            "Las libras de la boleta no pueden ser menores a las ya asignadas.",
            409,
            "BOLETA_LIBRAS_MENOR_A_ASIGNADO",
          );
        }

        const data: Prisma.boleta_cosechaUncheckedUpdateInput = {
          estado: estadoPorSaldo(asignadas.asignadas, nuevasLibras),
        };
        if (input.empacadoraId !== undefined) data.empacadoraid = input.empacadoraId;
        if (input.numeroBoleta !== undefined) data.numero_boleta = normalizarNumeroBoleta(input.numeroBoleta);
        if (input.numeroEnvio !== undefined) data.numero_envio = normalizarTexto(input.numeroEnvio);
        if (input.fechaEnvio !== undefined) {
          data.fecha_envio = parsearFechaNegocio(input.fechaEnvio, false);
        }
        if (input.libras !== undefined) data.libras = nuevasLibras;
        if (input.librasRechazo !== undefined) data.libras_rechazo = decimalNullable(input.librasRechazo);
        if (input.librasVendidas !== undefined) data.libras_vendidas = decimalNullable(input.librasVendidas);
        if (input.motivoRechazo !== undefined) data.motivo_rechazo = normalizarTexto(input.motivoRechazo);
        if (input.observaciones !== undefined) data.observaciones = normalizarTexto(input.observaciones);
        if (input.codigoTrazabilidad !== undefined) {
          data.codigo_trazabilidad = normalizarTexto(input.codigoTrazabilidad);
        }

        return tx.boleta_cosecha.update({
          where: { id },
          data,
          include: { empacadora: true },
        });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  },

  async anular(id: string, motivoAnulacion: string) {
    const motivo = motivoAnulacion.trim();
    if (!motivo) {
      throw new CosechasError("El motivo de anulación es obligatorio.", 400, "MOTIVO_ANULACION_REQUERIDO");
    }
    return prisma.$transaction(
      async (tx) => {
        const boleta = await tx.boleta_cosecha.findUnique({
          where: { id },
          select: { id: true, estado: true },
        });
        if (!boleta) {
          throw new CosechasError("Boleta no encontrada.", 404, "BOLETA_NO_ENCONTRADA");
        }
        if (boleta.estado === "LIQUIDADA") {
          throw new CosechasError("No se puede anular una boleta liquidada.", 409, "BOLETA_LIQUIDADA");
        }
        if (boleta.estado === "ANULADA") {
          throw new CosechasError("La boleta ya está anulada.", 409, "BOLETA_ANULADA");
        }

        const cosechas = await tx.cosecha.count({ where: { boleta_cosechaid: id } });
        if (cosechas > 0) {
          throw new CosechasError(
            "Retira todos los desgloses antes de anular la boleta.",
            409,
            "BOLETA_CON_COSECHAS",
          );
        }

        return tx.boleta_cosecha.update({
          where: { id },
          data: { estado: "ANULADA", motivo_anulacion: motivo, anulado_at: new Date() },
        });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  },

  async crearDesglose(
    boletaId: string,
    input: CrearDesgloseInput,
    creadorId: string,
  ) {
    return prisma.$transaction(
      async (tx) => {
        const boleta = await tx.boleta_cosecha.findUnique({
          where: { id: boletaId },
          select: { id: true, estado: true, libras: true, fecha_envio: true },
        });
        if (!boleta) {
          throw new CosechasError("Boleta no encontrada.", 404, "BOLETA_NO_ENCONTRADA");
        }
        exigirBoletaEditable(boleta.estado);

        const ciclo = await tx.ciclo_lote.findUnique({
          where: { id: input.cicloLoteId },
          select: { id: true },
        });
        if (!ciclo) {
          throw new CosechasError("Ciclo de lote no encontrado.", 404, "CICLO_NO_ENCONTRADO");
        }

        const librasCampo = decimal2(input.librasCampo);
        const saldoActual = await saldoDe(tx, boletaId, boleta.libras);
        if (saldoActual.asignadas.plus(librasCampo).toDecimalPlaces(2).gt(boleta.libras)) {
          throw new CosechasError(
            "El desglose excede las libras disponibles en la boleta.",
            409,
            "BOLETA_SALDO_EXCEDIDO",
          );
        }

        const cosecha = await tx.cosecha.create({
          data: {
            boleta_cosechaid: boletaId,
            ciclo_loteid: ciclo.id,
            fecha: input.fecha ?? boleta.fecha_envio,
            libras_campo: librasCampo,
            libras_rechazo: decimalNullable(input.librasRechazo),
            libras_vendidas: decimalNullable(input.librasVendidas),
            observaciones: normalizarTexto(input.observaciones),
            creadorid: creadorId,
          },
          include: {
            ciclo_lote: {
              include: {
                lote: { include: { finca: true } },
                cultivo: true,
              },
            },
          },
        });
        const saldo = await recalcularEstado(tx, boleta);
        const boletaActualizada = await tx.boleta_cosecha.findUniqueOrThrow({
          where: { id: boletaId },
        });

        return {
          cosecha,
          boleta: boletaActualizada,
          librasAsignadas: numero(saldo.asignadas),
          librasPendientes: numero(saldo.pendientes),
          totalCosechas: saldo.totalCosechas,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  },

  async eliminarDesglose(boletaId: string, cosechaId: string) {
    return prisma.$transaction(
      (tx) => eliminarDesgloseEnTx(tx, boletaId, cosechaId),
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  },

  async eliminarDesglosePorCosecha(cosechaId: string) {
    return prisma.$transaction(
      async (tx) => {
        const cosecha = await tx.cosecha.findUnique({
          where: { id: cosechaId },
          select: { boleta_cosechaid: true },
        });
        if (!cosecha) {
          throw new CosechasError("Cosecha no encontrada.", 404, "COSECHA_NO_ENCONTRADA");
        }
        return eliminarDesgloseEnTx(tx, cosecha.boleta_cosechaid, cosechaId);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  },
};
