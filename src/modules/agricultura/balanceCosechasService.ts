import { Prisma } from "@prisma/client";
import prisma from "../../core/prisma";
import { claveDiaGT, anioActualGT } from "../../core/tiempo";
import { serializarCsv } from "../../core/csv";
import {
  SemanaCosecha,
  semanasCosechaDelAnio,
  semanaCosechaGT,
  sumarDiasCalendarioGT,
} from "../../core/semanasCosecha";
import { CosechasError } from "./cosechasErrors";
import {
  leerPaginacionCosechas,
  leerOrdenCosechas,
  leerTextoCosechas,
} from "./cosechasQuery";

const ORDENES_BALANCE = [
  "fechaSiembra",
  "fechaEstimadaCosecha",
  "finca",
  "lote",
  "ciclo",
  "lbTotalEstimado",
  "lbCosechado",
  "diferencia",
  "lbsMetroLineal",
] as const;

export type FiltrosBalanceCosechas = {
  page: number;
  limit: number;
  sortBy: (typeof ORDENES_BALANCE)[number];
  sortDir: "asc" | "desc";
  fincaId?: string;
  cultivoId?: string;
  cicloLoteId?: string;
  loteId?: string;
  estado?: "ABIERTO" | "CERRADO";
  q?: string;
  anio?: number;
  semanaInicio?: number;
  semanaFin?: number;
  incluirSinProyeccion: boolean;
};

type ProyeccionSemanal = {
  semanaProduccion: number;
  key: string;
  inicio: string;
  fin: string;
  libras: number;
};

type RealSemanal = {
  key: string;
  inicio: string;
  fin: string;
  libras: number;
};

function aNumero(value: Prisma.Decimal | null | undefined): number {
  return value?.toDecimalPlaces(2).toNumber() ?? 0;
}

function aNumeroNullable(value: Prisma.Decimal | null | undefined): number | null {
  return value === null || value === undefined ? null : aNumero(value);
}

function redondear2(value: Prisma.Decimal): Prisma.Decimal {
  return value.toDecimalPlaces(2);
}

export function leerCurvaSemanal(value: Prisma.JsonValue | null): number[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const curva: number[] = [];
  for (const punto of value) {
    if (typeof punto !== "number" || !Number.isFinite(punto) || punto < 0) return null;
    curva.push(punto);
  }
  return curva.some((punto) => punto > 0) ? curva : null;
}

export function fechaEstimadaDe(
  ciclo: {
    fecha_estimada_cosecha: Date | null;
    fechasiembra: Date | null;
    dias_atraso: number;
    cultivo: { dias_a_cosecha: number | null };
  },
): Date | null {
  if (ciclo.fecha_estimada_cosecha) return ciclo.fecha_estimada_cosecha;
  if (ciclo.fechasiembra && ciclo.cultivo.dias_a_cosecha !== null) {
    return sumarDiasCalendarioGT(
      ciclo.fechasiembra,
      ciclo.cultivo.dias_a_cosecha + ciclo.dias_atraso,
    );
  }
  return null;
}

export function proyectarSemanas(
  tipoCosecha: string,
  total: Prisma.Decimal | null,
  fechaEstimada: Date | null,
  curva: number[] | null,
): ProyeccionSemanal[] {
  if (tipoCosecha !== "PICO_CORTO" || !total || !fechaEstimada || !curva) return [];
  const pesoTotal = curva.reduce((suma, valor) => suma + valor, 0);
  if (pesoTotal <= 0) return [];

  const inicioBase = semanaCosechaGT(fechaEstimada).inicioDate;
  let asignado = new Prisma.Decimal(0);
  return curva.map((peso, indice) => {
    const libras = indice === curva.length - 1
      ? redondear2(total.minus(asignado))
      : redondear2(total.mul(peso).div(pesoTotal));
    asignado = asignado.plus(libras);
    const inicioSemana = new Date(inicioBase.getTime() + indice * 7 * 24 * 60 * 60 * 1000);
    const semana = semanaCosechaGT(inicioSemana);
    return {
      semanaProduccion: indice + 1,
      key: semana.key,
      inicio: semana.inicio,
      fin: semana.fin,
      libras: aNumero(libras),
    };
  });
}

