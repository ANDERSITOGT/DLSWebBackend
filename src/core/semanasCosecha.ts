import {
  claveDiaGT,
  finDelDiaGT,
  formatearFechaGT,
  inicioDelDiaGT,
  MS_POR_DIA,
  parsearFechaNegocio,
} from "./tiempo";

const MS_POR_SEMANA = 7 * MS_POR_DIA;

export type SemanaCosecha = {
  anio: number;
  numero: number;
  key: string;
  label: string;
  inicio: string;
  fin: string;
  inicioDate: Date;
  finDate: Date;
};

function sumarDiasClave(clave: string, dias: number): string {
  const fecha = new Date(`${clave}T00:00:00.000Z`);
  fecha.setUTCDate(fecha.getUTCDate() + dias);
  return fecha.toISOString().slice(0, 10);
}

function domingoDeClave(clave: string): string {
  const fecha = new Date(`${clave}T00:00:00.000Z`);
  return sumarDiasClave(clave, -fecha.getUTCDay());
}

function semanaDesdeInicio(anio: number, numero: number, inicioDate: Date): SemanaCosecha {
  const inicio = claveDiaGT(inicioDate);
  const fin = sumarDiasClave(inicio, 6);
  const finDate = finDelDiaGT(fin);
  return {
    anio,
    numero,
    key: `${anio}-W${String(numero).padStart(2, "0")}`,
    label: `Sem ${String(numero).padStart(2, "0")} (${formatearFechaGT(inicioDate)}–${formatearFechaGT(finDate)})`,
    inicio,
    fin,
    inicioDate,
    finDate,
  };
}

export function inicioSemanaCosechaGT(fecha: string | Date): Date {
  const clave = typeof fecha === "string" ? fecha.trim().slice(0, 10) : claveDiaGT(fecha);
  return inicioDelDiaGT(domingoDeClave(clave));
}

export function semanaCosechaGT(fecha: string | Date): SemanaCosecha {
  const clave = typeof fecha === "string" ? fecha.trim().slice(0, 10) : claveDiaGT(fecha);
  const anio = Number(clave.slice(0, 4));
  const inicioDate = inicioSemanaCosechaGT(clave);
  const primerInicio = inicioSemanaCosechaGT(`${anio}-01-01`);
  const numero = Math.floor((inicioDate.getTime() - primerInicio.getTime()) / MS_POR_SEMANA) + 1;
  return semanaDesdeInicio(anio, numero, inicioDate);
}

export function semanasCosechaDelAnio(anio: number): SemanaCosecha[] {
  const primerInicio = inicioSemanaCosechaGT(`${anio}-01-01`);
  const siguienteInicio = inicioSemanaCosechaGT(`${anio + 1}-01-01`);
  const semanas: SemanaCosecha[] = [];

  for (let inicio = primerInicio, numero = 1; inicio < siguienteInicio; inicio = new Date(inicio.getTime() + MS_POR_SEMANA), numero += 1) {
    semanas.push(semanaDesdeInicio(anio, numero, inicio));
  }

  return semanas;
}

export function sumarDiasCalendarioGT(fecha: Date, dias: number): Date {
  const dia = claveDiaGT(fecha);
  const destino = sumarDiasClave(dia, dias);
  return parsearFechaNegocio(destino, false);
}
