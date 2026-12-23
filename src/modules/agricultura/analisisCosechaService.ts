import { Prisma } from "@prisma/client";
import prisma from "../../core/prisma";
import {
  fechaEstimadaDe,
  leerCurvaSemanal,
  proyectarSemanas,
} from "./balanceCosechasService";
import {
  SemanaCosecha,
  semanaCosechaGT,
} from "../../core/semanasCosecha";
import { CosechasError } from "./cosechasErrors";

export type FiltrosAnalisisCosecha = {
  cicloLoteId: string;
  fechaInicio?: Date;
  fechaFin?: Date;
  empacadoraId?: string;
  page: number;
  limit: number;
  sortBy:
    | "fecha"
    | "librasCampo"
    | "librasVendidas"
    | "librasRechazo"
    | "numeroBoleta"
    | "empacadora";
  sortDir: "asc" | "desc";
};

type TotalesSemana = {
  semana: SemanaCosecha;
  proyectado: Prisma.Decimal;
  real: Prisma.Decimal;
  rechazo: Prisma.Decimal;
  vendidas: Prisma.Decimal;
};

function aNumero(value: Prisma.Decimal | null | undefined): number {
  return value?.toDecimalPlaces(2).toNumber() ?? 0;
}

function aNumeroNullable(value: Prisma.Decimal | null): number | null {
  return value === null ? null : aNumero(value);
}

function porcentaje(numerador: Prisma.Decimal, denominador: Prisma.Decimal): number | null {
  if (denominador.isZero()) return null;
  return Number(numerador.div(denominador).mul(100).toDecimalPlaces(2).toString());
}

function orderByAnalisis(
  sortBy: FiltrosAnalisisCosecha["sortBy"],
  sortDir: "asc" | "desc",
): Prisma.cosechaOrderByWithRelationInput[] {
  let primary: Prisma.cosechaOrderByWithRelationInput;
  switch (sortBy) {
    case "fecha": primary = { fecha: sortDir }; break;
    case "librasCampo": primary = { libras_campo: sortDir }; break;
    case "librasVendidas": primary = { libras_vendidas: sortDir }; break;
    case "librasRechazo": primary = { libras_rechazo: sortDir }; break;
    case "numeroBoleta": primary = { boleta_cosecha: { numero_boleta: sortDir } }; break;
    case "empacadora": primary = { boleta_cosecha: { empacadora: { nombre: sortDir } } }; break;
  }
  return [primary, { id: "desc" }];
}