function semanaEnRango(
  semana: SemanaCosecha,
  anio: number,
  semanaInicio: number,
  semanaFin: number,
): boolean {
  return semana.anio === anio && semana.numero >= semanaInicio && semana.numero <= semanaFin;
}

function leerEntero(
  value: unknown,
  campo: string,
  defaultValue: number,
  minimum: number,
  maximum: number,
): number {
  if (value === undefined) return defaultValue;
  const numero = typeof value === "string" && value.trim() ? Number(value) : Number.NaN;
  if (!Number.isInteger(numero) || numero < minimum || numero > maximum) {
    throw new CosechasError(
      `${campo} debe ser un entero entre ${minimum} y ${maximum}.`,
      400,
      "FILTRO_INVALIDO",
    );
  }
  return numero;
}

export function leerFiltrosBalanceCosechas(query: Record<string, unknown>): FiltrosBalanceCosechas {
  const { page, limit } = leerPaginacionCosechas(query, 50);
  const { sortBy, sortDir } = leerOrdenCosechas(
    query,
    ORDENES_BALANCE,
    "fechaEstimadaCosecha",
  );
  const estado = query.estado;
  if (estado !== undefined && estado !== "ABIERTO" && estado !== "CERRADO") {
    throw new CosechasError("estado debe ser ABIERTO o CERRADO.", 400, "ESTADO_CICLO_INVALIDO");
  }
  const anio = leerEntero(query.anio, "anio", anioActualGT(), 1900, 9998);
  const semanasAnio = semanasCosechaDelAnio(anio);
  const semanaInicio = leerEntero(query.semanaInicio, "semanaInicio", 1, 1, semanasAnio.length);
  const semanaFin = leerEntero(
    query.semanaFin,
    "semanaFin",
    semanasAnio.length,
    1,
    semanasAnio.length,
  );
  if (semanaInicio > semanaFin) {
    throw new CosechasError("semanaInicio no puede ser mayor que semanaFin.", 400, "RANGO_SEMANAS_INVALIDO");
  }

  const incluirRaw = query.incluirSinProyeccion;
  if (
    incluirRaw !== undefined &&
    incluirRaw !== "true" &&
    incluirRaw !== "false" &&
    incluirRaw !== true &&
    incluirRaw !== false
  ) {
    throw new CosechasError(
      "incluirSinProyeccion debe ser true o false.",
      400,
      "FILTRO_INVALIDO",
    );
  }

  return {
    page,
    limit,
    sortBy,
    sortDir,
    fincaId: leerTextoCosechas(query, "fincaId"),
    cultivoId: leerTextoCosechas(query, "cultivoId"),
    cicloLoteId: leerTextoCosechas(query, "cicloLoteId"),
    loteId: leerTextoCosechas(query, "loteId"),
    estado: estado as FiltrosBalanceCosechas["estado"],
    q: leerTextoCosechas(query, "q"),
    anio,
    semanaInicio,
    semanaFin,
    incluirSinProyeccion: incluirRaw === undefined || incluirRaw === true || incluirRaw === "true",
  };
}

