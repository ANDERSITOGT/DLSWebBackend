import path from "path";
import type { PrismaClient } from "@prisma/client";
import { normalizarComprobante } from "./core/comprobante";

/** Mensaje de advertencia por factura ya registrada (alerta temprana del OCR). */
const ADVERTENCIA_FACTURA_DUPLICADA =
  "Esta factura ya fue registrada anteriormente. Verifica el número de comprobante antes de continuar.";

/**
 * Alerta temprana: comprueba si el comprobante leído ya existe en la BD y, de
 * ser así, añade una advertencia al escaneo para que el operador lo sepa
 * **antes** de intentar guardar el ingreso.
 *
 * Reutiliza `normalizarComprobante` (la misma normalización que la persistencia
 * y el índice único) para que `"00363"` y `"363"` colisionen igual. Es solo
 * informativa: la barrera definitiva es el 409 `FACTURA_DUPLICADA` del backend.
 */
async function advertirFacturaDuplicada(
  prisma: PrismaClient,
  comprobante: ComprobanteOcrDTO,
  proveedorId: string | null | undefined
): Promise<string[]> {
  const norm = normalizarComprobante({
    numero: comprobante.numero,
    serie: comprobante.serie,
    uuid: comprobante.uuid,
  });

  const condiciones: { uuid?: string; proveedorid?: string; numero?: string; serie?: string | null }[] = [];
  if (norm.uuid) condiciones.push({ uuid: norm.uuid });
  if (proveedorId && norm.numero) {
    condiciones.push({ proveedorid: proveedorId, numero: norm.numero, serie: norm.serie });
  }
  if (condiciones.length === 0) return [];

  const existente = await prisma.comprobante_fiscal.findFirst({
    where: { OR: condiciones },
    select: { documento: { select: { consecutivo: true } } },
  });
  if (!existente) return [];

  const consecutivo = existente.documento?.consecutivo;
  return [
    consecutivo
      ? `Esta factura ya fue registrada anteriormente en el movimiento ${consecutivo}. Verifícala antes de continuar.`
      : ADVERTENCIA_FACTURA_DUPLICADA,
  ];
}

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
// Contrato de extracción con IA (OpenAI Vision)
// =============================================================================
/**
 * Resultado **crudo** de la IA. Deliberadamente desacoplado del DTO de salida
 * (§4.1): aquí sólo vienen datos leídos de la imagen, sin ids de BD ni
 * puntajes de matching. El DTO `EscaneoOcrDTO` se construye después pasando
 * estos datos por `resolverProveedor` y `mapearItem`, igual que con Tesseract.
 */
export type ComprobanteIA = {
  tipocomprobante: "FACTURA" | "RECIBO" | null;
  serie: string | null;
  numero: string | null;
  uuid: string | null;
  fechaemision: string | null;
  nitEmisor: string | null;
  nombreEmisor: string | null;
};

export type ItemIA = {
  codigo: string | null;
  descripcion: string;
  cantidad: number;
  costounit: number;
  unidad: string | null;
  totalLinea: number | null;
};

export type ExtraccionIA = {
  comprobante: ComprobanteIA;
  items: ItemIA[];
  confianza: number;
  advertencias: string[];
};

// =============================================================================
// Configuración
// =============================================================================
export const MOTOR_OCR = "tesseract.js";
/** Nombre del motor IA expuesto en `escaneo.motor`. */
export const MOTOR_IA = "openai-vision";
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

