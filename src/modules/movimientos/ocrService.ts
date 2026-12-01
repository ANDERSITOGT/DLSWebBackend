import path from "path";
import type { PrismaClient } from "@prisma/client";

// =============================================================================
// Tipos del contrato (§4.1 API_BACKEND.md)
// =============================================================================
export type ComprobanteOcrDTO = {
  tipocomprobante: string | null;
  numero: string | null;
  serie: string | null;
  uuid: string | null;
  fechaemision: string | null;
  nit: string | null;
};

export type ProveedorOcrDTO = {
  id: string | null;
  nit: string | null;
  nombre: string | null;
  coincidenciaNit: boolean;
};

export type CandidatoProductoOcrDTO = {
  id: string;
  nombre: string;
  codigo: string;
  precioref: number | null;
};

export type ItemOcrDTO = {
  productoid: string | null;
  productocodigo: string | null;
  descripcion: string;
  cantidad: number | null;
  costounit: number | null;
  unidad: string | null;
  nivelConfianza: number;
  requiereRevision: boolean;
  candidatos: CandidatoProductoOcrDTO[];
};

export type EscaneoOcrDTO = {
  confianza: number;
  motor: string;
  textoCrudo: string;
  comprobante: ComprobanteOcrDTO;
  proveedor: ProveedorOcrDTO | null;
  items: ItemOcrDTO[];
  advertencias: string[];
  requiereRevisionManual: boolean;
};

// =============================================================================
// Configuración
// =============================================================================
export const MOTOR_OCR = "tesseract.js";
const IDIOMAS = "spa+eng";
/** Confianza global mínima (0..1) para no exigir revisión manual. */
const UMBRAL_CONFIANZA_GLOBAL = 0.6;
/** Confianza mínima por línea. */
const UMBRAL_CONFIANZA_LINEA = 0.75;
/** Similitud mínima (0..1) para aceptar un match difuso de nombre. */
const UMBRAL_SIMILITUD_PROVEEDOR = 0.72;
const UMBRAL_SIMILITUD_PRODUCTO = 0.62;
const MAX_CANDIDATOS = 3;

// =============================================================================
// Helpers de texto
// =============================================================================
function normalizar(texto: string): string {
  return texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Palabras ignoradas al comparar nombres de producto/proveedor. */
const STOPWORDS = new Set([
  "DE", "DEL", "LA", "EL", "LOS", "LAS", "Y", "PARA", "CON", "POR", "EN", "A",
  "X", "S", "SA", "S.A", "LTDA", "SOCIEDAD", "ANONIMA", "COMPAÑIA", "COMPANIA",
  "CIA", "SUCURSAL", "SUC", "GRANEL", "UNIDAD", "UND", "CAJA", "BOLSA",
]);

function tokenizar(texto: string): string[] {
  return normalizar(texto)
    .replace(/[^A-Z0-9ÁÉÍÓÚÑÜ ]/g, " ")
    .split(" ")
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !STOPWORDS.has(t));
}

/** Coeficiente de Dice sobre bigramas: 0 (nada) .. 1 (idéntico). Robusto ante OCR. */
function similitud(a: string, b: string): number {
  const x = normalizar(a).replace(/[^A-Z0-9 ]/g, "");
  const y = normalizar(b).replace(/[^A-Z0-9 ]/g, "");
  if (!x || !y) return 0;
  if (x === y) return 1;

  const bigramas = (s: string): Map<string, number> => {
    const m = new Map<string, number>();
    for (let i = 0; i < s.length - 1; i++) {
      const g = s.slice(i, i + 2);
      m.set(g, (m.get(g) ?? 0) + 1);
    }
    return m;
  };

  const bx = bigramas(x);
  const by = bigramas(y);
  let interseccion = 0;
  let totalX = 0;
  let totalY = 0;

  for (const c of bx.values()) totalX += c;
  for (const c of by.values()) totalY += c;
  for (const [g, c] of bx) {
    const otro = by.get(g);
    if (otro) interseccion += Math.min(c, otro);
  }

  return (2 * interseccion) / (totalX + totalY);
}

/** Similitud por palabras clave: proporción de tokens del candidato presentes en el texto. */
function similitudTokens(textoFuente: string, nombreCandidato: string): number {
  const fuente = new Set(tokenizar(textoFuente));
  const objetivo = tokenizar(nombreCandidato);
  if (objetivo.length === 0 || fuente.size === 0) return 0;

  let encontrados = 0;
  for (const t of objetivo) {
    if (fuente.has(t)) encontrados++;
    // tolerancia a errores OCR de 1 caracter
    else if ([...fuente].some((f) => f.length > 3 && Math.abs(f.length - t.length) <= 1 && similitud(f, t) > 0.8)) {
      encontrados += 1;
    }
  }
  return encontrados / objetivo.length;
}

function aNumero(value: string | null | undefined): number | null {
  if (!value) return null;
  const limpio = value.replace(/[^\d.,-]/g, "").trim();
  if (!limpio) return null;

  // Formato GT: 1,234.56 (miles con coma, decimales con punto) o 1.234,56
  let normalizado: string;
  if (limpio.includes(",") && limpio.includes(".")) {
    const ultimaComa = limpio.lastIndexOf(",");
    const ultimoPunto = limpio.lastIndexOf(".");
    normalizado =
      ultimaComa > ultimoPunto
        ? limpio.replace(/\./g, "").replace(",", ".")
        : limpio.replace(/,/g, "");
  } else if (limpio.includes(",")) {
    const partes = limpio.split(",");
    normalizado = partes.length === 2 && partes[1].length <= 2
      ? `${partes[0]}.${partes[1]}`
      : limpio.replace(/,/g, "");
  } else {
    normalizado = limpio;
  }

  const n = Number(normalizado);
  return Number.isFinite(n) ? n : null;
}

