BEGIN;

CREATE TYPE "estado_boleta" AS ENUM ('PENDIENTE', 'DESGLOSADA', 'LIQUIDADA', 'ANULADA');
CREATE TYPE "tipo_cosecha" AS ENUM ('PICO_CORTO', 'CONTINUA');
CREATE TYPE "tipo_pesaje" AS ENUM ('INDIVIDUAL', 'CUADRILLA');

ALTER TABLE "boleta_cosecha"
    ADD COLUMN "numero_envio" TEXT,
    ADD COLUMN "estado" "estado_boleta" NOT NULL DEFAULT 'PENDIENTE',
    ADD COLUMN "codigo_trazabilidad" TEXT,
    ADD COLUMN "libras_rechazo" DECIMAL(12,2),
    ADD COLUMN "libras_vendidas" DECIMAL(12,2),
    ADD COLUMN "motivo_rechazo" TEXT,
    ADD COLUMN "observaciones" TEXT,
    ADD COLUMN "motivo_anulacion" TEXT,
    ADD COLUMN "anulado_at" TIMESTAMP(6),
    ADD COLUMN "creadorid" TEXT,
    ADD COLUMN "updatedat" TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ADD COLUMN "precio_libra" DECIMAL(10,4),
    ADD COLUMN "monto_total" DECIMAL(12,2),
    ADD COLUMN "fecha_liquidacion" TIMESTAMP(6),
    ADD COLUMN "numero_liquidacion" TEXT,
    ADD COLUMN "comprobante_url" TEXT;

ALTER TABLE "cosecha"
    ADD COLUMN "boleta_cosechaid" TEXT,
    ADD COLUMN "precio_libra" DECIMAL(10,4);

DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM "boleta_cosecha"
        GROUP BY "cosechaid"
        HAVING COUNT(*) > 1
    ) THEN
        RAISE EXCEPTION 'No se puede invertir la relación: alguna cosecha tiene más de una boleta legacy.';
    END IF;
END $$;

UPDATE "boleta_cosecha" AS b
SET "creadorid" = c."creadorid",
    "estado" = 'DESGLOSADA'
FROM "cosecha" AS c
WHERE b."cosechaid" = c."id";

UPDATE "cosecha" AS c
SET "boleta_cosechaid" = b."id"
FROM "boleta_cosecha" AS b
WHERE b."cosechaid" = c."id";

UPDATE "boleta_cosecha"
SET "numero_boleta" = NULLIF(UPPER(TRIM("numero_boleta")), '');

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM "cosecha"
        WHERE "boleta_cosechaid" IS NULL OR "ciclo_loteid" IS NULL
    ) THEN
        RAISE EXCEPTION 'No se puede migrar: cada cosecha debe tener boleta y ciclo de lote.';
    END IF;

    IF EXISTS (
        SELECT 1 FROM "boleta_cosecha"
        WHERE "creadorid" IS NULL
    ) THEN
        RAISE EXCEPTION 'No se puede migrar: alguna boleta no tiene creador.';
    END IF;
END $$;

ALTER TABLE "boleta_cosecha"
    ALTER COLUMN "creadorid" SET NOT NULL;

ALTER TABLE "cosecha"
    ALTER COLUMN "boleta_cosechaid" SET NOT NULL,
    ALTER COLUMN "ciclo_loteid" SET NOT NULL;

ALTER TABLE "boleta_cosecha"
    DROP CONSTRAINT "boleta_cosecha_cosechaid_fkey",
    DROP COLUMN "cosechaid";

ALTER TABLE "cosecha"
    DROP CONSTRAINT "cosecha_loteid_fkey",
    DROP COLUMN "loteid";

ALTER TABLE "boleta_cosecha"
    ADD CONSTRAINT "boleta_cosecha_creadorid_fkey"
        FOREIGN KEY ("creadorid") REFERENCES "usuario"("id")
        ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "cosecha"
    ADD CONSTRAINT "cosecha_boleta_cosechaid_fkey"
        FOREIGN KEY ("boleta_cosechaid") REFERENCES "boleta_cosecha"("id")
        ON DELETE RESTRICT ON UPDATE NO ACTION;

CREATE UNIQUE INDEX "boleta_cosecha_codigo_trazabilidad_key"
    ON "boleta_cosecha"("codigo_trazabilidad");
CREATE UNIQUE INDEX IF NOT EXISTS "boleta_cosecha_emp_num_uq"
    ON "boleta_cosecha" ("empacadoraid", "numero_boleta")
    WHERE "numero_boleta" IS NOT NULL AND "estado" <> 'ANULADA';
CREATE INDEX "idx_boleta_cosecha_empacadora_fecha"
    ON "boleta_cosecha"("empacadoraid", "fecha_envio");

DROP INDEX "idx_cosecha_ciclo_lote";
CREATE INDEX "idx_cosecha_boleta" ON "cosecha"("boleta_cosechaid");
CREATE INDEX "idx_cosecha_ciclo_fecha" ON "cosecha"("ciclo_loteid", "fecha");

ALTER TABLE "ciclo_lote"
    ADD COLUMN "dias_atraso" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "lbs_mz_estimado" DECIMAL(12,2),
    ADD COLUMN "fecha_estimada_cosecha" TIMESTAMP(6);

ALTER TABLE "cultivo"
    ADD COLUMN "dias_a_cosecha" INTEGER,
    ADD COLUMN "tipo_cosecha" "tipo_cosecha" NOT NULL DEFAULT 'PICO_CORTO',
    ADD COLUMN "curva_semanal" JSONB;