/** Error controlado cuando Tesseract no puede procesar la imagen. */
export class OcrError extends Error {
  constructor(message: string, public readonly causa?: unknown) {
    super(message);
    this.name = "OcrError";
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

  // `addJob` puede rechazarse (imagen corrupta o formato no reconocido).
  // IMPORTANTE: el manejador se adjunta ANTES del `Promise.race` de timeout.
  // Si se pasa la promesa sin `.catch` y gana el timer, Node 22 emite un
  // `unhandledRejection` que tumba el proceso entero.
  const job = Promise.resolve(scheduler.addJob("recognize", imagen)).catch((err) => {
    throw new OcrError("No se pudo procesar la imagen con Tesseract.", err);
  });

  const { data } = await conTimeout(job, TIMEOUT_ESCANEO_MS);

  const textoCrudo = (data?.text ?? "").replace(/\r/g, "").trim();
  const confianzaRaw = Number(data?.confidence ?? 0);

  return {
    textoCrudo,
    // tesseract devuelve 0..100
    confianza: redondear(Math.max(0, Math.min(1, confianzaRaw / 100)), 4),
  };
}

// =============================================================================
// Extracción con IA: OpenAI Vision (motor principal)
// =============================================================================

/** Modelo configurable; `gpt-4o-mini` por defecto por coste/calidad. */
const MODELO_OPENAI = (): string => process.env.OPENAI_MODEL || "gpt-4o-mini";
const OPENAI_URL = "https://api.openai.com/v1/chat/completions";
/** Timeout duro de la llamada a OpenAI (Vision + gpt-4o-mini suele tardar 3–8 s). */
const TIMEOUT_OPENAI_MS = 45_000;
/** Ancho máximo al que se reescala la imagen (ahorra tokens), si hay `sharp`. */
const ANCHO_MAXIMO_IA = 1280;
const MAX_ITEMS_IA = 200;

/**
 * Forma mínima de `sharp` que se usa (subconjunto tipado a mano). Se declara
 * aquí para no depender de los tipos del paquete, que es opcional.
 */
type SharpLike = (buffer: Buffer) => {
  resize: (opts: { width: number; withoutEnlargement: boolean }) => {
    jpeg: (opts: { quality: number }) => { toBuffer: () => Promise<Buffer> };
  };
};

/** ¿Hay motor IA configurado? */
export function iaDisponible(): boolean {
  return Boolean(process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY.trim());
}

/** Error controlado cuando OpenAI no está configurado. */
export class OpenAINoConfiguradaError extends Error {
  constructor() {
    super("OPENAI_API_KEY no está configurada.");
    this.name = "OpenAINoConfiguradaError";
  }
}

/** Error controlado cuando la llamada a OpenAI falla (red, HTTP, JSON...). */
export class OpenAIError extends Error {
  constructor(message: string, public readonly causa?: unknown) {
    super(message);
    this.name = "OpenAIError";
  }
}

/**
 * Carga `sharp` de forma opcional.
 *
 * `sharp` NO es dependencia de este proyecto (trae binarios nativos y
 * complica el despliegue). Se intenta usar solo si está instalada en el
 * entorno (reducir la imagen a 1280 px ahorra tokens de visión). Si no
 * existe, se devuelve `null` y se envía la imagen original: el endpoint
 * nunca debe romperse por una dependencia opcional ausente.
 *
 * El especificador se construye en runtime para que TypeScript no intente
 * resolver los tipos de `sharp` en tiempo de compilación.
 */
async function cargarSharp(): Promise<SharpLike | null> {
  const especificador = "sharp";
  try {
    const mod = (await import(especificador)) as { default?: unknown };
    const fn = mod.default ?? mod;
    return typeof fn === "function" ? (fn as SharpLike) : null;
  } catch {
    return null;
  }
}

/** ¿La imagen ya es lo bastante grande como para necesitar `detail: "high"`? */
async function medirDimensiones(
  buffer: Buffer
): Promise<{ ancho: number; alto: number } | null> {
  // JPEG: leer SOF0/SOF2. PNG: leer cabecera IHDR. Suficiente para decidir `detail`.
  try {
    if (buffer.length > 24 && buffer.toString("ascii", 1, 4) === "PNG") {
      return { ancho: buffer.readUInt32BE(16), alto: buffer.readUInt32BE(20) };
    }
    if (buffer.length > 4 && buffer[0] === 0xff && buffer[1] === 0xd8) {
      let offset = 2;
      while (offset + 9 < buffer.length) {
        if (buffer[offset] !== 0xff) {
          offset++;
          continue;
        }
        const marcador = buffer[offset + 1];
        // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15
        const esSOF =
          (marcador >= 0xc0 && marcador <= 0xc3) ||
          (marcador >= 0xc5 && marcador <= 0xc7) ||
          (marcador >= 0xc9 && marcador <= 0xcb) ||
          (marcador >= 0xcd && marcador <= 0xcf);
        if (esSOF) {
          return { alto: buffer.readUInt16BE(offset + 5), ancho: buffer.readUInt16BE(offset + 7) };
        }
        const largo = buffer.readUInt16BE(offset + 2);
        offset += 2 + largo;
      }
    }
  } catch {
    /* imagen con formato inesperado: se ignora */
  }
  return null;
}

/**
 * Prepara la imagen para el API: la reescala a `ANCHO_MAXIMO_IA` si es más
 * ancha (solo si `sharp` está disponible) y decide el `detail` de visión.
 */
async function prepararImagenIA(
  imagen: Buffer,
  mime: string
): Promise<{ base64: string; mime: string; detail: "high" | "auto" }> {
  let buffer = imagen;
  let tipo = mime || "image/jpeg";

  const sharp = await cargarSharp();
  if (sharp) {
    try {
      const redimensionada = await sharp(imagen)
        .resize({ width: ANCHO_MAXIMO_IA, withoutEnlargement: true })
        .jpeg({ quality: 82 })
        .toBuffer();
      buffer = redimensionada;
      tipo = "image/jpeg";
    } catch {
      // Si `sharp` falla con esta imagen, se envía la original.
      buffer = imagen;
      tipo = mime || "image/jpeg";
    }
  }

  // `detail: "high"` solo aporta en imágenes de alta resolución.
  const dimensiones = await medirDimensiones(buffer);
  const detail: "high" | "auto" =
    dimensiones && Math.max(dimensiones.ancho, dimensiones.alto) >= 1024 ? "high" : "auto";

  return { base64: buffer.toString("base64"), mime: tipo, detail };
}

/** Prompt del sistema con las reglas de facturación FEL de Guatemala. */
const PROMPT_SISTEMA = `Eres un experto en lectura de facturas de Guatemala (incluyendo FEL - Factura Electrónica en Línea, físicas y digitales). Extrae los datos de la imagen siguiendo EXACTAMENTE estas reglas.

COMPROBANTE:
1. "tipocomprobante": "FACTURA" o "RECIBO" (según lo que diga el documento).
2. "serie": valor de "Serie" o "Serie de DTE". Es alfanumérico (ej. "7A2B66F5"). Si no aparece, null.
3. "numero": valor de "No." o "Número de DTE". Si hay un "Número de DTE", ÚSALO e IGNORA "Control Interno" o "Factura Cambiaria #". Solo dígitos. Si no aparece, null.
4. "uuid": UUID de la FEL (formato 8-4-4-4-12). Si no aparece, null.
5. "fechaemision": fecha de emisión en formato ISO "YYYY-MM-DD". Si la fecha está en texto en español (ej. "23 de NOVIEMBRE 2026"), o como "dd/mm/yyyy" (ej. "27/06/2026"), conviértela. NUNCA uses otras fechas (plazo, vencimiento) que no sean la de EMISIÓN.
6. "nitEmisor": NIT del EMISOR/PROVEEDOR. IMPORTANTE: la factura tiene DOS NIT: el del emisor (normalmente arriba, junto al nombre/logo de la empresa) y el del receptor/cliente (normalmente abajo, junto a "Nombre Receptor", "Dirección" o "Código de Cliente"). Devuelve SOLO el del EMISOR. Si no puedes distinguirlos, null.
7. "nombreEmisor": razón social de la empresa que emite la factura. Si no aparece, null.

ITEMS (cada fila de producto de la tabla de detalle):
- "codigo": código del producto si existe (código, "Bien/Servicio", SKU). Si no, null.
- "descripcion": descripción LIMPIA del producto (sin columnas B/S, sin IVA, sin totales).
- "cantidad": la cantidad numérica de la fila (number, sin unidades).
- "costounit": PRECIO UNITARIO de la fila (number). NO lo confundas con el IVA ni con el TOTAL de la fila.
- "unidad": abreviatura de la unidad (ej. "KG", "L", "QQ") si está en la descripción. Si no, null.
- "totalLinea": el TOTAL de la fila (cantidad x costounit) tal como aparece en la factura (number). Si no puedes leerlo, null.
- Omite líneas de encabezado de la tabla (CANTIDAD, DESCRIPCIÓN, P.UNIT, TOTAL) y el pie (SUBTOTAL, IVA, TOTAL, SON, CERTIFICADOR, SUJETO A PAGOS).

CONFIANZA Y ADVERTENCIAS:
- "confianza": número de 0 a 1 (0.95+ si la imagen es nítida y legible, 0.5 si hay dudas).
- "advertencias": lista de strings con problemas detectados (ej. "El total de la línea 2 no coincide con cantidad x precio", "NIT del emisor no legible", "Fecha ilegible"). Si todo está bien, lista vacía.

Sé estrictamente literal con los números: copia los dígitos tal como se ven, no los inventes ni los redondees.`;

/** JSON Schema estricto devuelto por `response_format`. */
const ESQUEMA_IA = {
  name: "factura_gt",
  strict: true,
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["comprobante", "items", "confianza", "advertencias"],
    properties: {
      comprobante: {
        type: "object",
        additionalProperties: false,
        required: [
          "tipocomprobante",
          "serie",
          "numero",
          "uuid",
          "fechaemision",
          "nitEmisor",
          "nombreEmisor",
        ],
        properties: {
          tipocomprobante: { type: ["string", "null"], enum: ["FACTURA", "RECIBO", null] },
          serie: { type: ["string", "null"] },
          numero: { type: ["string", "null"] },
          uuid: { type: ["string", "null"] },
          fechaemision: { type: ["string", "null"] },
          nitEmisor: { type: ["string", "null"] },
          nombreEmisor: { type: ["string", "null"] },
        },
      },
      items: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["codigo", "descripcion", "cantidad", "costounit", "unidad", "totalLinea"],
          properties: {
            codigo: { type: ["string", "null"] },
            descripcion: { type: "string" },
            cantidad: { type: "number" },
            costounit: { type: "number" },
            unidad: { type: ["string", "null"] },
            totalLinea: { type: ["number", "null"] },
          },
        },
      },
      confianza: { type: "number" },
      advertencias: { type: "array", items: { type: "string" } },
    },
  },
} as const;

