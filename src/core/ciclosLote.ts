import type { Prisma } from "@prisma/client";
import { sumarDiasCalendarioGT } from "./semanasCosecha";

export class CicloLoteError extends Error {
  constructor(
    message: string,
    public statusCode: number,
    public codigo: string,
  ) {
    super(message);
    this.name = "CicloLoteError";
  }
}

export type CicloLoteResuelto = {
  id: string;
  loteid: string;
  codigo: string;
  estado: "ABIERTO" | "CERRADO";
  lote: {
    id: string;
    codigo: string;
    activo: boolean;
  };
};

export function calcularFechaEstimadaCosecha(
  fechasiembra: Date | null,
  diasACosecha: number | null,
  diasAtraso = 0,
): Date | null {
  if (!fechasiembra || diasACosecha === null) return null;
  return sumarDiasCalendarioGT(fechasiembra, diasACosecha + diasAtraso);
}

export async function resolverCicloLote(
  tx: Prisma.TransactionClient,
  {
    loteId,
    cicloLoteId,
    exigirAbierto,
  }: {
    loteId: string | null | undefined;
    cicloLoteId?: string | null;
    exigirAbierto: boolean;
  },
): Promise<CicloLoteResuelto | null> {
  if (!loteId) {
    if (cicloLoteId) {
      throw new CicloLoteError(
        "No se puede asociar un ciclo si el ítem no tiene lote.",
        409,
        "CICLO_NO_PERTENECE_A_LOTE",
      );
    }
    return null;
  }

  const lote = await tx.lote.findUnique({
    where: { id: loteId },
    select: { id: true, codigo: true, activo: true },
  });
  if (!lote) {
    throw new CicloLoteError(`Lote ${loteId} no encontrado.`, 404, "LOTE_NO_ENCONTRADO");
  }
  let ciclo;
  if (cicloLoteId) {
    ciclo = await tx.ciclo_lote.findUnique({
      where: { id: cicloLoteId },
      select: { id: true, loteid: true, codigo: true, estado: true },
    });
    if (!ciclo || ciclo.loteid !== loteId) {
      throw new CicloLoteError(
        "El ciclo indicado no pertenece al lote.",
        409,
        "CICLO_NO_PERTENECE_A_LOTE",
      );
    }
    if (exigirAbierto && ciclo.estado !== "ABIERTO") {
      throw new CicloLoteError(
        `El lote ${lote.codigo} no tiene un ciclo ABIERTO disponible.`,
        409,
        "LOTE_SIN_CICLO_ABIERTO",
      );
    }
  } else if (exigirAbierto) {
    ciclo = await tx.ciclo_lote.findFirst({
      where: { loteid: loteId, estado: "ABIERTO" },
      select: { id: true, loteid: true, codigo: true, estado: true },
    });
    if (!ciclo) {
      throw new CicloLoteError(
        `El lote ${lote.codigo} no tiene un ciclo ABIERTO.`,
        409,
        "LOTE_SIN_CICLO_ABIERTO",
      );
    }
  } else {
    return null;
  }

  if (exigirAbierto && !lote.activo) {
    throw new CicloLoteError(
      `El lote ${lote.codigo} está desactivado.`,
      409,
      "LOTE_INACTIVO",
    );
  }

  return { ...ciclo, lote };
}