function redondear(n: number, decimales = 4): number {
  const f = 10 ** decimales;
  return Math.round(n * f) / f;
}

// =============================================================================
// OCR: extracción de texto crudo
// =============================================================================
export type ResultadoExtraccion = {
  textoCrudo: string;
  confianza: number;
};

/**
 * Tiempo máximo que un escaneo puede ocupar un worker del pool.
 * Pasado este umbral se aborta con `OcrTimeoutError` para no encolar
 * peticiones detrás de un reconocimiento patológico (imagen enorme, modelo
 * corrupto, worker colgado). El resto de la API sigue respondiendo porque
 * el pool tiene 2 workers y la cola es FIFO.
 */
const TIMEOUT_ESCANEO_MS = 30_000;

/** Número de workers persistentes del pool (1–2 recomendado: CPU-bound). */
const WORKERS_OCR = 2;

/**
 * Directorio de caché de los modelos de idioma.
 *
 * Se ubica **dentro del proyecto** (`.cache/tesseract`) y no en `os.tmpdir()`
 * porque `/tmp` no es persistente en contenedores: en cada cold start se
 * volvían a descargar `spa+eng` (~15–20 MB) desde internet. Si no hay red al
 * arrancar, el OCR fallaba con 500.
 *
 * Se puede sobreescribir con la variable de entorno `TESSERACT_CACHE_DIR`
 * (útil en Railway para apuntarlo a un volumen persistente).
 */
const CACHE_DIR_TESSERACT =
  process.env.TESSERACT_CACHE_DIR || path.join(process.cwd(), ".cache", "tesseract");

/** Error controlado cuando el OCR excede `TIMEOUT_ESCANEO_MS`. */
export class OcrTimeoutError extends Error {
  constructor(public readonly ms: number) {
    super(`El OCR excedió el tiempo máximo de ${Math.round(ms / 1000)} s.`);
    this.name = "OcrTimeoutError";
  }
}

/**
 * Importa tesseract.js de forma compatible con `module: Node16`.
 *
 * tesseract.js es CommonJS (`module.exports = { ... }` + `export =` en sus
 * tipos). Al hacer `await import("tesseract.js")` en Node con resolución
 * Node16, el interop NO expone los named exports (createWorker, createScheduler,
 * recognize, OEM, PSM, ...) como propiedades propias del namespace: sólo
 * `default` contiene el objeto real.
 *
 * Por eso `const { recognize } = await import("tesseract.js")` daba
 * `undefined` y el endpoint respondía 500 con:
 *     TypeError: recognize is not a function
 */
async function cargarTesseract(): Promise<typeof import("tesseract.js")> {
  const mod = await import("tesseract.js");
  return (mod as unknown as { default?: typeof import("tesseract.js") }).default ?? mod;
}

type TesseractModule = Awaited<ReturnType<typeof cargarTesseract>>;
type SchedulerTesseract = ReturnType<TesseractModule["createScheduler"]>;

/**
 * Pool persistente de workers de Tesseract.
 *
 * Reemplaza el `recognize()` one-shot: en vez de arrancar el core y cargar el
 * modelo `spa+eng` en **cada** request (~2.6–3 s incluso para una imagen
 * minúscula), se inicializa una sola vez por proceso y se reutiliza. Además
 * `createScheduler` serializa los trabajos: con 2 workers, como mucho hay 2
 * reconocimientos en paralelo, evitando picos de RAM/CPU y los 500 esporádicos
 * por concurrencia que tenía la versión anterior.
 *
 * La promesa se memoiza para que dos escaneos simultáneos no levanten dos
 * pools distintos. Si la inicialización falla, el estado se resetea para
 * permitir reintentos posteriores.
 */
let poolPromise: Promise<SchedulerTesseract> | null = null;
const workersCreados: unknown[] = [];

async function construirPool(): Promise<SchedulerTesseract> {
  const tesseract = await cargarTesseract();

  if (
    typeof tesseract.createScheduler !== "function" ||
    typeof tesseract.createWorker !== "function"
  ) {
    throw new Error(
      "No se pudo inicializar el motor OCR: 'createScheduler'/'createWorker' no están disponibles en tesseract.js."
    );
  }

  const scheduler = tesseract.createScheduler();
  const logger = () => {
    /* silencioso: evitar ruido en logs de producción */
  };

  for (let i = 0; i < WORKERS_OCR; i++) {
    const worker = await tesseract.createWorker(IDIOMAS, undefined, {
      cachePath: CACHE_DIR_TESSERACT,
      logger,
      errorHandler: (err: unknown) => {
        // El worker no debe tumbar el proceso Node ante un error puntual.
        console.error("[ocrService] error en worker de tesseract:", err);
      },
    });
    scheduler.addWorker(worker);
    workersCreados.push(worker);
  }

  return scheduler;
}