/** Valida y normaliza la respuesta cruda de OpenAI al contrato `ExtraccionIA`. */
function normalizarExtraccionIA(cruda: unknown): ExtraccionIA {
  if (!cruda || typeof cruda !== "object") {
    throw new OpenAIError("OpenAI devolvió una respuesta vacía o con formato inesperado.");
  }
  const obj = cruda as Record<string, any>;
  const comp = (obj.comprobante ?? {}) as Record<string, unknown>;

  const texto = (v: unknown): string | null =>
    typeof v === "string" && v.trim().length > 0 ? v.trim() : null;

  const numeroSeguro = (v: unknown): number | null => {
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string") return aNumero(v);
    return null;
  };

  const tipoRaw = texto(comp.tipocomprobante)?.toUpperCase() ?? null;
  const tipocomprobante: ComprobanteIA["tipocomprobante"] =
    tipoRaw === "FACTURA" || tipoRaw === "RECIBO" ? tipoRaw : null;

  const fechaRaw = texto(comp.fechaemision);
  const fechaemision = fechaRaw ? normalizarFechaAmplia(fechaRaw) : null;

  const comprobante: ComprobanteIA = {
    tipocomprobante,
    serie: texto(comp.serie),
    numero: texto(comp.numero),
    uuid: texto(comp.uuid)?.toUpperCase() ?? null,
    fechaemision,
    nitEmisor: texto(comp.nitEmisor),
    nombreEmisor: texto(comp.nombreEmisor),
  };

  const itemsRaw = Array.isArray(obj.items) ? obj.items : [];
  const items: ItemIA[] = [];
  for (const raw of itemsRaw.slice(0, MAX_ITEMS_IA)) {
    if (!raw || typeof raw !== "object") continue;
    const it = raw as Record<string, unknown>;
    const descripcion = texto(it.descripcion);
    if (!descripcion || descripcion.length < 2) continue;
    const cantidad = numeroSeguro(it.cantidad);
    const costounit = numeroSeguro(it.costounit);
    if (cantidad === null || costounit === null) continue;

    items.push({
      codigo: texto(it.codigo),
      descripcion,
      cantidad: redondear(cantidad, 4),
      costounit: redondear(costounit, 4),
      unidad: texto(it.unidad)?.toUpperCase() ?? null,
      totalLinea: numeroSeguro(it.totalLinea),
    });
  }

  const confianzaNum = numeroSeguro(obj.confianza);
  const confianza = redondear(Math.max(0, Math.min(1, confianzaNum ?? 0.85)), 4);

  const advertencias = Array.isArray(obj.advertencias)
    ? obj.advertencias.filter((a: unknown): a is string => typeof a === "string" && a.trim().length > 0)
    : [];

  return { comprobante, items, confianza, advertencias };
}

