// =============================================================================
// Normalización de comprobantes fiscales (protección anti-duplicado)
// =============================================================================
/**
 * Forma canónica de un comprobante fiscal. Es la MISMA que se persiste en
 * `comprobante_fiscal` y la que se compara contra el índice único funcional de
 * PostgreSQL, de modo que dos representaciones distintas de la misma factura
 * (`"00363"` vs `"363"`, `"fc"` vs `"FC "`, espacios sobrantes, minúsculas…)
 * colisionan siempre.
 */
export type ComprobanteNormalizado = {
  /** Número sin ceros a la izquierda; `null` si viene vacío o es solo ceros. */
  numero: string | null;
  /** Serie en mayúsculas; `null` si viene vacía. */
  serie: string | null;
  /** UUID FEL en mayúsculas; `null` si viene vacío. */
  uuid: string | null;
};

/** Texto opcional: `trim()` y `null` si queda vacío. */
function textoOpcional(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  const limpio = String(value).trim();
  return limpio.length > 0 ? limpio : null;
}

/** Textos de relleno históricos que no son un número de factura real. */
const PLACEHOLDERS_SIN_NUMERO = new Set(["0", "SIN RECIBO", "SIN FACTURA", "SIN COMPROBANTE", "S/N", "SN", "N/A", "NA", "NINGUNO", "-", "."]);

/**
 * Normaliza un número de comprobante:
 *
 *  - `trim()` + mayúsculas (una serie/número `"a-12"` y `"A-12"` son iguales).
 *  - Si es **puramente numérico** (`"00363"`) se eliminan los ceros
 *    innecesarios a la izquierda → `"363"`, para que `"00363"` y `"363"` se
 *    detecten como la misma factura.
 *  - Los números alfanuméricos (`"A-00363"`) se dejan tal cual: no hay una
 *    forma segura de saber si el cero inicial es significativo.
 *  - **Valores de relleno** (`""`, solo ceros como `"0"`/`"000"`, o textos
 *    como `"SIN RECIBO"`, ver `PLACEHOLDERS_SIN_NUMERO`) se
 *    tratan como "sin número de factura": devuelven `null`, de modo que no
 *    participan en la validación de duplicados ni bloquearían el índice único
 *    parcial de producción.
 */
export function normalizarNumeroComprobante(value: unknown): string | null {
  const texto = textoOpcional(value);
  if (!texto) return null;

  const mayusculas = texto.toUpperCase();
  if (PLACEHOLDERS_SIN_NUMERO.has(mayusculas)) return null;
  if (/^\d+$/.test(mayusculas)) {
    const sinCeros = mayusculas.replace(/^0+(?=\d)/, "");
    // Solo ceros ("0", "000"…) = relleno, no es un número de factura real.
    if (/^0+$/.test(sinCeros)) return null;
    return sinCeros;
  }
  return mayusculas;
}

/**
 * Normaliza serie / UUID: `trim()` + mayúsculas, `null` si queda vacío.
 */
export function normalizarTextoComprobante(value: unknown): string | null {
  const texto = textoOpcional(value);
  return texto ? texto.toUpperCase() : null;
}

/**
 * Normaliza los tres campos que identifican un comprobante fiscal.
 *
 * Función **pura** (sin acceso a BD ni efectos secundarios) usada tanto por
 * `POST /api/movimientos/escanear` (alerta temprana) como por
 * `POST /api/movimientos/ingreso` (persistencia + validación previa), de forma
 * que la comparación sea idéntica en ambos caminos.
 *
 * ```ts
 * normalizarComprobante({ numero: " 00363 ", serie: " fc ", uuid: null });
 * // -> { numero: "363", serie: "FC", uuid: null }
 * normalizarComprobante({ numero: "0", serie: null, uuid: null });
 * // -> { numero: null, serie: null, uuid: null }  (relleno, no es factura)
 * ```
 */
export function normalizarComprobante(entrada: {
  numero?: unknown;
  serie?: unknown;
  uuid?: unknown;
}): ComprobanteNormalizado {
  return {
    numero: normalizarNumeroComprobante(entrada?.numero),
    serie: normalizarTextoComprobante(entrada?.serie),
    uuid: normalizarTextoComprobante(entrada?.uuid),
  };
}

/**
 * Llave de comparación `(proveedorid, numero, serie)` con la serie vacía
 * colapsada a `""` (igual que el `COALESCE(serie, '')` del índice único).
 * Devuelve `null` si no hay proveedor o número: en ese caso la factura no
 * puede duplicarse (no hay índice que la cubra).
 */
export function llaveComprobante(
  proveedorId: string | null | undefined,
  comprobante: ComprobanteNormalizado
): string | null {
  if (!proveedorId || !comprobante.numero) return null;
  return `${proveedorId}|${comprobante.numero}|${comprobante.serie ?? ""}`;
}