ALTER TABLE "producto"
    ADD COLUMN "dias_carencia" INTEGER;

UPDATE "cultivo"
SET "dias_a_cosecha" = 65,
    "tipo_cosecha" = 'PICO_CORTO',
    "curva_semanal" = '[0.6, 0.4]'::jsonb
WHERE LOWER("nombre") LIKE '%ejote%'
  AND "dias_a_cosecha" IS NULL;

UPDATE "cultivo"
SET "tipo_cosecha" = 'CONTINUA'
WHERE LOWER("nombre") LIKE '%fresa%';

CREATE TABLE "boleta_detalle_calidad" (
    "id" TEXT NOT NULL DEFAULT gen_random_uuid(),
    "boleta_cosechaid" TEXT NOT NULL,
    "calidad" TEXT NOT NULL,
    "libras" DECIMAL(12,2) NOT NULL,
    "precio_libra" DECIMAL(10,4),
    "observaciones" TEXT,
    "createdat" TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "boleta_detalle_calidad_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "trabajador" (
    "id" TEXT NOT NULL DEFAULT gen_random_uuid(),
    "codigo" TEXT,
    "nombre" TEXT NOT NULL,
    "activo" BOOLEAN NOT NULL DEFAULT true,
    "telefono" TEXT,
    "notas" TEXT,
    "createdat" TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "trabajador_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "pesaje_campo" (
    "id" TEXT NOT NULL DEFAULT gen_random_uuid(),
    "ciclo_loteid" TEXT NOT NULL,
    "boleta_cosechaid" TEXT,
    "trabajadorid" TEXT,
    "cuadrilla" TEXT,
    "tipo_pesaje" "tipo_pesaje" NOT NULL,
    "fecha" TIMESTAMP(6) NOT NULL,
    "pesa_1" DECIMAL(12,2),
    "pesa_2" DECIMAL(12,2),
    "libras" DECIMAL(12,2) NOT NULL,
    "tarifa_libra" DECIMAL(10,4),
    "monto_pagar" DECIMAL(12,2),
    "observaciones" TEXT,
    "creadorid" TEXT NOT NULL,
    "createdat" TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "pesaje_campo_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "labor_ciclo" (
    "id" TEXT NOT NULL DEFAULT gen_random_uuid(),
    "ciclo_loteid" TEXT NOT NULL,
    "tipo_labor" TEXT NOT NULL,
    "fecha" TIMESTAMP(6) NOT NULL,
    "trabajadores" INTEGER,
    "jornales" DECIMAL(10,2),
    "costo_unitario" DECIMAL(12,4),
    "costo_total" DECIMAL(12,2) NOT NULL,
    "observaciones" TEXT,
    "creadorid" TEXT NOT NULL,
    "createdat" TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "labor_ciclo_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "trabajador_codigo_key" ON "trabajador"("codigo");
CREATE INDEX "idx_boleta_detalle_calidad_boleta"
    ON "boleta_detalle_calidad"("boleta_cosechaid");
CREATE INDEX "idx_pesaje_campo_ciclo_fecha"
    ON "pesaje_campo"("ciclo_loteid", "fecha");
CREATE INDEX "idx_pesaje_campo_boleta"
    ON "pesaje_campo"("boleta_cosechaid");
CREATE INDEX "idx_pesaje_campo_trabajador"
    ON "pesaje_campo"("trabajadorid");
CREATE INDEX "idx_labor_ciclo_ciclo_fecha"
    ON "labor_ciclo"("ciclo_loteid", "fecha");

ALTER TABLE "boleta_detalle_calidad"
    ADD CONSTRAINT "boleta_detalle_calidad_boleta_cosechaid_fkey"
        FOREIGN KEY ("boleta_cosechaid") REFERENCES "boleta_cosecha"("id")
        ON DELETE CASCADE ON UPDATE NO ACTION;

ALTER TABLE "pesaje_campo"
    ADD CONSTRAINT "pesaje_campo_ciclo_loteid_fkey"
        FOREIGN KEY ("ciclo_loteid") REFERENCES "ciclo_lote"("id")
        ON DELETE NO ACTION ON UPDATE NO ACTION,
    ADD CONSTRAINT "pesaje_campo_boleta_cosechaid_fkey"
        FOREIGN KEY ("boleta_cosechaid") REFERENCES "boleta_cosecha"("id")
        ON DELETE SET NULL ON UPDATE NO ACTION,
    ADD CONSTRAINT "pesaje_campo_trabajadorid_fkey"
        FOREIGN KEY ("trabajadorid") REFERENCES "trabajador"("id")
        ON DELETE NO ACTION ON UPDATE NO ACTION,
    ADD CONSTRAINT "pesaje_campo_creadorid_fkey"
        FOREIGN KEY ("creadorid") REFERENCES "usuario"("id")
        ON DELETE NO ACTION ON UPDATE NO ACTION;

ALTER TABLE "labor_ciclo"
    ADD CONSTRAINT "labor_ciclo_ciclo_loteid_fkey"
        FOREIGN KEY ("ciclo_loteid") REFERENCES "ciclo_lote"("id")
        ON DELETE NO ACTION ON UPDATE NO ACTION,
    ADD CONSTRAINT "labor_ciclo_creadorid_fkey"
        FOREIGN KEY ("creadorid") REFERENCES "usuario"("id")
        ON DELETE NO ACTION ON UPDATE NO ACTION;

COMMIT;