/**
 * Normaliza fechas de forma amplia (IA → ISO). Acepta `dd/mm/yyyy`,
 * `yyyy-mm-dd` (delegando en `normalizarFecha`) y textos en español como
 * `"23 de NOVIEMBRE 2026"` o `"23 NOV 2026"`.
 */
export function normalizarFechaAmplia(raw: string): string | null {
  const directa = normalizarFecha(raw);
  if (directa) return directa;

  const meses: Record<string, number> = {
    ENERO: 1, FEBRERO: 2, MARZO: 3, ABRIL: 4, MAYO: 5, JUNIO: 6,
    JULIO: 7, AGOSTO: 8, SEPTIEMBRE: 9, SETIEMBRE: 9, OCTUBRE: 10,
    NOVIEMBRE: 11, DICIEMBRE: 12,
    ENE: 1, FEB: 2, MAR: 3, ABR: 4, MAY: 5, JUN: 6,
    JUL: 7, AGO: 8, SEP: 9, SET: 9, OCT: 10, NOV: 11, DIC: 12,
  };

  const t = normalizar(raw).replace(/[.,]/g, " ");
  // "23 DE NOVIEMBRE DE 2026" | "23 NOVIEMBRE 2026" | "23 NOV 2026"
  const m = t.match(/(\d{1,2})\s*(?:DE\s+)?([A-Z]+)\s*(?:DE\s+)?(\d{2,4})/);
  if (m) {
    const dia = Number(m[1]);
    const mes = meses[m[2]];
    let anio = Number(m[3]);
    if (anio < 100) anio += anio <= 50 ? 2000 : 1900;
    if (mes && dia >= 1 && dia <= 31) {
      return `${anio}-${String(mes).padStart(2, "0")}-${String(dia).padStart(2, "0")}`;
    }
  }
  return null;
}