async function calcularBalanceCosechas(filtros: FiltrosBalanceCosechas) {
    const anio = filtros.anio ?? anioActualGT();
    const semanasAnio = semanasCosechaDelAnio(anio);
    const semanaInicio = filtros.semanaInicio ?? 1;
    const semanaFin = filtros.semanaFin ?? semanasAnio.length;
    const where: Prisma.ciclo_loteWhereInput = {
      ...(filtros.estado ? { estado: filtros.estado } : {}),
      ...(filtros.cultivoId ? { cultivoid: filtros.cultivoId } : {}),
      ...(filtros.cicloLoteId ? { id: filtros.cicloLoteId } : {}),
      ...(filtros.loteId ? { loteid: filtros.loteId } : {}),
      ...(filtros.fincaId ? { lote: { is: { finca: { is: { id: filtros.fincaId } } } } } : {}),
      ...(filtros.q
        ? {
            OR: [
              { codigo: { contains: filtros.q, mode: "insensitive" } },
              { lote: { is: { codigo: { contains: filtros.q, mode: "insensitive" } } } },
              {
                lote: {
                  is: {
                    finca: { is: { nombre: { contains: filtros.q, mode: "insensitive" } } },
                  },
                },
              },
              { cultivo: { is: { nombre: { contains: filtros.q, mode: "insensitive" } } } },
              { cultivo: { is: { variedad: { contains: filtros.q, mode: "insensitive" } } } },
            ],
          }
        : {}),
    };

    const ciclos = await prisma.ciclo_lote.findMany({
      where,
      orderBy: [{ id: "asc" }],
      include: {
        lote: { include: { finca: true } },
        cultivo: true,
        cosecha: {
          where: { boleta_cosecha: { is: { estado: { not: "ANULADA" } } } },
          select: {
            fecha: true,
            libras_campo: true,
            libras_rechazo: true,
            libras_vendidas: true,
          },
          orderBy: { fecha: "asc" },
        },
      },
    });

    const semanas = semanasAnio.filter(
      (semana) => semana.numero >= semanaInicio && semana.numero <= semanaFin,
    );
    const totalesPorSemana = new Map(
      semanas.map((semana) => [semana.key, { proyectado: new Prisma.Decimal(0), real: new Prisma.Decimal(0) }]),
    );

    const filas = ciclos.map((ciclo) => {
      const fechaEstimadaCosecha = fechaEstimadaDe(ciclo);
      const lbTotalDecimal = ciclo.areamanzanas !== null && ciclo.lbs_mz_estimado !== null
        ? redondear2(ciclo.areamanzanas.mul(ciclo.lbs_mz_estimado))
        : null;
      const lbCosechadoDecimal = redondear2(ciclo.cosecha.reduce(
        (suma, cosecha) => suma.plus(cosecha.libras_campo),
        new Prisma.Decimal(0),
      ));
      const lbRechazoDecimal = redondear2(ciclo.cosecha.reduce(
        (suma, cosecha) => suma.plus(cosecha.libras_rechazo ?? 0),
        new Prisma.Decimal(0),
      ));
      const lbVendidasDecimal = redondear2(ciclo.cosecha.reduce(
        (suma, cosecha) => suma.plus(cosecha.libras_vendidas ?? 0),
        new Prisma.Decimal(0),
      ));
      const diferenciaDecimal = lbTotalDecimal === null
        ? null
        : redondear2(lbCosechadoDecimal.minus(lbTotalDecimal));
      const lbsMetroLinealDecimal = ciclo.areametroslineales && ciclo.areametroslineales.gt(0)
        ? redondear2(lbCosechadoDecimal.div(ciclo.areametroslineales))
        : null;
      const curva = leerCurvaSemanal(ciclo.cultivo.curva_semanal);
      const proyeccionSemanal = proyectarSemanas(
        ciclo.cultivo.tipo_cosecha,
        lbTotalDecimal,
        fechaEstimadaCosecha,
        curva,
      );
      const realesPorSemana = new Map<string, { semana: SemanaCosecha; libras: Prisma.Decimal }>();

      for (const cosecha of ciclo.cosecha) {
        const semana = semanaCosechaGT(cosecha.fecha);
        const actual = realesPorSemana.get(semana.key);
        if (actual) {
          actual.libras = actual.libras.plus(cosecha.libras_campo);
        } else {
          realesPorSemana.set(semana.key, {
            semana,
            libras: new Prisma.Decimal(cosecha.libras_campo),
          });
        }
      }

      const realSemanal: RealSemanal[] = [...realesPorSemana.values()]
        .filter(({ semana }) => semanaEnRango(semana, anio, semanaInicio, semanaFin))
        .map(({ semana, libras }) => ({
          key: semana.key,
          inicio: semana.inicio,
          fin: semana.fin,
          libras: aNumero(redondear2(libras)),
        }));

      const tieneProyeccion = proyeccionSemanal.length > 0;
      const proyeccionEnRango = proyeccionSemanal.some((proyeccion) => {
        const semana = semanaCosechaGT(proyeccion.inicio);
        return semanaEnRango(semana, anio, semanaInicio, semanaFin);
      });
      const realEnRango = realSemanal.length > 0;
      const sinProyeccion = !fechaEstimadaCosecha || lbTotalDecimal === null || !tieneProyeccion;
      if (
        !proyeccionEnRango &&
        !realEnRango &&
        !(filtros.incluirSinProyeccion && sinProyeccion)
      ) {
        return null;
      }

      for (const proyeccion of proyeccionSemanal) {
        const semana = semanaCosechaGT(proyeccion.inicio);
        const total = totalesPorSemana.get(semana.key);
        if (total && semanaEnRango(semana, anio, semanaInicio, semanaFin)) {
          total.proyectado = total.proyectado.plus(proyeccion.libras);
        }
      }
      for (const real of realSemanal) {
        const total = totalesPorSemana.get(real.key);
        if (total) total.real = total.real.plus(real.libras);
      }

      return {
        cicloLoteId: ciclo.id,
        cicloCodigo: ciclo.codigo,
        estado: ciclo.estado,
        loteId: ciclo.lote.id,
        loteCodigo: ciclo.lote.codigo,
        fincaId: ciclo.lote.fincaid,
        fincaNombre: ciclo.lote.finca.nombre,
        cultivoId: ciclo.cultivo.id,
        cultivoNombre: ciclo.cultivo.nombre,
        cultivoVariedad: ciclo.cultivo.variedad,
        fechasiembra: ciclo.fechasiembra,
        diasAtraso: ciclo.dias_atraso,
        areaManzanas: aNumeroNullable(ciclo.areamanzanas),
        areaMetrosLineales: aNumeroNullable(ciclo.areametroslineales),
        lbsMzEstimado: aNumeroNullable(ciclo.lbs_mz_estimado),
        fechaEstimadaCosecha,
        lbTotalEstimado: aNumeroNullable(lbTotalDecimal),
        lbCosechado: aNumero(lbCosechadoDecimal),
        lbRechazo: aNumero(lbRechazoDecimal),
        lbVendidas: aNumero(lbVendidasDecimal),
        diferencia: aNumeroNullable(diferenciaDecimal),
        lbsMetroLineal: aNumeroNullable(lbsMetroLinealDecimal),
        proyeccionSemanal,
        semanaProduccion1: proyeccionSemanal[0]?.libras ?? null,
        semanaProduccion2: proyeccionSemanal[1]?.libras ?? null,
        realSemanal,
      };
    }).filter((fila): fila is NonNullable<typeof fila> => fila !== null);

    const boletasPendientes = await prisma.boleta_cosecha.findMany({
      where: { estado: "PENDIENTE" },
      select: {
        libras: true,
        cosecha: { select: { libras_campo: true } },
      },
    });
    const librasPendientesAsignar = boletasPendientes.reduce((suma, boleta) => {
      const asignadas = boleta.cosecha.reduce(
        (total, cosecha) => total.plus(cosecha.libras_campo),
        new Prisma.Decimal(0),
      );
      return suma.plus(boleta.libras.minus(asignadas));
    }, new Prisma.Decimal(0));

    const getSortValue = (fila: (typeof filas)[number]): unknown => {
      switch (filtros.sortBy) {
        case "fechaSiembra": return fila.fechasiembra;
        case "fechaEstimadaCosecha": return fila.fechaEstimadaCosecha;
        case "finca": return fila.fincaNombre;
        case "lote": return fila.loteCodigo;
        case "ciclo": return fila.cicloCodigo;
        case "lbTotalEstimado": return fila.lbTotalEstimado;
        case "lbCosechado": return fila.lbCosechado;
        case "diferencia": return fila.diferencia;
        case "lbsMetroLineal": return fila.lbsMetroLineal;
      }
    };
    const direccion = filtros.sortDir === "asc" ? 1 : -1;
    filas.sort((a, b) => {
      const left = getSortValue(a);
      const right = getSortValue(b);
      if (left === null || left === undefined) return right === null || right === undefined ? a.cicloLoteId.localeCompare(b.cicloLoteId) : 1;
      if (right === null || right === undefined) return -1;
      let comparison: number;
      if (left instanceof Date && right instanceof Date) {
        comparison = left.getTime() - right.getTime();
      } else if (typeof left === "number" && typeof right === "number") {
        comparison = left - right;
      } else {
        comparison = String(left).localeCompare(String(right), "es", { sensitivity: "base" });
      }
      return comparison === 0
        ? a.cicloLoteId.localeCompare(b.cicloLoteId)
        : comparison * direccion;
    });

    const totalEstimado = filas.reduce(
      (suma, fila) => suma.plus(fila.lbTotalEstimado ?? 0),
      new Prisma.Decimal(0),
    );
    const totalCosechado = filas.reduce(
      (suma, fila) => suma.plus(fila.lbCosechado),
      new Prisma.Decimal(0),
    );
    const totalVendidas = filas.reduce(
      (suma, fila) => suma.plus(fila.lbVendidas),
      new Prisma.Decimal(0),
    );
    const totalRechazo = filas.reduce(
      (suma, fila) => suma.plus(fila.lbRechazo),
      new Prisma.Decimal(0),
    );
    const diferenciaTotal = filas.reduce(
      (suma, fila) => suma.plus(fila.diferencia ?? 0),
      new Prisma.Decimal(0),
    );
    const semanasSalida = semanas.map((semana) => {
        const totales = totalesPorSemana.get(semana.key)!;
        return {
          key: semana.key,
          label: semana.label,
          inicio: semana.inicio,
          fin: semana.fin,
          totalProyectado: aNumero(redondear2(totales.proyectado)),
          totalReal: aNumero(redondear2(totales.real)),
        };
      });

    return {
      filas,
      semanas: semanasSalida,
      resumen: {
        totalCiclos: filas.length,
        totalEstimado: aNumero(redondear2(totalEstimado)),
        totalCosechado: aNumero(redondear2(totalCosechado)),
        totalVendidas: aNumero(redondear2(totalVendidas)),
        totalRechazo: aNumero(redondear2(totalRechazo)),
        diferenciaTotal: aNumero(redondear2(diferenciaTotal)),
        porcentajeCumplimiento: totalEstimado.gt(0)
          ? Number(totalCosechado.div(totalEstimado).mul(100).toDecimalPlaces(2).toString())
          : null,
        boletasPendientesCount: boletasPendientes.length,
        librasPendientesAsignar: aNumero(redondear2(librasPendientesAsignar)),
      },
    };
}

