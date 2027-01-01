import { Prisma } from "@prisma/client";
import prisma from "../../core/prisma";
import {
  MS_POR_DIA,
  OFFSET_GT_MS,
  parsearFechaNegocio,
} from "../../core/tiempo";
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

export type ModoAjusteDesgloses = "NINGUNO" | "PROPORCIONAL" | "MANUAL";

export type DesgloseManualInput = {
  id: string;
  librasCampo: number | string | Prisma.Decimal;
  librasVendidas?: number | string | Prisma.Decimal | null;
};

export type EditarBoletaCosechaInput = Partial<CrearBoletaCosechaInput> & {
  modoAjusteDesgloses?: ModoAjusteDesgloses;
  desglosesManuales?: DesgloseManualInput[];
};

export type FiltrosBoletaCosecha = {
  page: number;
  limit: number;
  sortBy:
    | "fechaEnvio"
    | "numeroBoleta"
    | "empacadora"
    | "estado"
    | "libras"
    | "librasRechazo"
    | "librasVendidas"
    | "createdat";
  sortDir: "asc" | "desc";
  estado?: "PENDIENTE" | "DESGLOSADA" | "LIQUIDADA" | "ANULADA";
  estadoCiclo?: "ABIERTO" | "CERRADO";
  empacadoraId?: string;
  fincaId?: string;
  loteId?: string;
  cicloLoteId?: string;
  cultivoId?: string;
  fechaInicio?: Date;
  fechaFin?: Date;
  soloPendientes?: boolean;
  conRechazo?: boolean;
  lbsMin?: number;
  lbsMax?: number;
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

function numeroNullable(value: Prisma.Decimal | null): number | null {
  return value === null ? null : numero(value);
}

type PeriodoResumenMensual = {
  mes: string;
  inicio: string;
  fin: string;
  inicioUTC: Date;
  finUTC: Date;
};

function periodoResumenMensual(mes: string): PeriodoResumenMensual {
  const [anio, numeroMes] = mes.split("-").map(Number);
  const inicioCalendarioUTC = new Date(0);
  inicioCalendarioUTC.setUTCHours(0, 0, 0, 0);
  inicioCalendarioUTC.setUTCFullYear(anio, numeroMes - 1, 1);

  const finCalendarioUTC = new Date(0);
  finCalendarioUTC.setUTCHours(0, 0, 0, 0);
  finCalendarioUTC.setUTCFullYear(anio, numeroMes, 1);

  return {
    mes,
    inicio: `${mes}-01`,
    fin: new Date(finCalendarioUTC.getTime() - MS_POR_DIA).toISOString().slice(0, 10),
    inicioUTC: new Date(inicioCalendarioUTC.getTime() + OFFSET_GT_MS),
    finUTC: new Date(finCalendarioUTC.getTime() + OFFSET_GT_MS),
  };
}

function filtroCiclo(filtros: FiltrosBoletaCosecha): Prisma.ciclo_loteWhereInput {
  return {
    ...(filtros.cicloLoteId ? { id: filtros.cicloLoteId } : {}),
    ...(filtros.loteId ? { loteid: filtros.loteId } : {}),
    ...(filtros.cultivoId ? { cultivoid: filtros.cultivoId } : {}),
    ...(filtros.estadoCiclo ? { estado: filtros.estadoCiclo } : {}),
    ...(filtros.fincaId
      ? { lote: { is: { finca: { is: { id: filtros.fincaId } } } } }
      : {}),
  };
}

function tieneFiltroCiclo(filtros: FiltrosBoletaCosecha): boolean {
  return Boolean(filtros.cicloLoteId || filtros.loteId || filtros.fincaId || filtros.cultivoId);
}

function whereBoletas(filtros: FiltrosBoletaCosecha): Prisma.boleta_cosechaWhereInput {
  const and: Prisma.boleta_cosechaWhereInput[] = [];
  const cicloWhere = filtroCiclo(filtros);
  if (Object.keys(cicloWhere).length > 0) {
    and.push({ cosecha: { some: { ciclo_lote: { is: cicloWhere } } } });
  }
  if (filtros.estado) and.push({ estado: filtros.estado });
  if (filtros.soloPendientes) and.push({ estado: "PENDIENTE" });
  if (filtros.conRechazo === true) {
    and.push({
      OR: [
        { libras_rechazo: { gt: 0 } },
        { cosecha: { some: { libras_rechazo: { gt: 0 } } } },
      ],
    });
  } else if (filtros.conRechazo === false) {
    and.push({
      AND: [
        { OR: [{ libras_rechazo: null }, { libras_rechazo: 0 }] },
        { cosecha: { none: { libras_rechazo: { gt: 0 } } } },
      ],
    });
  }
  if (filtros.q) {
    const contains = { contains: filtros.q, mode: "insensitive" as const };
    and.push({
      OR: [
        { numero_boleta: contains },
        { numero_envio: contains },
        { codigo_trazabilidad: contains },
        { observaciones: contains },
        { empacadora: { is: { nombre: contains } } },
        {
          cosecha: {
            some: {
              OR: [
                { ciclo_lote: { is: { codigo: contains } } },
                { ciclo_lote: { is: { lote: { is: { codigo: contains } } } } },
                {
                  ciclo_lote: {
                    is: {
                      lote: {
                        is: { finca: { is: { nombre: contains } } },
                      },
                    },
                  },
                },
              ],
            },
          },
        },
      ],
    });
  }

  return {
    ...(filtros.empacadoraId ? { empacadoraid: filtros.empacadoraId } : {}),
    ...(filtros.fechaInicio || filtros.fechaFin
      ? {
          fecha_envio: {
            ...(filtros.fechaInicio ? { gte: filtros.fechaInicio } : {}),
            ...(filtros.fechaFin ? { lte: filtros.fechaFin } : {}),
          },
        }
      : {}),
    ...(filtros.lbsMin !== undefined || filtros.lbsMax !== undefined
      ? {
          libras: {
            ...(filtros.lbsMin !== undefined ? { gte: filtros.lbsMin } : {}),
            ...(filtros.lbsMax !== undefined ? { lte: filtros.lbsMax } : {}),
          },
        }
      : {}),
    ...(and.length > 0 ? { AND: and } : {}),
  };
}

function ordenBoletas(
  sortBy: FiltrosBoletaCosecha["sortBy"],
  sortDir: "asc" | "desc",
): Prisma.boleta_cosechaOrderByWithRelationInput[] {
  let primary: Prisma.boleta_cosechaOrderByWithRelationInput;
  switch (sortBy) {
    case "fechaEnvio": primary = { fecha_envio: sortDir }; break;
    case "numeroBoleta": primary = { numero_boleta: sortDir }; break;
    case "empacadora": primary = { empacadora: { nombre: sortDir } }; break;
    case "estado": primary = { estado: sortDir }; break;
    case "libras": primary = { libras: sortDir }; break;
    case "librasRechazo": primary = { libras_rechazo: sortDir }; break;
    case "librasVendidas": primary = { libras_vendidas: sortDir }; break;
    case "createdat": primary = { createdat: sortDir }; break;
  }
  return [primary, { id: "desc" }];
}

async function consultarBoletas(
  filtros: FiltrosBoletaCosecha,
  paginar: boolean,
  mesResumen?: string,
) {
  const where = whereBoletas(filtros);
  const cicloWhere = filtroCiclo(filtros);
  const usaLibrasFiltradas = tieneFiltroCiclo(filtros);
  const periodo = mesResumen ? periodoResumenMensual(mesResumen) : null;
  const whereMensual: Prisma.boleta_cosechaWhereInput | null = periodo
    ? {
        estado: { not: "ANULADA" },
        fecha_envio: { gte: periodo.inicioUTC, lt: periodo.finUTC },
      }
    : null;
  const [
    total,
    cabeceras,
    asignadas,
    pendientes,
    filtradas,
    boletas,
    cabecerasMensuales,
    asignadasMensuales,
  ] = await Promise.all([
    prisma.boleta_cosecha.count({ where }),
    prisma.boleta_cosecha.aggregate({
      where,
      _sum: {
        libras: true,
        libras_rechazo: true,
        libras_vendidas: true,
      },
    }),
    prisma.cosecha.aggregate({
      where: { boleta_cosecha: { is: where } },
      _sum: { libras_campo: true },
    }),
    prisma.boleta_cosecha.count({ where: { AND: [where, { estado: "PENDIENTE" }] } }),
    usaLibrasFiltradas
      ? prisma.cosecha.aggregate({
          where: {
            boleta_cosecha: { is: where },
            ciclo_lote: { is: cicloWhere },
          },
          _sum: { libras_campo: true },
        })
      : Promise.resolve(null),
    prisma.boleta_cosecha.findMany({
      where,
      orderBy: ordenBoletas(filtros.sortBy, filtros.sortDir),
      ...(paginar
        ? {
            skip: (filtros.page - 1) * filtros.limit,
            take: filtros.limit,
          }
        : {}),
      include: {
        empacadora: { select: { id: true, nombre: true } },
        cosecha: {
          select: {
            ciclo_lote: {
              select: {
                cultivo: { select: { id: true, nombre: true, variedad: true } },
              },
            },
          },
        },
      },
    }),
    whereMensual
      ? prisma.boleta_cosecha.aggregate({
          where: whereMensual,
          _count: { _all: true },
          _sum: { libras: true, libras_rechazo: true },
        })
      : Promise.resolve(null),
    whereMensual
      ? prisma.cosecha.aggregate({
          where: { boleta_cosecha: { is: whereMensual } },
          _sum: { libras_campo: true },
        })
      : Promise.resolve(null),
  ]);
  const pageIds = boletas.map((boleta) => boleta.id);
  const [asignadasPorBoleta, filtradasPorBoleta] = await Promise.all([
    pageIds.length
      ? prisma.cosecha.groupBy({
          by: ["boleta_cosechaid"],
          where: { boleta_cosechaid: { in: pageIds } },
          _sum: { libras_campo: true },
          _count: { _all: true },
        })
      : Promise.resolve([]),
    usaLibrasFiltradas && pageIds.length
      ? prisma.cosecha.groupBy({
          by: ["boleta_cosechaid"],
          where: {
            boleta_cosechaid: { in: pageIds },
            ciclo_lote: { is: cicloWhere },
          },
          _sum: { libras_campo: true },
        })
      : Promise.resolve([]),
  ]);
  const asignaciones = new Map(asignadasPorBoleta.map((row) => [
    row.boleta_cosechaid,
    { libras: row._sum.libras_campo ?? new Prisma.Decimal(0), cortes: row._count._all },
  ]));
  const librasPorFiltro = new Map(filtradasPorBoleta.map((row) => [
    row.boleta_cosechaid,
    row._sum.libras_campo ?? new Prisma.Decimal(0),
  ]));
  const salida = boletas.map((boleta) => {
    const asignacion = asignaciones.get(boleta.id);
    const librasAsignadas = asignacion?.libras ?? new Prisma.Decimal(0);
    const { cosecha, ...boletaSinDesgloses } = boleta;
    const cultivos = Array.from(
      new Map(
        cosecha.map(({ ciclo_lote: { cultivo } }) => [
          cultivo.id,
          { id: cultivo.id, nombre: cultivo.nombre, variedad: cultivo.variedad },
        ]),
      ).values(),
    );
    const variedades = Array.from(new Set(cultivos.map((cultivo) => cultivo.variedad)));
    return {
      ...boletaSinDesgloses,
      empacadoraNombre: boleta.empacadora.nombre,
      librasAsignadas: numero(librasAsignadas),
      librasPendientes: numero(boleta.libras.minus(librasAsignadas)),
      totalCosechas: asignacion?.cortes ?? 0,
      cultivos,
      cultivoNombre: cultivos.length === 0
        ? null
        : cultivos.length === 1
          ? cultivos[0].nombre
          : "Varios",
      variedadNombre: variedades.length === 0
        ? null
        : variedades.length === 1
          ? variedades[0]
          : "Varias",
      librasFiltradas: usaLibrasFiltradas
        ? numero(librasPorFiltro.get(boleta.id) ?? new Prisma.Decimal(0))
        : null,
    };
  });
  const totalLibras = cabeceras._sum.libras ?? new Prisma.Decimal(0);
  const totalLibrasAsignadas = asignadas._sum.libras_campo ?? new Prisma.Decimal(0);

  return {
    page: filtros.page,
    limit: filtros.limit,
    total,
    totalPages: Math.ceil(total / filtros.limit),
    resumen: {
      totalBoletas: total,
      totalLibras: numero(totalLibras),
      totalLibrasAsignadas: numero(totalLibrasAsignadas),
      totalLibrasPendientes: numero(totalLibras.minus(totalLibrasAsignadas)),
      totalLibrasRechazo: numeroNullable(cabeceras._sum.libras_rechazo),
      totalLibrasVendidas: numeroNullable(cabeceras._sum.libras_vendidas),
      boletasPendientes: pendientes,
      totalLibrasFiltradas: usaLibrasFiltradas
        ? numero(filtradas?._sum.libras_campo ?? new Prisma.Decimal(0))
        : null,
    },
    ...(periodo &&
    cabecerasMensuales &&
    asignadasMensuales
      ? {
          resumenMensual: {
            mes: periodo.mes,
            inicio: periodo.inicio,
            fin: periodo.fin,
            totalBoletas: cabecerasMensuales._count._all,
            totalLibras: numero(cabecerasMensuales._sum.libras ?? new Prisma.Decimal(0)),
            totalLibrasPendientes: numero(
              (cabecerasMensuales._sum.libras ?? new Prisma.Decimal(0)).minus(
                asignadasMensuales._sum.libras_campo ?? new Prisma.Decimal(0),
              ),
            ),
            totalLibrasRechazo: numero(
              cabecerasMensuales._sum.libras_rechazo ?? new Prisma.Decimal(0),
            ),
          },
        }
      : {}),
    boletas: salida,
  };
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

type DesgloseActual = {
  id: string;
  libras_campo: Prisma.Decimal;
  libras_vendidas: Prisma.Decimal | null;
};

type AjusteDesglose = {
  id: string;
  libras_campo: Prisma.Decimal;
  libras_vendidas: Prisma.Decimal | null;
};

function redondear2(value: number): Prisma.Decimal {
  return new Prisma.Decimal(Math.round(value * 100) / 100).toDecimalPlaces(2);
}

function escalarProporcional(
  valor: Prisma.Decimal,
  factor: number,
): Prisma.Decimal {
  return redondear2(valor.toNumber() * factor);
}

/**
 * Reparte fracciones de centésimo para que la suma de los desgloses cuadre
 * exactamente con el total esperado (sin perder ni ganar libras). El residuo
 * se aplica íntegro sobre el desglose con mayor `libras_campo`.
 */
function cuadrarResiduo(
  ajustes: AjusteDesglose[],
  esperado: Prisma.Decimal,
): void {
  if (ajustes.length === 0) return;
  const suma = ajustes.reduce(
    (acumulado, ajuste) => acumulado.plus(ajuste.libras_campo),
    new Prisma.Decimal(0),
  ).toDecimalPlaces(2);
  const residuo = esperado.minus(suma);
  if (residuo.isZero()) return;

  let indiceMayor = 0;
  for (let i = 1; i < ajustes.length; i += 1) {
    if (ajustes[i].libras_campo.gt(ajustes[indiceMayor].libras_campo)) {
      indiceMayor = i;
    }
  }
  ajustes[indiceMayor].libras_campo = ajustes[indiceMayor].libras_campo
    .plus(residuo)
    .toDecimalPlaces(2);
}

/**
 * Escala los desgloses de forma proporcional al cambio de `libras` de la
 * boleta. Devuelve el detalle de cambios para auditoría.
 */
function calcularProporcional(
  desgloses: DesgloseActual[],
  totalAnterior: Prisma.Decimal,
  nuevoTotal: Prisma.Decimal,
): AjusteDesglose[] {
  const factor = nuevoTotal.div(totalAnterior).toNumber();
  const ajustes: AjusteDesglose[] = desgloses.map((desglose) => ({
    id: desglose.id,
    libras_campo: escalarProporcional(desglose.libras_campo, factor),
    libras_vendidas:
      desglose.libras_vendidas === null
        ? null
        : escalarProporcional(desglose.libras_vendidas, factor),
  }));

  const sumaAsignadaAnterior = desgloses.reduce(
    (acumulado, desglose) => acumulado.plus(desglose.libras_campo),
    new Prisma.Decimal(0),
  );
    // Si los desgloses sumaban exactamente las libras anteriores, la suma
  // esperada es el nuevo total; si sobraba saldo, se respeta la proporción.
  const esperado = escalarProporcional(sumaAsignadaAnterior, factor);
  cuadrarResiduo(ajustes, esperado);
  return ajustes;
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
  listar(filtros: FiltrosBoletaCosecha, mesResumen: string) {
    return consultarBoletas(filtros, true, mesResumen);
  },

  exportar(filtros: FiltrosBoletaCosecha) {
    return consultarBoletas(filtros, false);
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

    async actualizar(id: string, input: EditarBoletaCosechaInput, usuarioId?: string) {
    const modo = input.modoAjusteDesgloses ?? "NINGUNO";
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

        const desgloses = await tx.cosecha.findMany({
          where: { boleta_cosechaid: id },
          select: { id: true, libras_campo: true, libras_vendidas: true },
        });
        const totalAnterior = boleta.libras.toDecimalPlaces(2);
        const nuevasLibras = input.libras === undefined ? totalAnterior : decimal2(input.libras);
        const asignadasActuales = desgloses
          .reduce(
            (acumulado, desglose) => acumulado.plus(desglose.libras_campo),
            new Prisma.Decimal(0),
          )
          .toDecimalPlaces(2);

                let ajustes: AjusteDesglose[] = [];

        if (desgloses.length > 0 && nuevasLibras.isZero()) {
          throw new CosechasError(
            "No puedes dejar la boleta en 0 libras con desgloses asociados; edítalos o elimínalos manualmente.",
            400,
            "BOLETA_TOTAL_CERO_CON_DESGLOSES",
          );
        }

        if (modo === "NINGUNO") {
          if (nuevasLibras.lt(asignadasActuales)) {
            throw new CosechasError(
              `Las libras de la boleta (${nuevasLibras.toFixed(2)}) no pueden ser menores a las libras ya asignadas en los desgloses (${asignadasActuales.toFixed(2)}).`,
              400,
              "BOLETA_TOTAL_MENOR_A_DESGLOSADO",
            );
          }
        } else if (modo === "PROPORCIONAL") {
          if (
            desgloses.length > 0 &&
            input.libras !== undefined &&
            !nuevasLibras.eq(totalAnterior) &&
            totalAnterior.gt(0) &&
            nuevasLibras.gt(0)
          ) {
            ajustes = calcularProporcional(desgloses, totalAnterior, nuevasLibras);
          }
        } else if (modo === "MANUAL") {
          const manuales = input.desglosesManuales;
          if (!Array.isArray(manuales)) {
            throw new CosechasError(
              "desglosesManuales es obligatorio cuando modoAjusteDesgloses es MANUAL.",
              400,
              "DESGLOSES_MANUALES_REQUERIDOS",
            );
          }
          const porId = new Map(desgloses.map((desglose) => [desglose.id, desglose]));
          const idsVistos = new Set<string>();
          for (const manual of manuales) {
            if (idsVistos.has(manual.id)) {
              throw new CosechasError(
                `El desglose ${manual.id} está duplicado en desglosesManuales.`,
                400,
                "DESGLOSE_DUPLICADO",
              );
            }
            idsVistos.add(manual.id);
            if (!porId.has(manual.id)) {
              throw new CosechasError(
                `El desglose ${manual.id} no pertenece a esta boleta.`,
                400,
                "DESGLOSE_NO_PERTENECE_A_BOLETA",
              );
            }
          }

          const manualPorId = new Map(manuales.map((manual) => [manual.id, manual]));
          const sumaFinal = desgloses.reduce((acumulado, desglose) => {
            const manual = manualPorId.get(desglose.id);
            return acumulado.plus(
              manual ? decimal2(manual.librasCampo) : desglose.libras_campo,
            );
          }, new Prisma.Decimal(0));

          if (sumaFinal.gt(nuevasLibras)) {
            throw new CosechasError(
              `La suma de los desgloses (${sumaFinal.toFixed(2)}) excede las libras de la boleta (${nuevasLibras.toFixed(2)}).`,
              400,
              "BOLETA_SALDO_EXCEDIDO",
            );
          }

          ajustes = manuales.map((manual) => {
            const actual = porId.get(manual.id)!;
            return {
              id: manual.id,
              libras_campo: decimal2(manual.librasCampo),
              libras_vendidas:
                manual.librasVendidas === undefined
                  ? actual.libras_vendidas
                  : decimalNullable(manual.librasVendidas) ?? null,
            };
          });
        }

        // Aplicación de los ajustes de desgloses.
        for (const ajuste of ajustes) {
          await tx.cosecha.update({
            where: { id: ajuste.id },
            data: {
              libras_campo: ajuste.libras_campo,
              libras_vendidas: ajuste.libras_vendidas,
            },
          });
        }

        const saldoFinal = await saldoDe(tx, id, nuevasLibras);
        if (saldoFinal.pendientes.lt(0)) {
          throw new CosechasError(
            "El desglose excede las libras de la boleta.",
            400,
            "BOLETA_SALDO_EXCEDIDO",
          );
        }

        const estadoFinal = estadoPorSaldo(saldoFinal.asignadas, nuevasLibras);
        const data: Prisma.boleta_cosechaUncheckedUpdateInput = { estado: estadoFinal };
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

        const boletaActualizada = await tx.boleta_cosecha.update({
          where: { id },
          data,
          include: { empacadora: true },
        });

        await tx.auditoria.create({
          data: {
            usuarioid: usuarioId ?? null,
            entidad: "boleta_cosecha",
            entidadid: id,
            accion: "ACTUALIZAR",
            payload: {
              modoAjusteDesgloses: modo,
              antes: {
                libras: totalAnterior.toNumber(),
                estado: boleta.estado,
                desgloses: desgloses.map((desglose) => ({
                  id: desglose.id,
                  librasCampo: desglose.libras_campo.toNumber(),
                  librasVendidas: numeroNullable(desglose.libras_vendidas),
                })),
              },
                            despues: {
                libras: nuevasLibras.toNumber(),
                estado: estadoFinal,
                desgloses: (ajustes.length > 0 ? ajustes : desgloses).map((ajuste) => ({
                  id: ajuste.id,
                  librasCampo: ajuste.libras_campo.toNumber(),
                  librasVendidas: numeroNullable(ajuste.libras_vendidas),
                })),
              },
            },
          },
        });

        return boletaActualizada;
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