/**
 * Extrae el comprobante y los ítems con OpenAI Vision (`gpt-4o-mini`).
 *
 * - Rescala la imagen a 1280 px de ancho cuando `sharp` está disponible para
 *   gastar menos tokens; si no, envía el original con el `detail` adecuado.
 * - Fuerza `response_format: json_schema` con `strict: true`: la respuesta ya
 *   viene como objeto tipado, sin parseo frágil de texto.
 * - Lanza `OpenAINoConfiguradaError` / `OpenAIError`; el llamador decide si
 *   cae al respaldo de Tesseract.
 */
export async function extraerConOpenAI(
  imagen: Buffer,
  mime = "image/jpeg"
): Promise<ExtraccionIA> {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) throw new OpenAINoConfiguradaError();

  const { base64, mime: mimeEnviado, detail } = await prepararImagenIA(imagen, mime);

  const body = {
    model: MODELO_OPENAI(),
    temperature: 0,
    max_tokens: 2048,
    messages: [
      { role: "system" as const, content: PROMPT_SISTEMA },
      {
        role: "user" as const,
        content: [
          {
            type: "text" as const,
            text: "Extrae los datos de esta factura según el esquema.",
          },
          {
            type: "image_url" as const,
            image_url: { url: `data:${mimeEnviado};base64,${base64}`, detail },
          },
        ],
      },
    ],
    response_format: { type: "json_schema", json_schema: ESQUEMA_IA },
  };

  let respuesta: Response;
  try {
    respuesta = await conTimeout(
      fetch(OPENAI_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
      }),
      TIMEOUT_OPENAI_MS
    );
  } catch (err) {
    throw new OpenAIError(
      err instanceof OcrTimeoutError
        ? "OpenAI no respondió dentro del tiempo máximo."
        : "No se pudo conectar con OpenAI.",
      err
    );
  }

  if (!respuesta.ok) {
    const detalle = await respuesta.text().catch(() => "");
    throw new OpenAIError(
      `OpenAI respondió ${respuesta.status}: ${detalle.slice(0, 300)}`
    );
  }

  const json = (await respuesta.json().catch(() => null)) as
    | { choices?: { message?: { content?: string | null } }[] }
    | null;

  const contenido = json?.choices?.[0]?.message?.content;
  if (!contenido) {
    throw new OpenAIError("OpenAI no devolvió contenido para la extracción.");
  }

  let parseado: unknown;
  try {
    parseado = JSON.parse(contenido);
  } catch {
    throw new OpenAIError("La respuesta de OpenAI no es JSON válido.");
  }

  return normalizarExtraccionIA(parseado);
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

  // Alerta temprana de factura duplicada (solo informativa; la barrera real
  // es el 409 FACTURA_DUPLICADA al registrar el ingreso).
  const advDuplicado = await advertirFacturaDuplicada(prisma, comprobante, proveedor?.id).catch(
    () => [] as string[]
  );
  advertencias.push(...advDuplicado);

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