export const balanceCosechasService = {
  async obtener(filtros: FiltrosBalanceCosechas) {
    const balance = await calcularBalanceCosechas(filtros);
    const total = balance.filas.length;
    const inicio = (filtros.page - 1) * filtros.limit;
    return {
      ok: true as const,
      page: filtros.page,
      limit: filtros.limit,
      total,
      totalPages: Math.ceil(total / filtros.limit),
      ...balance,
      filas: balance.filas.slice(inicio, inicio + filtros.limit),
    };
  },

  async exportar(filtros: FiltrosBalanceCosechas) {
    return { ok: true as const, ...await calcularBalanceCosechas(filtros) };
  },
}

export function balanceCosechasCsv(
  balance: Awaited<ReturnType<typeof balanceCosechasService.exportar>>,
): string {
  const columnas: Array<[string, (fila: (typeof balance.filas)[number]) => unknown]> = [
    ["cicloLoteId", (fila) => fila.cicloLoteId],
    ["cicloCodigo", (fila) => fila.cicloCodigo],
    ["estado", (fila) => fila.estado],
    ["fincaNombre", (fila) => fila.fincaNombre],
    ["loteCodigo", (fila) => fila.loteCodigo],
    ["cultivoNombre", (fila) => fila.cultivoNombre],
    ["cultivoVariedad", (fila) => fila.cultivoVariedad],
    ["fechaEstimadaCosecha", (fila) => fila.fechaEstimadaCosecha ? claveDiaGT(fila.fechaEstimadaCosecha) : null],
    ["lbTotalEstimado", (fila) => fila.lbTotalEstimado],
    ["lbCosechado", (fila) => fila.lbCosechado],
    ["lbRechazo", (fila) => fila.lbRechazo],
    ["lbVendidas", (fila) => fila.lbVendidas],
    ["diferencia", (fila) => fila.diferencia],
    ["lbsMetroLineal", (fila) => fila.lbsMetroLineal],
    ["semanaProduccion1", (fila) => fila.semanaProduccion1],
    ["semanaProduccion2", (fila) => fila.semanaProduccion2],
    ["proyeccionSemanal", (fila) => fila.proyeccionSemanal],
    ["realSemanal", (fila) => fila.realSemanal],
  ];
  const filas = balance.filas.map((fila) =>
    columnas.map(([, leer]) => leer(fila)),
  );
  return serializarCsv(columnas.map(([nombre]) => nombre), filas);
}