/** Devuelve el pool de workers, inicializándolo la primera vez. */
export function obtenerPoolOcr(): Promise<SchedulerTesseract> {
  if (!poolPromise) {
    poolPromise = construirPool().catch((err) => {
      // Permite reintentar en la siguiente petición si falló la inicialización.
      poolPromise = null;
      throw err;
    });
  }
  return poolPromise;
}

/** Cierra el pool y libera los workers (usado en el apagado ordenado). */
export async function cerrarPoolOcr(): Promise<void> {
  if (!poolPromise) return;
  const pool = poolPromise;
  poolPromise = null;
  try {
    const scheduler = await pool;
    await scheduler.terminate();
  } catch {
    /* ignora fallos al cerrar */
  } finally {
    workersCreados.length = 0;
  }
}

/** Envuelve una promesa con un timeout que rechaza con `OcrTimeoutError`. */
function conTimeout<T>(promesa: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new OcrTimeoutError(ms)), ms);
    // No mantener el event loop vivo solo por este temporizador.
    if (typeof timer.unref === "function") timer.unref();
  });
  return Promise.race([promesa, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  }) as Promise<T>;
}

/**
 * Ejecuta tesseract.js (spa+eng) sobre un buffer de imagen en memoria usando
 * el pool persistente, con timeout por escaneo.
 */
export async function extraerTexto(imagen: Buffer): Promise<ResultadoExtraccion> {
  const scheduler = await obtenerPoolOcr();

  const { data } = await conTimeout(
    scheduler.addJob("recognize", imagen),
    TIMEOUT_ESCANEO_MS
  );

  const textoCrudo = (data?.text ?? "").replace(/\r/g, "").trim();
  const confianzaRaw = Number(data?.confidence ?? 0);

  return {
    textoCrudo,
    // tesseract devuelve 0..100
    confianza: redondear(Math.max(0, Math.min(1, confianzaRaw / 100)), 4),
  };
}

// =============================================================================
// Parser de comprobante
// =============================================================================
const UUID_FEL_REGEX =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const NIT_REGEX = /\b(\d{2,12})\s*-?\s*(\d?)\b/g;

