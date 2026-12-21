import prisma from "../../core/prisma";

/**
 * Obtiene el listado de lotes.
 * - Si es ADMIN: Devuelve todos los lotes (para poder asignarlos).
 * - Si es SOLICITANTE: Devuelve solo los que tiene asignados (para hacer pedidos).
 */
async function getLotes(usuarioId?: string, usuarioRol?: string) {
  const where: any = {};

  // 🛡️ Lógica de Seguridad:
  // Si el usuario es SOLICITANTE, filtramos.
  // Si es ADMIN, esta condición se salta y devuelve TODOS los lotes.
  if (usuarioRol === "SOLICITANTE" && usuarioId) {
    where.encargados = {
      some: {
        usuarioid: usuarioId
      }
    };
  }

  const lotes = await prisma.lote.findMany({
    where: {
      ...where,
      activo: true,
      ciclo_lote: { some: { estado: "ABIERTO" } },
    },
    include: {
      finca: {
        select: { nombre: true } // 👈 Necesario para mostrar "Finca La Esmeralda" en el frontend
      },
      cultivo: {
        select: { nombre: true }
      },
      ciclo_lote: {
        where: { estado: "ABIERTO" },
        select: { id: true, codigo: true, estado: true },
      },
    },
    orderBy: {
      codigo: 'asc'
    }
  });

  return lotes.map(({ ciclo_lote, ...lote }) => ({
    ...lote,
    cicloLoteId: ciclo_lote[0]?.id ?? null,
    cicloCodigo: ciclo_lote[0]?.codigo ?? null,
    cicloEstado: ciclo_lote[0]?.estado ?? null,
  }));
}

export default {
  getLotes
};