import { Prisma, empacadora as Empacadora } from "@prisma/client";
import prisma from "../../core/prisma";
import { CosechasError } from "./cosechasErrors";

export const EMPACADORA_NOMBRE_MAX = 120;

export type EmpacadoraBasica = {
  id: string;
  nombre: string;
};

export type EmpacadoraDetalle = {
  id: string;
  nombre: string;
  activo: boolean;
  createdat: Date;
  totalBoletas?: number;
};

export type CrearEmpacadoraInput = {
  nombre: string;
};

export type EditarEmpacadoraInput = {
  nombre?: string;
  activo?: boolean;
};

function normalizarNombre(value: unknown): string {
  if (typeof value !== "string") {
    throw new CosechasError("El nombre es obligatorio.", 400, "NOMBRE_REQUERIDO");
  }
  const nombre = value.trim();
  if (!nombre) {
    throw new CosechasError("El nombre es obligatorio.", 400, "NOMBRE_REQUERIDO");
  }
  if (nombre.length > EMPACADORA_NOMBRE_MAX) {
    throw new CosechasError(
      `El nombre no puede superar los ${EMPACADORA_NOMBRE_MAX} caracteres.`,
      400,
      "NOMBRE_REQUERIDO",
    );
  }
  return nombre;
}

function aDetalle(empacadora: Empacadora): EmpacadoraDetalle {
  return {
    id: empacadora.id,
    nombre: empacadora.nombre,
    activo: empacadora.activo,
    createdat: empacadora.createdat,
  };
}

/**
 * Comprueba en código (no en BD) si existe otra empacadora con el mismo nombre
 * comparando case-insensitive. Se ejecuta dentro de la transacción para evitar
 * carreras, ya que la tabla no tiene un constraint único sobre `lower(nombre)`.
 */
async function existeNombreDuplicado(
  tx: Prisma.TransactionClient,
  nombre: string,
  excluirId?: string,
): Promise<boolean> {
  const existente = await tx.empacadora.findFirst({
    where: {
      nombre: { equals: nombre, mode: "insensitive" },
      ...(excluirId ? { id: { not: excluirId } } : {}),
    },
    select: { id: true },
  });
  return existente !== null;
}

export const empacadorasService = {
  async listar(incluirInactivas: boolean): Promise<EmpacadoraBasica[] | EmpacadoraDetalle[]> {
    if (!incluirInactivas) {
      return prisma.empacadora.findMany({
        where: { activo: true },
        orderBy: { nombre: "asc" },
        select: { id: true, nombre: true },
      });
    }

    const empacadoras = await prisma.empacadora.findMany({
      orderBy: { nombre: "asc" },
      select: {
        id: true,
        nombre: true,
        activo: true,
        createdat: true,
        _count: { select: { boleta_cosecha: true } },
      },
    });
    return empacadoras.map((empacadora) => ({
      id: empacadora.id,
      nombre: empacadora.nombre,
      activo: empacadora.activo,
      createdat: empacadora.createdat,
      totalBoletas: empacadora._count.boleta_cosecha,
    }));
  },

  async crear(input: CrearEmpacadoraInput): Promise<EmpacadoraDetalle> {
    const nombre = normalizarNombre(input.nombre);
    return prisma.$transaction(
      async (tx) => {
        if (await existeNombreDuplicado(tx, nombre)) {
          throw new CosechasError(
            "Ya existe una empacadora con ese nombre.",
            409,
            "EMPACADORA_DUPLICADA",
          );
        }
        const creada = await tx.empacadora.create({
          data: { nombre, activo: true },
        });
        return aDetalle(creada);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  },

  async actualizar(id: string, input: EditarEmpacadoraInput): Promise<EmpacadoraDetalle> {
    const nombre =
      input.nombre === undefined ? undefined : normalizarNombre(input.nombre);
    return prisma.$transaction(
      async (tx) => {
        const existente = await tx.empacadora.findUnique({
          where: { id },
          select: { id: true },
        });
        if (!existente) {
          throw new CosechasError("Empacadora no encontrada.", 404, "EMPACADORA_NO_ENCONTRADA");
        }

        if (nombre !== undefined && (await existeNombreDuplicado(tx, nombre, id))) {
          throw new CosechasError(
            "Ya existe una empacadora con ese nombre.",
            409,
            "EMPACADORA_DUPLICADA",
          );
        }

        const data: Prisma.empacadoraUpdateInput = {};
        if (nombre !== undefined) data.nombre = nombre;
        if (input.activo !== undefined) data.activo = input.activo;

        const actualizada = await tx.empacadora.update({
          where: { id },
          data,
        });
        return aDetalle(actualizada);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  },
};
