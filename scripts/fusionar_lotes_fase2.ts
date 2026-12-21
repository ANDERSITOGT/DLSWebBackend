import { Prisma, PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

const pairs = [
  {
    principalPrefix: "60c95867",
    principalCodigo: "NC ANX 3",
    absorberPrefix: "0d8e7a02",
    absorberCodigo: "NC ANX 3 (1-26)",
  },
  {
    principalPrefix: "a892dd26",
    principalCodigo: "NC ANX 4",
    absorberPrefix: "71606524",
    absorberCodigo: "NC ANX 4 (1-26)",
  },
  {
    principalPrefix: "61ea1ddc",
    principalCodigo: "NC ANX 7",
    absorberPrefix: "7b5ebfee",
    absorberCodigo: "NC ANX 7 (1-26)",
  },
  {
    principalPrefix: "2f18e3c2",
    principalCodigo: "NC INV 1 (FRESAS)",
    absorberPrefix: "5b5c0a66",
    absorberCodigo: "NC INV 1 (EJOTES 1-26)",
  },
  {
    principalPrefix: "ea3968f5",
    principalCodigo: "NC LOTE 1",
    absorberPrefix: "1ba03d1a",
    absorberCodigo: "NC LOTE 1 (2-26)",
  },
  {
    principalPrefix: "8017438d",
    principalCodigo: "NC LOTE 2B",
    absorberPrefix: "0fb14921",
    absorberCodigo: "NC LOTE 2B(1-26)",
  },
  {
    principalPrefix: "8267f103",
    principalCodigo: "NC LOTE 5-1",
    absorberPrefix: "9c0e15ea",
    absorberCodigo: "NC LOTE 5-1 (1-26)",
  },
  {
    principalPrefix: "2e5e67a9",
    principalCodigo: "NC LOTE 5 LADERA",
    absorberPrefix: "0052f6ee",
    absorberCodigo: "NC LOTE 5 LADERA (26-2)",
  },
  {
    principalPrefix: "55c5ed0a",
    principalCodigo: "NC LOTE 6",
    absorberPrefix: "594d2d7f",
    absorberCodigo: "NC LOTE 6 (1-26)",
  },
  {
    principalPrefix: "b0a4ee38",
    principalCodigo: "SB FASE 3-3",
    absorberPrefix: "8fe3d496",
    absorberCodigo: "SB FASE 3-3 (2-26)",
  },
  {
    principalPrefix: "b73564ab",
    principalCodigo: "TJ ANEXO L",
    absorberPrefix: "ba92f40c",
    absorberCodigo: "TJ ANX L (2-26)",
  },
] as const;

type DbClient = PrismaClient | Prisma.TransactionClient;

type Counts = {
  lote: number;
  ciclo_lote: number;
  documento_item: number;
  solicitud_item: number;
  cosecha: number;
};

type MergePlan = {
  principal: {
    id: string;
    codigo: string;
    estado: string | null;
  };
  absorber: {
    id: string;
    codigo: string;
    estado: string | null;
    cultivoid: string;
    fechasiembra: Date | null;
  };
  ciclos: number;
  ciclosAbiertos: number;
  documentoItems: number;
  solicitudItems: number;
  cosechas: number;
  encargados: number;
};

async function getCounts(db: DbClient): Promise<Counts> {
  const [lote, ciclo_lote, documento_item, solicitud_item, cosecha] =
    await Promise.all([
      db.lote.count(),
      db.ciclo_lote.count(),
      db.documento_item.count(),
      db.solicitud_item.count(),
      db.cosecha.count(),
    ]);

  return { lote, ciclo_lote, documento_item, solicitud_item, cosecha };
}

function assertStartingCounts(counts: Counts): void {
  if (counts.lote !== 54 || counts.ciclo_lote !== 54) {
    throw new Error(
      `Conteos iniciales inesperados: se requieren 54 lotes y 54 ciclos; ` +
        `se encontraron ${counts.lote} lotes y ${counts.ciclo_lote} ciclos.`,
    );
  }
}

async function resolveAndValidatePairs(db: DbClient): Promise<MergePlan[]> {
  const usedPrefixes = new Set<string>();
  const plans: MergePlan[] = [];

  for (const pair of pairs) {
    if (
      usedPrefixes.has(pair.principalPrefix) ||
      usedPrefixes.has(pair.absorberPrefix)
    ) {
      throw new Error(
        `Un prefijo de lote aparece en más de un par: ${JSON.stringify(pair)}`,
      );
    }
    usedPrefixes.add(pair.principalPrefix);
    usedPrefixes.add(pair.absorberPrefix);

    const [principals, absorbers] = await Promise.all([
      db.lote.findMany({
        where: { id: { startsWith: pair.principalPrefix } },
        select: { id: true, codigo: true, estado: true },
      }),
      db.lote.findMany({
        where: { id: { startsWith: pair.absorberPrefix } },
        select: {
          id: true,
          codigo: true,
          estado: true,
          cultivoid: true,
          fechasiembra: true,
        },
      }),
    ]);

    if (principals.length !== 1) {
      throw new Error(
        `El prefijo principal ${pair.principalPrefix} debe coincidir con 1 lote; ` +
          `coincidencias: ${principals.length}.`,
      );
    }
    if (absorbers.length !== 1) {
      throw new Error(
        `El prefijo absorbido ${pair.absorberPrefix} debe coincidir con 1 lote; ` +
          `coincidencias: ${absorbers.length}.`,
      );
    }

    const principal = principals[0];
    const absorber = absorbers[0];
    if (principal.id === absorber.id) {
      throw new Error(`Los dos prefijos del par resuelven al mismo lote: ${principal.id}.`);
    }
    if (principal.codigo !== pair.principalCodigo) {
      throw new Error(
        `El lote ${principal.id} tiene código "${principal.codigo}", ` +
          `pero se esperaba "${pair.principalCodigo}".`,
      );
    }
    if (absorber.codigo !== pair.absorberCodigo) {
      throw new Error(
        `El lote ${absorber.id} tiene código "${absorber.codigo}", ` +
          `pero se esperaba "${pair.absorberCodigo}".`,
      );
    }

    const [
      ciclos,
      ciclosAbiertos,
      documentoItems,
      solicitudItems,
      cosechas,
      encargados,
      principalCiclos,
      absorberCiclos,
    ] = await Promise.all([
      db.ciclo_lote.count({ where: { loteid: absorber.id } }),
      db.ciclo_lote.count({ where: { loteid: absorber.id, estado: "ABIERTO" } }),
      db.documento_item.count({ where: { loteid: absorber.id } }),
      db.solicitud_item.count({ where: { loteid: absorber.id } }),
      db.cosecha.count({ where: { loteid: absorber.id } }),
      db.lote_encargado.count({ where: { loteid: absorber.id } }),
      db.ciclo_lote.findMany({
        where: { loteid: principal.id },
        select: { codigo: true, estado: true },
      }),
      db.ciclo_lote.findMany({
        where: { loteid: absorber.id },
        select: { codigo: true, estado: true },
      }),
    ]);

    if (principalCiclos.length === 0 || ciclos === 0) {
      throw new Error(
        `Ambos lotes deben tener al menos un ciclo: ${principal.id} y ${absorber.id}.`,
      );
    }

    const principalCodigos = new Set(
      principalCiclos.map((ciclo) => ciclo.codigo),
    );
    const codigosDuplicados = absorberCiclos
      .map((ciclo) => ciclo.codigo)
      .filter((codigo) => principalCodigos.has(codigo));
    if (codigosDuplicados.length > 0) {
      throw new Error(
        `Conflicto de códigos de ciclo al fusionar ${absorber.id} en ${principal.id}: ` +
          codigosDuplicados.join(", "),
      );
    }

    const ciclosAbiertosPrincipal = principalCiclos.filter(
      (ciclo) => ciclo.estado === "ABIERTO",
    ).length;
    if (ciclosAbiertosPrincipal + ciclosAbiertos > 1) {
      throw new Error(
        `La fusión ${principal.id} ← ${absorber.id} dejaría más de un ciclo ABIERTO ` +
          `en el lote principal; principal=${ciclosAbiertosPrincipal}, ` +
          `absorbido=${ciclosAbiertos}.`,
      );
    }

    plans.push({
      principal,
      absorber,
      ciclos,
      ciclosAbiertos,
      documentoItems,
      solicitudItems,
      cosechas,
      encargados,
    });
  }

  return plans;
}

function printCounts(title: string, counts: Counts): void {
  console.log(`\n${title}`);
  console.table(counts);
}

function printPlans(plans: MergePlan[]): void {
  console.log("\nPares validados:");
  console.table(
    plans.map((plan) => ({
      principal: `${plan.principal.codigo} (${plan.principal.id.slice(0, 8)})`,
      absorber: `${plan.absorber.codigo} (${plan.absorber.id.slice(0, 8)})`,
      ciclos: plan.ciclos,
      ciclos_abiertos: plan.ciclosAbiertos,
      documento_item: plan.documentoItems,
      solicitud_item: plan.solicitudItems,
      cosecha: plan.cosechas,
      lote_encargado: plan.encargados,
    })),
  );
}

function assertFinalCounts(before: Counts, after: Counts): void {
  const expected: Counts = { ...before, lote: 43 };
  if (after.lote !== expected.lote) {
    throw new Error(`Se esperaban 43 lotes al terminar; quedaron ${after.lote}.`);
  }
  for (const key of [
    "ciclo_lote",
    "documento_item",
    "solicitud_item",
    "cosecha",
  ] as const) {
    if (after[key] !== expected[key]) {
      throw new Error(
        `El conteo de ${key} cambió inesperadamente: ` +
          `antes=${expected[key]}, después=${after[key]}.`,
      );
    }
  }
}

async function assertNoAbsorberReferences(
  db: DbClient,
  loteid: string,
): Promise<void> {
  const [ciclos, documentoItems, solicitudItems, cosechas, encargados] =
    await Promise.all([
      db.ciclo_lote.count({ where: { loteid } }),
      db.documento_item.count({ where: { loteid } }),
      db.solicitud_item.count({ where: { loteid } }),
      db.cosecha.count({ where: { loteid } }),
      db.lote_encargado.count({ where: { loteid } }),
    ]);

  if (ciclos + documentoItems + solicitudItems + cosechas + encargados !== 0) {
    throw new Error(
      `El lote absorbido ${loteid} todavía tiene referencias: ` +
        JSON.stringify({
          ciclos,
          documentoItems,
          solicitudItems,
          cosechas,
          encargados,
        }),
    );
  }
}

async function applyMerges(): Promise<void> {
  const result = await prisma.$transaction(
    async (tx) => {
      const before = await getCounts(tx);
      assertStartingCounts(before);
      const plans = await resolveAndValidatePairs(tx);

      for (const plan of plans) {
        await tx.ciclo_lote.updateMany({
          where: { loteid: plan.absorber.id },
          data: { loteid: plan.principal.id },
        });
        await tx.documento_item.updateMany({
          where: { loteid: plan.absorber.id },
          data: { loteid: plan.principal.id },
        });
        await tx.solicitud_item.updateMany({
          where: { loteid: plan.absorber.id },
          data: { loteid: plan.principal.id },
        });
        await tx.cosecha.updateMany({
          where: { loteid: plan.absorber.id },
          data: { loteid: plan.principal.id },
        });

        const encargados = await tx.lote_encargado.findMany({
          where: { loteid: plan.absorber.id },
          select: { usuarioid: true },
        });
        if (encargados.length > 0) {
          await tx.lote_encargado.createMany({
            data: encargados.map(({ usuarioid }) => ({
              loteid: plan.principal.id,
              usuarioid,
            })),
            skipDuplicates: true,
          });
        }
        await tx.lote_encargado.deleteMany({
          where: { loteid: plan.absorber.id },
        });

        if (
          plan.absorber.estado === "ABIERTO" &&
          plan.principal.estado === "CERRADO"
        ) {
          await tx.lote.update({
            where: { id: plan.principal.id },
            data: {
              estado: "ABIERTO",
              cultivoid: plan.absorber.cultivoid,
              fechasiembra: plan.absorber.fechasiembra,
              fechacierre: null,
            },
          });
        }

        await assertNoAbsorberReferences(tx, plan.absorber.id);
        await tx.lote.delete({ where: { id: plan.absorber.id } });
      }

      const after = await getCounts(tx);
      assertFinalCounts(before, after);
      return { before, after, plans };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );

  printPlans(result.plans);
  printCounts("Conteos antes", result.before);
  printCounts("Conteos después", result.after);
  console.log("\nFusión aplicada correctamente dentro de una transacción.");
}

async function dryRun(): Promise<void> {
  const before = await getCounts(prisma);
  printCounts("Conteos antes", before);
  assertStartingCounts(before);

  const plans = await resolveAndValidatePairs(prisma);
  printPlans(plans);

  const projectedAfter: Counts = {
    ...before,
    lote: before.lote - pairs.length,
  };
  assertFinalCounts(before, projectedAfter);
  printCounts("Conteos después (proyectados; dry-run)", projectedAfter);
  console.log(
    "\nDry-run: no se modificó la base de datos. Usa --apply para aplicar.",
  );
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (
    args.some((arg) => arg !== "--apply") ||
    args.filter((arg) => arg === "--apply").length > 1
  ) {
    throw new Error("Uso: npx tsx scripts/fusionar_lotes_fase2.ts [--apply]");
  }

  if (args.includes("--apply")) {
    await applyMerges();
  } else {
    await dryRun();
  }
}

main()
  .catch((error: unknown) => {
    console.error("Error en fusión de lotes:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