// =============================================================================
// Orquestador con IA: OpenAI como motor principal, Tesseract como respaldo
// =============================================================================

/**
 * Convierte la salida cruda de la IA (`ExtraccionIA`) en el DTO `EscaneoOcrDTO`
 * del contrato §4.1, reutilizando EXACTAMENTE las mismas piezas que el
 * pipeline de Tesseract:
 *
 *   1. `resolverProveedor` (PostgreSQL: por id, por NIT y por nombre difuso).
 *   2. `mapearItem` (código exacto, código embebido y similitud de nombre).
 *
 * Así el frontend recibe el mismo formato sin importar qué motor extrajo.
 */
export async function interpretarExtraccionIA(
  prisma: PrismaClient,
  extraccion: ExtraccionIA,
  proveedorId?: string | null
): Promise<EscaneoOcrDTO> {
  const advertencias = [...extraccion.advertencias];
  const confianza = extraccion.confianza;

  // --- Comprobante: adaptar `ComprobanteIA` al DTO (nitEmisor -> nit) ---
  const comprobante: ComprobanteOcrDTO = {
    tipocomprobante: extraccion.comprobante.tipocomprobante,
    numero: extraccion.comprobante.numero,
    serie: extraccion.comprobante.serie,
    uuid: extraccion.comprobante.uuid,
    fechaemision: extraccion.comprobante.fechaemision,
    nit: extraccion.comprobante.nitEmisor,
  };

  if (!comprobante.numero) advertencias.push("No se pudo leer el número de comprobante.");
  if (!comprobante.fechaemision) advertencias.push("No se pudo leer la fecha de emisión.");
  if (!comprobante.nit) advertencias.push("No se pudo leer el NIT del emisor.");
  if (!comprobante.uuid) advertencias.push("No se detectó UUID de factura electrónica (FEL).");

  // --- Proveedor: mismo resolvedor que Tesseract. El "texto" para el match
  //     difuso por nombre es el nombre del emisor leído por la IA. ---
  const { proveedor, advertencias: advProveedor } = await resolverProveedor(prisma, {
    proveedorId: proveedorId ?? null,
    nitDetectado: comprobante.nit,
    textoCrudo: extraccion.comprobante.nombreEmisor ?? "",
  });
  advertencias.push(...advProveedor);

  // --- Catálogo de productos ---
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

  // --- Ítems: adaptar cada `ItemIA` a `LineaParseada` y mapear contra BD ---
  const items: ItemOcrDTO[] = extraccion.items.map((it) => {
    const inconsistente =
      it.totalLinea !== null &&
      it.cantidad > 0 &&
      Math.abs(it.cantidad * it.costounit - it.totalLinea) > TOLERANCIA_TOTAL;

    const linea: LineaParseada = {
      descripcion: it.descripcion,
      productocodigo: it.codigo,
      cantidad: it.cantidad,
      costounit: it.costounit,
      unidad: it.unidad,
      total: it.totalLinea,
      inconsistente,
    };

    const item = mapearItem(linea, indice, confianza);

    if (inconsistente) {
      advertencias.push(
        `Línea "${it.descripcion}": cantidad × costo no coincide con el total ` +
          `(${it.cantidad} × ${it.costounit} ≠ ${it.totalLinea}). Verifique el costo.`
      );
    }
    return item;
  });

  if (items.length === 0) {
    advertencias.push("No se detectaron líneas de producto en el documento.");
  }

  const sinMapear = items.filter((i) => i.productoid === null).length;
  if (sinMapear > 0) {
    advertencias.push(
      `${sinMapear} de ${items.length} producto(s) no pudieron asociarse al catálogo.`
    );
  }

  const requiereRevisionManual =
    confianza < UMBRAL_CONFIANZA_GLOBAL ||
    items.length === 0 ||
    items.some((i) => i.requiereRevision);

  // Alerta temprana de factura duplicada (solo informativa).
  const advDuplicado = await advertirFacturaDuplicada(prisma, comprobante, proveedor?.id).catch(
    () => [] as string[]
  );
  advertencias.push(...advDuplicado);

  return {
    confianza,
    motor: MOTOR_IA,
    textoCrudo: "",
    comprobante,
    proveedor,
    items,
    advertencias,
    requiereRevisionManual,
  };
}