export function parsearComprobante(textoCrudo: string): ComprobanteOcrDTO {
  const lineas = textoCrudo.split("\n").map((l) => l.trim());
  const texto = textoCrudo;

  // --- tipo de comprobante ---
  let tipocomprobante: string | null = null;
  const t = normalizar(texto);
  if (/\bFACTURA\b/.test(t)) tipocomprobante = "FACTURA";
  else if (/\bRECIBO\b/.test(t)) tipocomprobante = "RECIBO";
  else if (/\bNOTA DE (CREDITO|DEBITO)\b/.test(t)) {
    tipocomprobante = /NOTA DE CREDITO/.test(t) ? "NOTA DE CREDITO" : "NOTA DE DEBITO";
  }

  // --- uuid FEL ---
  const uuidMatch = texto.match(UUID_FEL_REGEX);
  const uuid = uuidMatch ? uuidMatch[0].toUpperCase() : null;

  // --- número y serie ---
  let numero: string | null = null;
  let serie: string | null = null;

  // 1) Formato FEL / DTE: `Serie:` y `No:` (a menudo en líneas consecutivas).
  //    La serie FEL es alfanumérica de 8 caracteres (p. ej. "7A2B66F5").
  const serieFEL = texto.match(/SERIE\s*[:.]?\s*([A-Z0-9]{1,10})\b/i);
  if (serieFEL) serie = serieFEL[1].toUpperCase();

  const numeroFEL = texto.match(/\bNO\s*[:.]?\s*(\d{4,20})\b/i);
  if (numeroFEL) numero = numeroFEL[1];

  // 2) Respaldo: `Factura Cambiaria # 00363` (no hay `No:` del DTE).
  if (!numero) {
    const cambiaria = texto.match(
      /FACTURA\s+CAMBIARIA\s*(?:NO\.?|N[ÚU]MERO|#)?\s*[:.#]?\s*([A-Z]{0,3}-?\d{1,15})/i
    );
    if (cambiaria) numero = cambiaria[1].toUpperCase();
  }

  // 3) Patrones genéricos (facturas comerciales no FEL).
  const patronesNumero = [
    /(?:FACTURA|FEL|RECIBO|DOCUMENTO|DPI)?\s*(?:NO\.?|NUMERO|NUM\.?|#)\s*[:.]?\s*([A-Z]{0,3}[-]?\d{1,15})/i,
    /\b([A-Z]{1,3}-\d{3,15})\b/i,
    /\bSERIE\s*[:.]?\s*([A-Z]{1,3})\b/i,
  ];

  if (!numero || !serie) {
    for (const linea of lineas) {
      for (const patron of patronesNumero) {
        const m = linea.match(patron);
        if (m && m[1]) {
          const valor = m[1].toUpperCase();
          if (/^[A-Z]{1,3}-\d{1,5}$/.test(valor) && !serie) {
            serie = valor.split("-")[0];
            if (!numero) numero = valor.split("-")[1];
          } else if (!numero) {
            numero = valor;
          }
          break;
        }
      }
      if (numero && serie) break;
    }
  }

  // --- fecha de emisión (normalizada YYYY-MM-DD) ---
  let fechaemision: string | null = null;
  const fechaConEtiqueta = texto.match(
    /FECHA(?:\s+DE\s+EMISI[OÓ]N)?\s*[:.]?\s*(\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}-\d{2}-\d{2})/i
  );
  const fechaSuelta = texto.match(/\b(\d{1,2}[/-]\d{1,2}[/-]\d{4})\b/);
  const fechaRaw = fechaConEtiqueta?.[1] ?? fechaSuelta?.[1] ?? null;
  if (fechaRaw) fechaemision = normalizarFecha(fechaRaw);

  // --- NIT del emisor ---
  const nit = extraerNitEmisor(lineas, texto);

  return { tipocomprobante, numero, serie, uuid, fechaemision, nit };
}

/**
 * Extrae el NIT **del emisor** evitando el del receptor.
 *
 * En la FEL aparecen dos NIT: el del emisor (arriba) y el del
 * `Nombre Receptor` / `Receptor` (abajo). Reglas:
 *  1. Solo se consideran líneas **anteriores** a la de `Receptor`.
 *  2. Se descartan números precedidos por `Tel`/`Teléfono`.
 *  3. Se prefiere el primer NIT con formato válido `NNNNNNN-N`; si no lo
 *     hay, se acepta un número de 2–12 dígitos etiquetado como NIT.
 */
export function extraerNitEmisor(lineas: string[], texto?: string): string | null {
  const fuente = lineas.length > 0 ? lineas : (texto ?? "").split("\n");

  // Límite: la primera línea que mencione al receptor.
  let limite = fuente.length;
  for (let i = 0; i < fuente.length; i++) {
    if (/\b(NOMBRE\s+)?RECEPTOR\b/i.test(fuente[i])) {
      limite = i;
      break;
    }
  }
  const zonaEmisor = fuente.slice(0, limite);
  const bloque = zonaEmisor.join("\n");

  // NIT etiquetado, con formato guionado preferente.
  const etiquetados = [...bloque.matchAll(/NIT\s*[:.]?\s*([0-9]{2,12}\s*-?\s*[0-9Kk]?)/gi)];
  if (etiquetados.length > 0) {
    const conGuion = etiquetados.find((m) => /\d\s*-\s*[0-9Kk]/.test(m[1]));
    const elegido = (conGuion ?? etiquetados[0])[1].replace(/\s+/g, "");
    return elegido.toUpperCase();
  }

  // Respaldo: primer número con formato NIT no precedido por Tel.
  const candidatos = [...bloque.matchAll(NIT_REGEX)];
  for (const m of candidatos) {
    const inicio = Math.max(0, (m.index ?? 0) - 24);
    const contexto = bloque.slice(inicio, m.index ?? 0);
    if (/\b(TEL|TELEFONO|TEL[ÉE]FONO|FAX)\b/i.test(contexto)) continue;
    if (m[2] !== undefined) return `${m[1]}-${m[2]}`.toUpperCase();
  }

  return null;
}

/** Normaliza dd/mm/yyyy, dd-mm-yy o yyyy-mm-dd a "YYYY-MM-DD". */
export function normalizarFecha(raw: string): string | null {
  const limpio = raw.trim();

  const iso = limpio.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;

  const dmy = limpio.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/);
  if (dmy) {
    let anio = Number(dmy[3]);
    if (anio < 100) anio += anio <= 50 ? 2000 : 1900;
    const dia = Number(dmy[1]);
    const mes = Number(dmy[2]);
    if (mes < 1 || mes > 12 || dia < 1 || dia > 31) return null;
    return `${anio}-${String(mes).padStart(2, "0")}-${String(dia).padStart(2, "0")}`;
  }

  return null;
}

/** NIT comparable: solo dígitos. */
export function normalizarNit(nit: string | null | undefined): string {
  if (!nit) return "";
  return nit.replace(/[^0-9]/g, "");
}

// =============================================================================
// Parser de ítems
// =============================================================================
export type LineaParseada = {
  descripcion: string;
  productocodigo: string | null;
  cantidad: number | null;
  costounit: number | null;
  unidad: string | null;
  /** Total de la fila tal como aparece en la factura (si se pudo leer). */
  total: number | null;
  /** `true` si `cantidad × costounit` no cuadra con `total` (±0.05). */
  inconsistente: boolean;
};

/** Unidades de medida reconocibles dentro de la descripción. */
const UNIDADES_PATRON = /\b(L|LT|LTS|LITRO|LITROS|ML|KG|KGS|KILO|KILOS|QQ|QUINTAL|QUINTALES|LB|LBS|LIBRA|LIBRAS|G|GR|GRAMO|GRAMOS|CC|M|MTS|METRO|METROS|U|UN|UND|UNIDAD|UNIDADES|BOLSA|BOLSAS|CAJA|CAJAS|GAL|GALON|GALONES|SACO|SACOS|FCO|FRASCO|SOBRE|SOBRES)\b/i;

/** Tolerancia aritmética al validar `cantidad × costounit ≈ total`. */
const TOLERANCIA_TOTAL = 0.05;

/**
 * Segmento de impuestos por línea: `IVA 12 %: 151.07`, `IVA 12% 151.07`, etc.
 * Se elimina **antes** de extraer `costounit` y `total`, porque de lo
 * contrario sus dígitos se confunden con las columnas numéricas.
 */
const SEGMENTO_IMPUESTO = /\bIVA\s*\d+(?:[.,]\d+)?\s*%?\s*:?\s*[\d.,]+/gi;

