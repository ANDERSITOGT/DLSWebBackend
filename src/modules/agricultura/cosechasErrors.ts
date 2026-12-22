import { Prisma } from "@prisma/client";
import { Response } from "express";

export class CosechasError extends Error {
  constructor(
    message: string,
    public statusCode: number,
    public codigo: string,
  ) {
    super(message);
    this.name = "CosechasError";
  }
}

function esIndiceDuplicadoBoleta(error: Prisma.PrismaClientKnownRequestError): boolean {
  const target = error.meta?.target;
  const texto = Array.isArray(target) ? target.join("_") : String(target ?? "");
  return (
    texto.includes("boleta_cosecha_emp_num_uq") ||
    (texto.includes("empacadoraid") && texto.includes("numero_boleta"))
  );
}

export function responderErrorCosechas(
  res: Response,
  error: unknown,
  contexto: string,
) {
  if (error instanceof CosechasError) {
    return res.status(error.statusCode).json({
      message: error.message,
      codigo: error.codigo,
    });
  }

  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === "P2002") {
      if (esIndiceDuplicadoBoleta(error)) {
        return res.status(409).json({
          message: "Ya existe una boleta activa con ese número para la empacadora.",
          codigo: "BOLETA_DUPLICADA",
        });
      }
      return res.status(409).json({
        message: "El valor indicado ya está registrado.",
        codigo: "DATO_DUPLICADO",
      });
    }

    if (error.code === "P2003") {
      return res.status(400).json({
        message: "Una de las referencias indicadas no existe.",
        codigo: "REFERENCIA_INVALIDA",
      });
    }

    if (error.code === "P2034") {
      return res.status(409).json({
        message: "La información cambió durante la operación; vuelve a intentarlo.",
        codigo: "CONFLICTO_CONCURRENTE",
      });
    }
  }

  console.error(`Error en ${contexto}:`, error);
  return res.status(500).json({
    message: "Error al procesar la operación de cosechas.",
    codigo: "ERROR_INTERNO",
  });
}