export const analisisCosechaService = {
  async obtener(filtros: FiltrosAnalisisCosecha) {
    const ciclo = await prisma.ciclo_lote.findUnique({
      where: { id: filtros.cicloLoteId },
      include: {
        lote: {
          select: {
            id: true,
            codigo: true,
            fincaid: true,
            finca: { select: { id: true, nombre: true } },
          },
        },
        cultivo: {
          select: {
            id: true,
            nombre: true,
            variedad: true,
            tipo_cosecha: true,
            dias_a_cosecha: true,
            curva_semanal: true,
          },
        },
      },
    });
    if (!ciclo) {
      throw new CosechasError("Ciclo de lote no encontrado.", 404, "CICLO_NO_ENCONTRADO");
    }

    const where: Prisma.cosechaWhereInput = {
      ciclo_loteid: ciclo.id,
      boleta_cosecha: {
        is: {
          estado: { not: "ANULADA" },
          ...(filtros.empacadoraId ? { empacadoraid: filtros.empacadoraId } : {}),
        },
      },
      ...(filtros.fechaInicio || filtros.fechaFin
        ? {
            fecha: {
              ...(filtros.fechaInicio ? { gte: filtros.fechaInicio } : {}),
              ...(filtros.fechaFin ? { lte: filtros.fechaFin } : {}),
            },
          }
        : {}),
    };
    const selectCorte = {
      id: true,
      fecha: true,
      libras_campo: true,
      libras_vendidas: true,
      libras_rechazo: true,
      observaciones: true,
      createdat: true,
      boleta_cosechaid: true,
      boleta_cosecha: {
        select: {
          id: true,
          numero_boleta: true,
          numero_envio: true,
          codigo_trazabilidad: true,
          estado: true,
          fecha_envio: true,
          libras: true,
          empacadoraid: true,
          empacadora: { select: { nombre: true } },
        },
      },
    } satisfies Prisma.cosechaSelect;
    const [cortes, total, entregasPage] = await Promise.all([
      prisma.cosecha.findMany({ where, select: selectCorte }),
      prisma.cosecha.count({ where }),
      prisma.cosecha.findMany({
        where,
        orderBy: orderByAnalisis(filtros.sortBy, filtros.sortDir),
        skip: (filtros.page - 1) * filtros.limit,
        take: filtros.limit,
        select: selectCorte,
      }),
    ]);

    const lbCosechado = cortes.reduce(
      (totalDecimal, corte) => totalDecimal.plus(corte.libras_campo),
      new Prisma.Decimal(0),
    );
    const lbVendidas = cortes.reduce(
      (totalDecimal, corte) => totalDecimal.plus(corte.libras_vendidas ?? 0),
      new Prisma.Decimal(0),
    );
    const lbRechazo = cortes.reduce(
      (totalDecimal, corte) => totalDecimal.plus(corte.libras_rechazo ?? 0),
      new Prisma.Decimal(0),
    );
    const lbTotalEstimado = ciclo.areamanzanas !== null && ciclo.lbs_mz_estimado !== null
      ? ciclo.areamanzanas.mul(ciclo.lbs_mz_estimado).toDecimalPlaces(2)
      : null;
    const diferencia = lbTotalEstimado === null
      ? null
      : lbCosechado.minus(lbTotalEstimado).toDecimalPlaces(2);
    const areaManzanas = ciclo.areamanzanas ?? new Prisma.Decimal(0);
    const areaMetros = ciclo.areametroslineales ?? new Prisma.Decimal(0);
    const fechas = cortes.map((corte) => corte.fecha).sort((a, b) => a.getTime() - b.getTime());
    const fechaEstimadaCosecha = fechaEstimadaDe(ciclo);
    const proyecciones = proyectarSemanas(
      ciclo.cultivo.tipo_cosecha,
      lbTotalEstimado,
      fechaEstimadaCosecha,
      leerCurvaSemanal(ciclo.cultivo.curva_semanal),
    );
    const semanas = new Map<string, TotalesSemana>();
    for (const proyeccion of proyecciones) {
      const semana = semanaCosechaGT(proyeccion.inicio);
      semanas.set(semana.key, {
        semana,
        proyectado: new Prisma.Decimal(proyeccion.libras),
        real: new Prisma.Decimal(0),
        rechazo: new Prisma.Decimal(0),
        vendidas: new Prisma.Decimal(0),
      });
    }
    for (const corte of cortes) {
      const semana = semanaCosechaGT(corte.fecha);
      const totales = semanas.get(semana.key) ?? {
        semana,
        proyectado: new Prisma.Decimal(0),
        real: new Prisma.Decimal(0),
        rechazo: new Prisma.Decimal(0),
        vendidas: new Prisma.Decimal(0),
      };
      totales.real = totales.real.plus(corte.libras_campo);
      totales.rechazo = totales.rechazo.plus(corte.libras_rechazo ?? 0);
      totales.vendidas = totales.vendidas.plus(corte.libras_vendidas ?? 0);
      semanas.set(semana.key, totales);
    }
    let acumuladoProyectado = new Prisma.Decimal(0);
    let acumuladoReal = new Prisma.Decimal(0);
    const serieSemanal = [...semanas.values()]
      .sort((a, b) => a.semana.inicio.localeCompare(b.semana.inicio))
      .map(({ semana, proyectado, real, rechazo, vendidas }) => {
        acumuladoProyectado = acumuladoProyectado.plus(proyectado);
        acumuladoReal = acumuladoReal.plus(real);
        return {
          key: semana.key,
          label: semana.label,
          inicio: semana.inicio,
          fin: semana.fin,
          proyectado: aNumero(proyectado),
          real: aNumero(real),
          rechazo: aNumero(rechazo),
          vendidas: aNumero(vendidas),
          acumuladoProyectado: aNumero(acumuladoProyectado),
          acumuladoReal: aNumero(acumuladoReal),
        };
      });

    const empacadoras = new Map<string, {
      empacadoraId: string;
      empacadoraNombre: string;
      boletas: Set<string>;
      totalCortes: number;
      librasCampo: Prisma.Decimal;
      librasVendidas: Prisma.Decimal;
      librasRechazo: Prisma.Decimal;
    }>();
    for (const corte of cortes) {
      const id = corte.boleta_cosecha.empacadoraid;
      const registro = empacadoras.get(id) ?? {
        empacadoraId: id,
        empacadoraNombre: corte.boleta_cosecha.empacadora.nombre,
        boletas: new Set<string>(),
        totalCortes: 0,
        librasCampo: new Prisma.Decimal(0),
        librasVendidas: new Prisma.Decimal(0),
        librasRechazo: new Prisma.Decimal(0),
      };
      registro.boletas.add(corte.boleta_cosechaid);
      registro.totalCortes += 1;
      registro.librasCampo = registro.librasCampo.plus(corte.libras_campo);
      registro.librasVendidas = registro.librasVendidas.plus(corte.libras_vendidas ?? 0);
      registro.librasRechazo = registro.librasRechazo.plus(corte.libras_rechazo ?? 0);
      empacadoras.set(id, registro);
    }
    const porEmpacadora = [...empacadoras.values()]
      .map((registro) => ({
        empacadoraId: registro.empacadoraId,
        empacadoraNombre: registro.empacadoraNombre,
        totalBoletas: registro.boletas.size,
        totalCortes: registro.totalCortes,
        librasCampo: aNumero(registro.librasCampo),
        librasVendidas: aNumero(registro.librasVendidas),
        librasRechazo: aNumero(registro.librasRechazo),
        porcentajeRechazo: porcentaje(registro.librasRechazo, registro.librasCampo),
      }))
      .sort((a, b) => b.librasCampo - a.librasCampo || a.empacadoraNombre.localeCompare(b.empacadoraNombre));

    const items = entregasPage.map((corte) => ({
      id: corte.id,
      fecha: corte.fecha,
      librasCampo: aNumero(corte.libras_campo),
      librasVendidas: corte.libras_vendidas === null ? null : aNumero(corte.libras_vendidas),
      librasRechazo: corte.libras_rechazo === null ? null : aNumero(corte.libras_rechazo),
      observaciones: corte.observaciones,
      createdat: corte.createdat,
      boleta: {
        id: corte.boleta_cosecha.id,
        numeroBoleta: corte.boleta_cosecha.numero_boleta,
        numeroEnvio: corte.boleta_cosecha.numero_envio,
        codigoTrazabilidad: corte.boleta_cosecha.codigo_trazabilidad,
        estado: corte.boleta_cosecha.estado,
        fechaEnvio: corte.boleta_cosecha.fecha_envio,
        librasTotal: aNumero(corte.boleta_cosecha.libras),
        empacadoraId: corte.boleta_cosecha.empacadoraid,
        empacadoraNombre: corte.boleta_cosecha.empacadora.nombre,
      },
    }));

    return {
      ok: true as const,
      ciclo: {
        id: ciclo.id,
        codigo: ciclo.codigo,
        estado: ciclo.estado,
        loteId: ciclo.lote.id,
        loteCodigo: ciclo.lote.codigo,
        fincaId: ciclo.lote.fincaid,
        fincaNombre: ciclo.lote.finca.nombre,
        cultivoId: ciclo.cultivo.id,
        cultivoNombre: ciclo.cultivo.nombre,
        cultivoVariedad: ciclo.cultivo.variedad,
        tipoCosecha: ciclo.cultivo.tipo_cosecha,
        diasACosecha: ciclo.cultivo.dias_a_cosecha,
        curvaSemanal: ciclo.cultivo.curva_semanal,
        fechaSiembra: ciclo.fechasiembra,
        fechaCierre: ciclo.fechacierre,
        diasAtraso: ciclo.dias_atraso,
        fechaEstimadaCosecha,
        areamanzanas: aNumeroNullable(ciclo.areamanzanas),
        areametroslineales: aNumeroNullable(ciclo.areametroslineales),
        areahectareas: aNumeroNullable(ciclo.areahectareas),
        lbsMzEstimado: aNumeroNullable(ciclo.lbs_mz_estimado),
        observaciones: ciclo.observaciones,
      },
      kpis: {
        lbTotalEstimado: aNumeroNullable(lbTotalEstimado),
        lbCosechado: aNumero(lbCosechado),
        lbVendidas: aNumero(lbVendidas),
        lbRechazo: aNumero(lbRechazo),
        porcentajeRechazo: porcentaje(lbRechazo, lbCosechado),
        diferencia: aNumeroNullable(diferencia),
        porcentajeCumplimiento: lbTotalEstimado?.isZero() === false
          ? porcentaje(lbCosechado, lbTotalEstimado)
          : null,
        lbsPorMzReal: areaManzanas.gt(0) ? aNumero(lbCosechado.div(areaManzanas)) : null,
        lbsPorMetroLineal: areaMetros.gt(0) ? aNumero(lbCosechado.div(areaMetros)) : null,
        totalCortes: total,
        totalBoletasUnicas: new Set(cortes.map((corte) => corte.boleta_cosechaid)).size,
        primerCorteFecha: fechas[0] ?? null,
        ultimoCorteFecha: fechas[fechas.length - 1] ?? null,
      },
      serieSemanal,
      porEmpacadora,
      entregas: {
        page: filtros.page,
        limit: filtros.limit,
        total,
        totalPages: Math.ceil(total / filtros.limit),
        items,
      },
    };
  },
};