/** Encabezado de la tabla de ítems (FEL y facturas comerciales). */
const ENCABEZADO_TABLA = (l: string): boolean => {
  const t = normalizar(l);
  const tieneCantidad = /\bCANTIDAD\b/.test(t) || /\bCANT\.?\b/.test(t);
  const tieneColumna =
    /\bDESCRIPCI|\bDESCRIPCION\b|\bP\.?\s*UNIT|\bPRECIO\s+UNIT|\bUNITARIO\b|\bTOTAL\b/.test(t);
  return tieneCantidad && tieneColumna;
};

/** Pie de la tabla: a partir de aquí ya no hay ítems. */
const PIE_TABLA =
  /^(SUBTOTAL|TOTAL|GRAN TOTAL|TOTAL A PAGAR|SON\s*:|SUJETO A PAGOS|CERTIFICADOR|IVA\b|IMPUESTO|DESCUENTO TOTAL|MONTO EN LETRAS|RECIBIDO|CAMBIO|VUELTO)/i;

/**
 * Líneas de encabezado/datos del emisor-receptor que nunca son ítems.
 * Se aplica también en el modo **fallback** (sin encabezado de tabla
 * detectado), que es donde más falsos positivos aparecían.
 */
const LINEAS_ENCABEZADO = new RegExp(
  "^(" +
    [
      "FACTURA",
      "SERIE",
      "NO\\s*[:.]",
      "NUMERO",
      "FECHA",
      "PLAZO",
      "MONTO",
      "TRANSFERENCIA",
      "FORMA DE PAGO",
      "FORMA",
      "PAGO",
      "CODIGO RECEPTOR",
      "CODIGO",
      "NIT",
      "TEL",
      "TELEFONO",
      "EMAIL",
      "CORREO",
      "DIRECCION",
      "CLIENTE",
      "NOMBRE RECEPTOR",
      "NOMBRE",
      "RECEPTOR",
      "CERTIFICADOR",
      "SUJETO A PAGOS",
      "SON\\s*:",
      "CANTIDAD",
      "DESCRIPCI",
      "PRECIO",
      "UNITARIO",
      "IMPORTE",
      "PAGINA",
      "RESOLUCION",
      "AUTORIZACION",
      "DPI",
    ].join("|") +
    ")\\b",
  "i"
);

/** Patrones de ítem, en orden de intento. */
const PATRONES_ITEM: RegExp[] = [
  // CANTIDAD  CODIGO  DESCRIPCION  COSTO
  /^\s*(\d{1,6}(?:[.,]\d{1,3})?)\s+([A-Z0-9][A-Z0-9._-]{1,20})\s+(.{3,}?)\s+([0-9][0-9.,]*)\s*$/,
  // CANTIDAD  DESCRIPCION  COSTO
  /^\s*(\d{1,6}(?:[.,]\d{1,3})?)\s+(.{3,}?)\s+([0-9][0-9.,]*)\s*$/,
  // DESCRIPCION  CANTIDAD  COSTO  TOTAL
  /^\s*(.{6,}?)\s+(\d{1,6}(?:[.,]\d{1,3})?)\s+([0-9][0-9.,]*)\s+([0-9][0-9.,]*)\s*$/,
];

/**
 * `CANTIDAD [B|S] DESCRIPCION  P.UNIT  TOTAL` (FEL ya sin el segmento de IVA).
 * La cantidad admite coma decimal y separador de miles.
 */
const PATRON_FEL_FILA =
  /^\s*(\d{1,6}(?:[.,]\d{1,3})?)\s+(.{3,}?)\s+([0-9][0-9.,]*)\s+([0-9][0-9.,]*)\s*$/;

/**
 * Limpia una fila FEL: quita el segmento `IVA x %: n` y el token aislado
 * `B`/`S`. Devuelve el texto con espacios colapsados.
 */
function limpiarFilaFEL(linea: string): string {
  let limpia = linea.replace(SEGMENTO_IMPUESTO, " ");
  // El token B/S solo aparece inmediatamente después de la cantidad.
  limpia = limpia.replace(
    /^(\s*\d{1,6}(?:[.,]\d{1,3})?)\s+[BS]\s+/,
    "$1 "
  );
  return limpia.replace(/\s+/g, " ").trim();
}

