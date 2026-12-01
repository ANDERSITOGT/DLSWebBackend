-- =============================================================================
-- Protección definitiva contra facturas duplicadas
-- =============================================================================
-- 1. Nuevo campo `proveedorid` en `comprobante_fiscal` (+ relación y backfill).
-- 2. Normalización de los datos históricos (numero / serie / uuid).
-- 3. Índices únicos funcionales:
--      - (proveedorid, numero, COALESCE(serie, ''))
--      - (uuid)
--
-- Todo el script es IDEMPOTENTE: puede correrse sobre una base ya migrada sin
-- lanzar errores (IF NOT EXISTS / UPDATE condicional / CREATE INDEX IF NOT
-- EXISTS). Así se puede aplicar con `prisma migrate deploy` en Railway o
-- ejecutarlo a mano sobre la base de producción sin riesgo de re-ejecución.
--
-- IMPORTANTE: si los datos históricos ya contienen duplicados (mismo proveedor,
-- número y serie), el `CREATE UNIQUE INDEX` FALLA a propósito y este script se
-- detiene sin crear el índice. En ese caso hay que depurar antes los registros
-- repetidos (ver consulta de diagnóstico al final, comentada).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Columna `proveedorid` + FK a `proveedor`
-- -----------------------------------------------------------------------------
ALTER TABLE "comprobante_fiscal" ADD COLUMN IF NOT EXISTS "proveedorid" TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'comprobante_fiscal_proveedorid_fkey'
  ) THEN
    ALTER TABLE "comprobante_fiscal"
      ADD CONSTRAINT "comprobante_fiscal_proveedorid_fkey"
      FOREIGN KEY ("proveedorid") REFERENCES "proveedor"("id")
      ON DELETE NO ACTION ON UPDATE NO ACTION;
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 2. Backfill: `proveedorid` desde el documento dueño del comprobante
-- -----------------------------------------------------------------------------
UPDATE "comprobante_fiscal" cf
SET "proveedorid" = d."proveedorid"
FROM "documento" d
WHERE cf."documentoid" = d."id"
  AND d."proveedorid" IS NOT NULL
  AND cf."proveedorid" IS DISTINCT FROM d."proveedorid";

-- -----------------------------------------------------------------------------
-- 3. Normalización de los datos históricos
--    Mismas reglas que `normalizarComprobante()` (src/modules/movimientos/
--    core/comprobante.ts): UPPER + BTRIM; y en números puramente numéricos se
--    eliminan los ceros a la izquierda ("00363" -> "363").
--    Solo se actualiza lo que realmente cambia (sin reescrituras inútiles).
-- -----------------------------------------------------------------------------
UPDATE "comprobante_fiscal"
SET "numero" = REGEXP_REPLACE(BTRIM(UPPER("numero")), '^0+(?=\d)', '')
WHERE "numero" IS NOT NULL
  AND BTRIM(UPPER("numero")) <> REGEXP_REPLACE(UPPER("numero"), '^0+(?=\d)', '');

UPDATE "comprobante_fiscal"
SET "serie" = NULLIF(BTRIM(UPPER("serie")), '')
WHERE "serie" IS NOT NULL
  AND "serie" IS DISTINCT FROM NULLIF(BTRIM(UPPER("serie")), '');

UPDATE "comprobante_fiscal"
SET "uuid" = NULLIF(BTRIM(UPPER("uuid")), '')
WHERE "uuid" IS NOT NULL
  AND "uuid" IS DISTINCT FROM NULLIF(BTRIM(UPPER("uuid")), '');

-- -----------------------------------------------------------------------------
-- 4. Índices
-- -----------------------------------------------------------------------------

-- Búsquedas por proveedor (alerta temprana de /escanear).
CREATE INDEX IF NOT EXISTS "idx_comprobante_fiscal_proveedor"
  ON "comprobante_fiscal" ("proveedorid");

-- Índice ÚNICO funcional: una factura por proveedor + número + serie.
-- La serie se colapsa con COALESCE para que `NULL` y `''` sean equivalentes.
-- Solo aplica a comprobantes con proveedor y número REAL: los históricos sin
-- proveedor identificado y los números de relleno ('', '0', 'SIN RECIBO', etc.;
-- facturas capturadas sin número) quedan FUERA del índice (WHERE parcial), de modo que
-- varios comprobantes con número de relleno no colisionan ni bloquean la
-- creación del índice en producción.
CREATE UNIQUE INDEX IF NOT EXISTS "comprobante_fiscal_proveedor_numero_serie_uq"
  ON "comprobante_fiscal" ("proveedorid", "numero", COALESCE("serie", ''))
  WHERE "proveedorid" IS NOT NULL
    AND "numero" IS NOT NULL
    AND "numero" NOT IN ('', '0', 'SIN RECIBO', 'SIN FACTURA', 'SIN COMPROBANTE', 'S/N', 'SN', 'N/A', 'NA', 'NINGUNO', '-', '.');

-- Índice ÚNICO parcial del UUID FEL: un DTE no puede registrarse dos veces,
-- aunque se capture con otro proveedor o con otro número.
CREATE UNIQUE INDEX IF NOT EXISTS "comprobante_fiscal_uuid_uq"
  ON "comprobante_fiscal" ("uuid")
  WHERE "uuid" IS NOT NULL;

-- -----------------------------------------------------------------------------
-- Diagnóstico de duplicados históricos (ejecutar a mano si el índice único
-- falla por llave repetida).
-- -----------------------------------------------------------------------------
-- SELECT "proveedorid", "numero", COALESCE("serie", '') AS serie,
--        COUNT(*) AS repeticiones, ARRAY_AGG("documentoid") AS documentos
-- FROM "comprobante_fiscal"
-- WHERE "proveedorid" IS NOT NULL AND "numero" IS NOT NULL
--   AND "numero" NOT IN ('', '0', 'SIN RECIBO', 'SIN FACTURA', 'SIN COMPROBANTE', 'S/N', 'SN', 'N/A', 'NA', 'NINGUNO', '-', '.')
-- GROUP BY 1, 2, 3 HAVING COUNT(*) > 1;
--
-- SELECT "uuid", COUNT(*) AS repeticiones, ARRAY_AGG("documentoid") AS documentos
-- FROM "comprobante_fiscal"
-- WHERE "uuid" IS NOT NULL
-- GROUP BY 1 HAVING COUNT(*) > 1;
