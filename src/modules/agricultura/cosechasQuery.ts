import { finDelDiaGT, inicioDelDiaGT, parsearFechaNegocioOpcional } from "../../core/tiempo";
import { CosechasError } from "./cosechasErrors";

export type PaginacionCosechas = { page: number; limit: number };
export type OrdenCosechas<T extends string> = { sortBy: T; sortDir: "asc" | "desc" };

export function leerPaginacionCosechas(
  query: Record<string, unknown>,
  defaultLimit = 20,
): PaginacionCosechas {
  const page = query.page === undefined ? 1 : Number(query.page);
  const limit = query.limit === undefined ? defaultLimit : Number(query.limit);
  if (!Number.isInteger(page) || page < 1) {
    throw new CosechasError("page debe ser un entero mayor que cero.", 400, "PAGINACION_INVALIDA");
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new CosechasError("limit debe ser un entero entre 1 y 100.", 400, "PAGINACION_INVALIDA");
  }
  return { page, limit };
}

export function leerOrdenCosechas<T extends string>(
  query: Record<string, unknown>,
  allowed: readonly T[],
  defaultSortBy: T,
  defaultSortDir: "asc" | "desc" = "desc",
): OrdenCosechas<T> {
  const sortByRaw = query.sortBy;
  const sortDirRaw = query.sortDir;
  const sortBy = sortByRaw === undefined ? defaultSortBy : sortByRaw;
  const sortDir = sortDirRaw === undefined ? defaultSortDir : sortDirRaw;
  if (typeof sortBy !== "string" || !allowed.includes(sortBy as T)) {
    throw new CosechasError("sortBy no es válido.", 400, "ORDEN_INVALIDO");
  }
  if (sortDir !== "asc" && sortDir !== "desc") {
    throw new CosechasError("sortDir debe ser asc o desc.", 400, "ORDEN_INVALIDO");
  }
  return { sortBy: sortBy as T, sortDir };
}

export function leerTextoCosechas(
  query: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = query[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value.trim()) {
    throw new CosechasError(`${key} debe ser texto no vacío.`, 400, "FILTRO_INVALIDO");
  }
  return value.trim();
}

export function leerFechaCosechas(
  value: unknown,
  campo: string,
  fin = false,
): Date | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value.trim()) {
    throw new CosechasError(`${campo} debe ser una fecha válida.`, 400, "FECHA_INVALIDA");
  }
  const fecha = parsearFechaNegocioOpcional(value.trim(), false);
  if (!fecha) {
    throw new CosechasError(`${campo} debe ser una fecha válida.`, 400, "FECHA_INVALIDA");
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    return fin ? finDelDiaGT(fecha) : inicioDelDiaGT(fecha);
  }
  return fecha;
}

export function leerBooleanoCosechas(
  query: Record<string, unknown>,
  key: string,
): boolean | undefined {
  const value = query[key];
  if (value === undefined) return undefined;
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  throw new CosechasError(`${key} debe ser true o false.`, 400, "FILTRO_INVALIDO");
}

export function leerNumeroCosechas(
  query: Record<string, unknown>,
  key: string,
): number | undefined {
  const value = query[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string" && typeof value !== "number") {
    throw new CosechasError(`${key} debe ser numérico.`, 400, "FILTRO_INVALIDO");
  }
  if (typeof value === "string" && value.trim() === "") {
    throw new CosechasError(`${key} debe ser numérico.`, 400, "FILTRO_INVALIDO");
  }
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) {
    throw new CosechasError(`${key} debe ser un número no negativo.`, 400, "FILTRO_INVALIDO");
  }
  return number;
}