export function parsearItems(textoCrudo: string): LineaParseada[] {
  const lineas = textoCrudo.split("\n");
  const resultado: LineaParseada[] = [];

  // ---------------------------------------------------------------------
  // Delimitación estricta de la tabla de ítems.
  // Se empieza a parsear SOLO después del encabezado de la tabla y se
  // detiene en el pie. Si no hay encabezado explícito se usa el modo
  // fallback (todo el texto, filtrando líneas de cabecera conocidas).
  // ---------------------------------------------------------------------
  let indiceEncabezado = -1;
  for (let i = 0; i < lineas.length; i++) {
    if (ENCABEZADO_TABLA(lineas[i])) {
      indiceEncabezado = i;
      break;
    }
  }

  const hayTablaDelimitada = indiceEncabezado >= 0;
  const lineasAExaminar = hayTablaDelimitada
    ? lineas.slice(indiceEncabezado + 1)
    : lineas;

  // Detecta si la última columna es un total (para derivar costo unitario)
  const esFilaConTotal = (l: string) =>
    PATRONES_ITEM[2].test(l) && !PATRONES_ITEM[1].test(l);

  for (const linea of lineasAExaminar) {
    const limpia = linea.replace(/\s+/g, " ").trim();
    if (limpia.length < 6) continue;

    // Fin de la tabla.
    if (PIE_TABLA.test(limpia)) {
      if (hayTablaDelimitada) break;
      continue;
    }

    if (LINEAS_ENCABEZADO.test(limpia)) continue;
    // Una línea de ítem debe contener al menos un dígito.
    if (!/\d/.test(limpia)) continue;

            let descripcion = "";
    let productocodigo: string | null = null;
    let cantidad: number | null = null;
    let costo: number | null = null;
    let total: number | null = null;

    // La columna B/S y los segmentos de IVA se eliminan SIEMPRE, antes de
    // probar cualquier patrón: en el modo fallback la fila FEL puede llegar
    // sin columnas de impuesto/total y, si no se limpia, el token `B`/`S`
    // termina dentro de la descripción (o se toma como código).
    const filaLimpia = limpiarFilaFEL(limpia);
    const filaTraiaColumnaBS = /^\s*\d{1,6}(?:[.,]\d{1,3})?\s+[BS]\s+/.test(limpia);
    const mFel = filaLimpia.match(PATRON_FEL_FILA);

    // 1) CANTIDAD CODIGO DESCRIPCION COSTO
    // Solo se intenta si la fila NO traía columna B/S. En una fila FEL la
    // primera palabra tras la cantidad es el inicio de la descripción
    // (p. ej. "ION"), no un código, y este patrón la descartaría.
    const m1 = filaTraiaColumnaBS ? null : filaLimpia.match(PATRONES_ITEM[0]);

    if (mFel) {
      cantidad = aNumero(mFel[1]);
      descripcion = mFel[2].trim();
      costo = aNumero(mFel[3]);
      total = aNumero(mFel[4]);
    } else if (m1) {
      cantidad = aNumero(m1[1]);
      productocodigo = m1[2].toUpperCase();
      descripcion = m1[3].trim();
      costo = aNumero(m1[4]);
    } else {
      const m3 = filaLimpia.match(PATRONES_ITEM[2]);
      const m2 = filaLimpia.match(PATRONES_ITEM[1]);

      if (m3 && esFilaConTotal(filaLimpia)) {
        // DESCRIPCION CANTIDAD COSTO TOTAL
        descripcion = m3[1].trim();
        cantidad = aNumero(m3[2]);
        const costoUnit = aNumero(m3[3]);
        total = aNumero(m3[4]);
        costo = costoUnit;
        if (costo === null && total !== null && cantidad) {
          costo = redondear(total / cantidad, 4);
        }
      } else if (m2) {
        // CANTIDAD DESCRIPCION COSTO
        cantidad = aNumero(m2[1]);
        descripcion = m2[2].trim();
        costo = aNumero(m2[3]);
      }
    }

    if (!descripcion || descripcion.length < 3) continue;
    if (cantidad === null && costo === null) continue;
    // Descarta cabeceras de tabla y totales sueltos sin texto real.
    if (descripcion.split(" ").every((p) => /^[^A-Za-zÁÉÍÓÚÑÜ]+$/.test(p) === false && p.length <= 2)) continue;
    // Descripción que sigue siendo una etiqueta de encabezado.
    if (LINEAS_ENCABEZADO.test(descripcion)) continue;

    // Validación aritmética: cantidad × costo debe cuadrar con el total.
    let inconsistente = false;
    if (cantidad !== null && costo !== null && total !== null && cantidad > 0) {
      inconsistente = Math.abs(cantidad * costo - total) > TOLERANCIA_TOTAL;
    }

    // Unidad detectada dentro de la descripción
    let unidad: string | null = null;
    const unidadMatch = descripcion.match(UNIDADES_PATRON);
    if (unidadMatch) unidad = unidadMatch[1].toUpperCase();

    // Código embebido tipo "ABC-123" al inicio de la descripción
    if (!productocodigo) {
      const codigoEmbedido = descripcion.match(/^([A-Z]{1,4}-?\d{2,8})\b/i);
      if (codigoEmbedido) productocodigo = codigoEmbedido[1].toUpperCase();
    }

    resultado.push({
      descripcion: descripcion.replace(/\s{2,}/g, " ").trim(),
      productocodigo,
      cantidad,
      costounit: costo === null ? null : redondear(costo, 4),
      unidad,
      total,
      inconsistente,
    });

    if (resultado.length >= 200) break;
  }

  return resultado;
}

// =============================================================================
// Match de proveedor
// =============================================================================
type ProveedorDb = { id: string; nombre: string; nit: string | null };

