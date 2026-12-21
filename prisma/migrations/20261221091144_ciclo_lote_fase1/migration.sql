BEGIN;

CREATE TABLE "ciclo_lote" (
    "id" TEXT NOT NULL DEFAULT gen_random_uuid(),
    "loteid" TEXT NOT NULL,
    "cultivoid" TEXT NOT NULL,
    "codigo" TEXT NOT NULL,
    "areamanzanas" DECIMAL(10,4),
    "areametroslineales" DECIMAL(12,2),
    "areahectareas" DECIMAL(10,4),
    "fechasiembra" TIMESTAMP(6),
    "fechacierre" TIMESTAMP(6),
    "estado" "estado_lote" NOT NULL DEFAULT 'ABIERTO',
    "observaciones" TEXT,
    "createdat" TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ciclo_lote_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ciclo_lote_loteid_codigo_key" ON "ciclo_lote"("loteid", "codigo");
CREATE INDEX "idx_ciclo_lote_lote_estado" ON "ciclo_lote"("loteid", "estado");
CREATE UNIQUE INDEX IF NOT EXISTS "ciclo_lote_un_abierto_por_lote_uq" ON "ciclo_lote" ("loteid") WHERE "estado" = 'ABIERTO';

ALTER TABLE "ciclo_lote" ADD CONSTRAINT "ciclo_lote_loteid_fkey"
    FOREIGN KEY ("loteid") REFERENCES "lote"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "ciclo_lote" ADD CONSTRAINT "ciclo_lote_cultivoid_fkey"
    FOREIGN KEY ("cultivoid") REFERENCES "cultivo"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

INSERT INTO "ciclo_lote" (
    "loteid",
    "cultivoid",
    "codigo",
    "areamanzanas",
    "areametroslineales",
    "areahectareas",
    "fechasiembra",
    "fechacierre",
    "estado"
)
SELECT
    "id",
    "cultivoid",
    COALESCE(TO_CHAR("fechasiembra", 'YYYY-MM'), 'HIST') || '-' || "id",
    "areamanzanas",
    "areametroslineales",
    "areahectareas",
    "fechasiembra",
    "fechacierre",
    COALESCE("estado", 'ABIERTO'::"estado_lote")
FROM "lote";

ALTER TABLE "documento_item" ADD COLUMN "ciclo_loteid" TEXT;
ALTER TABLE "solicitud_item" ADD COLUMN "ciclo_loteid" TEXT;
ALTER TABLE "cosecha" ADD COLUMN "ciclo_loteid" TEXT;

CREATE INDEX "idx_documento_item_ciclo_lote" ON "documento_item"("ciclo_loteid");
CREATE INDEX "idx_solicitud_item_ciclo_lote" ON "solicitud_item"("ciclo_loteid");
CREATE INDEX "idx_cosecha_ciclo_lote" ON "cosecha"("ciclo_loteid");

ALTER TABLE "documento_item" ADD CONSTRAINT "documento_item_ciclo_loteid_fkey"
    FOREIGN KEY ("ciclo_loteid") REFERENCES "ciclo_lote"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "solicitud_item" ADD CONSTRAINT "solicitud_item_ciclo_loteid_fkey"
    FOREIGN KEY ("ciclo_loteid") REFERENCES "ciclo_lote"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE "cosecha" ADD CONSTRAINT "cosecha_ciclo_loteid_fkey"
    FOREIGN KEY ("ciclo_loteid") REFERENCES "ciclo_lote"("id") ON DELETE NO ACTION ON UPDATE NO ACTION;

UPDATE "documento_item" AS di
SET "ciclo_loteid" = cl."id"
FROM "ciclo_lote" AS cl
WHERE di."loteid" = cl."loteid";

UPDATE "solicitud_item" AS si
SET "ciclo_loteid" = cl."id"
FROM "ciclo_lote" AS cl
WHERE si."loteid" = cl."loteid";

UPDATE "cosecha" AS c
SET "ciclo_loteid" = cl."id"
FROM "ciclo_lote" AS cl
WHERE c."loteid" = cl."loteid";

COMMIT;