/** Resultado de `escanearFactura`: el DTO listo o la señal de "sin texto". */
export type SalidaEscaneoImagen =
  | { tipo: "ok"; escaneo: EscaneoOcrDTO }
  | { tipo: "sin_texto"; textoCrudo: string; confianza: number };

/**
 * Punto de entrada de `POST /api/movimientos/escanear`.
 *
 * Estrategia:
 *  1. **OpenAI Vision** (`gpt-4o-mini`) si `OPENAI_API_KEY` está configurada.
 *  2. Si la clave falta o la llamada falla (red/HTTP/JSON/timeout), **cae
 *     automáticamente** al pipeline local de Tesseract, sin romper el endpoint.
 *
 * En ambos caminos el resultado se cruza contra PostgreSQL con las mismas
 * funciones, por lo que el DTO devuelto es idéntico.
 */
export async function escanearFactura(
  prisma: PrismaClient,
  entrada: {
    imagen: Buffer;
    mime?: string;
    proveedorId?: string | null;
  }
): Promise<SalidaEscaneoImagen> {
  if (iaDisponible()) {
    try {
      const extraccion = await extraerConOpenAI(entrada.imagen, entrada.mime);
      const escaneo = await interpretarExtraccionIA(prisma, extraccion, entrada.proveedorId);
      return { tipo: "ok", escaneo };
    } catch (error) {
      // Fallback silencioso (con log): el endpoint nunca se cae por OpenAI.
      const motivo =
        error instanceof Error ? error.message : "error desconocido en la extracción con IA";
      console.warn(`[escaneo] OpenAI falló, se usa Tesseract como respaldo: ${motivo}`);
    }
  }

    // --- Respaldo local: pipeline de Tesseract existente ---
  let textoCrudo: string;
  let confianza: number;
  try {
    ({ textoCrudo, confianza } = await extraerTexto(entrada.imagen));
  } catch (error) {
    // Imagen corrupta / formato no soportado / timeout de Tesseract:
    // se responde "sin texto" (422), no un 500. Es un fallo del documento,
    // no del servidor.
    if (error instanceof OcrError || error instanceof OcrTimeoutError) {
      console.warn(`[escaneo] Tesseract no pudo procesar la imagen: ${error.message}`);
      return { tipo: "sin_texto", textoCrudo: "", confianza: 0 };
    }
    throw error;
  }

  const resultado = await interpretarEscaneo(prisma, {
    textoCrudo,
    confianza,
    proveedorId: entrada.proveedorId ?? null,
  });

  if (resultado.tipo === "sin_texto") {
    return { tipo: "sin_texto", textoCrudo: resultado.textoCrudo, confianza: resultado.confianza };
  }
  return { tipo: "ok", escaneo: resultado.escaneo };
}