export async function resolverProveedor(
  prisma: PrismaClient,
  opciones: { proveedorId?: string | null; nitDetectado: string | null; textoCrudo: string }
): Promise<{ proveedor: ProveedorOcrDTO | null; advertencias: string[] }> {
  const advertencias: string[] = [];
  const nitDetectado = opciones.nitDetectado;
  const nitNormalizado = normalizarNit(nitDetectado);

  const proveedores = (await prisma.proveedor.findMany({
    select: { id: true, nombre: true, nit: true },
  })) as ProveedorDb[];

  // 1) Match explícito por proveedorId enviado en el FormData
  if (opciones.proveedorId) {
    const porId = proveedores.find((p) => p.id === opciones.proveedorId);
    if (!porId) {
      advertencias.push("El proveedorId enviado no existe en la base de datos.");
      return { proveedor: null, advertencias };
    }

    const coincidenciaNit =
      nitNormalizado.length > 0 && normalizarNit(porId.nit) === nitNormalizado;

    if (nitNormalizado && !coincidenciaNit) {
      advertencias.push(
        "El NIT detectado en el documento no coincide con el proveedor seleccionado."
      );
    }

    return {
      proveedor: {
        id: porId.id,
        nit: nitDetectado ?? porId.nit,
        nombre: porId.nombre,
        coincidenciaNit,
      },
      advertencias,
    };
  }

  // 2) Match por NIT normalizado (sin guiones)
  if (nitNormalizado) {
    const porNit = proveedores.find((p) => normalizarNit(p.nit) === nitNormalizado);
    if (porNit) {
      return {
        proveedor: {
          id: porNit.id,
          nit: nitDetectado ?? porNit.nit,
          nombre: porNit.nombre,
          coincidenciaNit: true,
        },
        advertencias,
      };
    }
  }

  // 3) Match difuso por nombre en el encabezado del documento
  const encabezado = opciones.textoCrudo.split("\n").slice(0, 18).join("\n");
  let mejor: { proveedor: ProveedorDb; score: number } | null = null;

  for (const p of proveedores) {
    const scoreCompleto = similitud(encabezado, p.nombre);
    const scoreTokens = similitudTokens(encabezado, p.nombre);
    const score = Math.max(scoreCompleto * 0.9, scoreTokens);

    if (!mejor || score > mejor.score) mejor = { proveedor: p, score };
  }

  if (mejor && mejor.score >= UMBRAL_SIMILITUD_PROVEEDOR) {
    advertencias.push(
      `Proveedor identificado por nombre (${Math.round(mejor.score * 100)}% de similitud). Verifique el NIT.`
    );
    return {
      proveedor: {
        id: mejor.proveedor.id,
        nit: nitDetectado ?? mejor.proveedor.nit,
        nombre: mejor.proveedor.nombre,
        coincidenciaNit:
          nitNormalizado.length > 0 &&
          normalizarNit(mejor.proveedor.nit) === nitNormalizado,
      },
      advertencias,
    };
  }

  if (!nitDetectado && !mejor) {
    advertencias.push("No se pudo identificar al proveedor en el documento.");
  } else if (nitDetectado) {
    advertencias.push("El NIT detectado no coincide con ningún proveedor registrado.");
  }

  return {
    proveedor: nitDetectado
      ? { id: null, nit: nitDetectado, nombre: null, coincidenciaNit: false }
      : null,
    advertencias,
  };
}

// =============================================================================
// Match de ítems contra el catálogo
// =============================================================================
type ProductoDb = {
  id: string;
  codigo: string;
  nombre: string;
  ingredienteactivo: string | null;
  precioref: unknown;
  unidad: { abreviatura: string } | null;
};

export function construirIndiceProductos(productos: ProductoDb[]) {
  const porCodigo = new Map<string, ProductoDb>();
  for (const p of productos) {
    porCodigo.set(normalizar(p.codigo), p);
    porCodigo.set(p.codigo.replace(/[^A-Za-z0-9]/g, "").toUpperCase(), p);
  }
  return { productos, porCodigo };
}

function aCandidato(p: ProductoDb): CandidatoProductoOcrDTO {
  return {
    id: p.id,
    nombre: p.nombre,
    codigo: p.codigo,
    precioref: p.precioref === null || p.precioref === undefined ? null : Number(p.precioref),
  };
}

export function mapearItem(
  linea: LineaParseada,
  indice: ReturnType<typeof construirIndiceProductos>,
  confianzaGlobal: number
): ItemOcrDTO {
  const { productos, porCodigo } = indice;

  let matchExacto: ProductoDb | null = null;

  // 1) Código exacto (con o sin guiones)
  if (linea.productocodigo) {
    const key = linea.productocodigo.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
    matchExacto = porCodigo.get(key) ?? porCodigo.get(normalizar(linea.productocodigo)) ?? null;
  }

  // 2) Código embebido dentro de la descripción
  if (!matchExacto) {
    for (const token of tokenizar(linea.descripcion)) {
      const porToken = porCodigo.get(token);
      if (porToken) {
        matchExacto = porToken;
        break;
      }
    }
  }

  // 3) Similitud de nombre / ingrediente activo
  const ranking = productos
    .map((p) => {
      const sNombre = Math.max(
        similitud(linea.descripcion, p.nombre),
        similitudTokens(linea.descripcion, p.nombre)
      );
      const sIngrediente = p.ingredienteactivo
        ? Math.max(
            similitud(linea.descripcion, p.ingredienteactivo),
            similitudTokens(linea.descripcion, p.ingredienteactivo)
          )
        : 0;
      return { producto: p, score: Math.max(sNombre, sIngrediente * 0.95) };
    })
    .filter((r) => r.score > 0.35)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_CANDIDATOS);

  const productoFinal = matchExacto ?? (ranking[0] && ranking[0].score >= UMBRAL_SIMILITUD_PRODUCTO ? ranking[0].producto : null);

  const candidatos: CandidatoProductoOcrDTO[] = [];
  const vistos = new Set<string>();
  if (matchExacto) {
    candidatos.push(aCandidato(matchExacto));
    vistos.add(matchExacto.id);
  }
  for (const r of ranking) {
    if (candidatos.length >= MAX_CANDIDATOS) break;
    if (vistos.has(r.producto.id)) continue;
    candidatos.push(aCandidato(r.producto));
    vistos.add(r.producto.id);
  }

  // Nivel de confianza de la línea
  let nivelConfianza = confianzaGlobal;
  if (matchExacto) {
    nivelConfianza = Math.max(nivelConfianza, 0.97);
  } else if (productoFinal && ranking[0]) {
    nivelConfianza = redondear(
      Math.min(0.94, confianzaGlobal * 0.6 + ranking[0].score * 0.4),
      4
    );
  } else {
    nivelConfianza = redondear(Math.min(confianzaGlobal, 0.45), 4);
  }

          const tieneDatosMinimos = linea.cantidad !== null && linea.cantidad > 0 && linea.costounit !== null;
  const requiereRevision =
    !matchExacto ||
    nivelConfianza < UMBRAL_CONFIANZA_LINEA ||
    !tieneDatosMinimos ||
    !productoFinal ||
    // La aritmética de la fila no cuadra: el operador debe validar el costo.
    linea.inconsistente;

  return {
    productoid: productoFinal?.id ?? null,
    productocodigo: linea.productocodigo ?? productoFinal?.codigo ?? null,
    descripcion: linea.descripcion,
    cantidad: linea.cantidad,
    costounit: linea.costounit,
    unidad: linea.unidad ?? productoFinal?.unidad?.abreviatura ?? null,
    nivelConfianza: redondear(nivelConfianza, 4),
    requiereRevision,
    candidatos,
  };
}

// =============================================================================
// Orquestador
// =============================================================================
const UMBRAL_TEXTO_MINIMO = 12;

export type EntradaEscaneo = {
  textoCrudo: string;
  confianza: number;
  proveedorId?: string | null;
};

export type SalidaEscaneo =
  | { tipo: "ok"; escaneo: EscaneoOcrDTO }
  | { tipo: "sin_texto"; textoCrudo: string; confianza: number };

/**
 * Convierte el texto crudo del OCR en el DTO del contrato §4.1,
 * cruzando proveedor e ítems contra la base de datos.
 */
export async function interpretarEscaneo(
  prisma: PrismaClient,
  entrada: EntradaEscaneo
): Promise<SalidaEscaneo> {
  const textoCrudo = entrada.textoCrudo;
  const sinTextoUtil =
    textoCrudo.replace(/[^A-Za-z0-9ÁÉÍÓÚÑÜáéíóúñü]/g, "").length < UMBRAL_TEXTO_MINIMO;

  if (sinTextoUtil) {
    return { tipo: "sin_texto", textoCrudo, confianza: entrada.confianza };
  }

  const advertencias: string[] = [];

  const comprobante = parsearComprobante(textoCrudo);
  if (!comprobante.numero) advertencias.push("No se pudo leer el número de comprobante.");
  if (!comprobante.fechaemision) advertencias.push("No se pudo leer la fecha de emisión.");
  if (!comprobante.nit) advertencias.push("No se pudo leer el NIT del emisor (NIT).");
  if (!comprobante.uuid) advertencias.push("No se detectó UUID de factura electrónica (FEL).");

  const { proveedor, advertencias: advProveedor } = await resolverProveedor(prisma, {
    proveedorId: entrada.proveedorId ?? null,
    nitDetectado: comprobante.nit,
    textoCrudo,
  });
  advertencias.push(...advProveedor);

  const productosDb = (await prisma.producto.findMany({
    where: { activo: true },
    select: {
      id: true,
      codigo: true,
      nombre: true,
      ingredienteactivo: true,
      precioref: true,
      unidad: { select: { abreviatura: true } },
    },
    orderBy: { nombre: "asc" },
  })) as ProductoDb[];

  if (productosDb.length === 0) {
    advertencias.push("No hay productos activos en el catálogo para comparar.");
  }

  const indice = construirIndiceProductos(productosDb);
  const lineas = parsearItems(textoCrudo);

  const items = lineas.map((l) => mapearItem(l, indice, entrada.confianza));

  if (items.length === 0) {
    advertencias.push("No se detectaron líneas de producto en el documento.");
  }

  // Validación aritmética: reporta las filas donde cantidad × costo ≠ total.
  lineas.forEach((linea, idx) => {
    if (!linea.inconsistente) return;
    advertencias.push(
      `Línea ${idx + 1} ("${linea.descripcion}"): cantidad × costo no coincide con el total ` +
        `(${linea.cantidad} × ${linea.costounit} ≠ ${linea.total}). Verifique el costo.`
    );
  });

  const sinMapear = items.filter((i) => i.productoid === null).length;
  if (sinMapear > 0) {
    advertencias.push(
      `${sinMapear} de ${items.length} producto(s) no pudieron asociarse al catálogo.`
    );
  }

  const requiereRevisionManual =
    entrada.confianza < UMBRAL_CONFIANZA_GLOBAL ||
    items.length === 0 ||
    items.some((i) => i.requiereRevision);

  return {
    tipo: "ok",
    escaneo: {
      confianza: entrada.confianza,
      motor: MOTOR_OCR,
      textoCrudo,
      comprobante,
      proveedor,
      items,
      advertencias,
      requiereRevisionManual,
    },
  };
}
