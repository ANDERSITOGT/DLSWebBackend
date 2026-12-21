import { NextFunction, Router, Response } from "express";
import { Prisma } from "@prisma/client";
import prisma from "../../core/prisma";
import { authenticateToken, AuthRequest } from "../../core/middlewares/auth";
import { requireRole } from "../../core/middlewares/roles";
import { CicloLoteError } from "../../core/ciclosLote";
import { parsearFechaNegocio, parsearFechaNegocioOpcional } from "../../core/tiempo";

const router = Router();

// 🛡️ HELPER: Validar permisos
const puedeGestionar = (user: any) => {
  const rolesPermitidos = ["ADMIN", "BODEGUERO", "VISOR", "COSECHA"];
  return rolesPermitidos.includes(user?.rol);
};

const requireAdminForActivo = (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
) => {
  if (req.body?.activo !== undefined) {
    return requireRole("ADMIN")(req, res, next);
  }
  next();
};

// ==========================================
// 1. OBTENER FINCAS (Dashboard)
// ==========================================
router.get("/", authenticateToken, async (req: AuthRequest, res: Response) => {
  try {
    const fincas = await prisma.finca.findMany({
      orderBy: { nombre: 'asc' },
      include: {
        lote: {
          select: {
            estado: true,
            activo: true,
            areamanzanas: true,
            areametroslineales: true,
          }
        }
      }
    });

    const data = fincas.map(f => {
      const activos = f.lote.filter(l => l.estado === 'ABIERTO');
      const inactivos = f.lote.filter(l => l.estado === 'CERRADO');

      const areaActiva = activos.reduce((acc, l) => acc + Number(l.areamanzanas || 0), 0);
      const metrosActivos = activos.reduce((acc, l) => acc + Number(l.areametroslineales || 0), 0);

      return {
        id: f.id,
        nombre: f.nombre,
        ubicacion: f.ubicacion,
        stats: {
          totalLotes: f.lote.length,
          lotesActivosFisicamente: f.lote.filter((l) => l.activo).length,
          activos: activos.length,
          inactivos: inactivos.length,
          areaActiva: areaActiva.toFixed(2),
          metrosActivos: metrosActivos.toFixed(0)
        }
      };
    });

    res.json(data);
  } catch (error) {
    res.status(500).json({ message: "Error al cargar fincas" });
  }
});

// ==========================================
// 2. CREAR FINCA
// ==========================================
router.post("/", authenticateToken, async (req: AuthRequest, res: Response) => {
  try {
    if (!puedeGestionar(req.user)) return res.status(403).json({ message: "No tienes permiso." });

    const { nombre, ubicacion } = req.body;
    if (!nombre) return res.status(400).json({ message: "El nombre es obligatorio" });

    const nueva = await prisma.finca.create({
      data: { nombre, ubicacion: ubicacion || null }
    });
    res.json(nueva);
  } catch (error) {
    res.status(400).json({ message: "Error: Ya existe una finca con ese nombre." });
  }
});

// ==========================================
// 3. OBTENER LOTES (Excel)
// ==========================================
router.get("/:id/lotes", authenticateToken, async (req: AuthRequest, res: Response) => {
  try {
    const { id } = req.params;
    const lotes = await prisma.lote.findMany({
      where: { fincaid: id },
      include: {
        // 👇 IMPORTANTE: Incluimos variedad aquí
        cultivo: { select: { id: true, nombre: true, variedad: true } },
        ciclo_lote: {
          where: { estado: "ABIERTO" },
          select: { id: true, codigo: true, estado: true },
        },
      },
      orderBy: [
        { estado: 'asc' },
        { codigo: 'asc' }
      ]
    });
    res.json(
      lotes.map(({ ciclo_lote, ...lote }) => ({
        ...lote,
        cicloLoteId: ciclo_lote[0]?.id ?? null,
        cicloCodigo: ciclo_lote[0]?.codigo ?? null,
        cicloEstado: ciclo_lote[0]?.estado ?? null,
      })),
    );
  } catch (error) {
    res.status(500).json({ message: "Error cargando lotes" });
  }
});

// ==========================================
// 4. CREAR LOTE (Con Regla ML)
// ==========================================
router.post("/:id/lotes", authenticateToken, async (req: AuthRequest, res: Response) => {
  try {
    if (!puedeGestionar(req.user)) return res.status(403).json({ message: "No tienes permiso." });

    const fincaid = req.params.id;
    const { codigo, cultivoid, areamanzanas, areametroslineales, areahectareas, estado } = req.body;

    if (!codigo || !cultivoid) {
        return res.status(400).json({ message: "Código y Cultivo son obligatorios" });
    }

    const nuevo = await prisma.lote.create({
      data: {
        fincaid,
        codigo,
        cultivoid,
        areametroslineales: areametroslineales ? Number(areametroslineales) : 0,
        areamanzanas: areamanzanas ? Number(areamanzanas) : 0,
        areahectareas: areahectareas ? Number(areahectareas) : 0,
                estado: estado || 'ABIERTO',
        // Fecha de siembra: día de calendario, fijado a mediodía GT.
        fechasiembra: parsearFechaNegocio(undefined, false)
      }
    });
    res.json(nuevo);
  } catch (error: any) {
    // Manejo de error de duplicado (Unique constraint)
    if (error.code === 'P2002') {
        return res.status(400).json({ message: "Ya existe un lote con ese código en esta finca." });
    }
    res.status(500).json({ message: "Error creando lote." });
  }
});

// ==========================================
// 5. EDICIÓN EN LÍNEA (PATCH)
// ==========================================
router.patch(
  "/lotes/:loteId",
  authenticateToken,
  requireAdminForActivo,
  async (req: AuthRequest, res: Response) => {
    try {
      if (!puedeGestionar(req.user)) {
        return res.status(403).json({ message: "No tienes permiso." });
      }

      const { loteId } = req.params;
      const data = req.body ?? {};
      const updateData: any = {};

      if (data.activo !== undefined) {
        if (typeof data.activo !== "boolean") {
          return res.status(400).json({
            message: "El campo activo debe ser booleano.",
            codigo: "ACTIVO_INVALIDO",
          });
        }
        updateData.activo = data.activo;
      }

      if (data.areametroslineales !== undefined) {
        const ml = Number(data.areametroslineales);
        updateData.areametroslineales = ml;
        updateData.areamanzanas = ml / 7000;
        updateData.areahectareas = ml / 10000;
      }

      if (data.estado !== undefined) updateData.estado = data.estado;
      if (data.descripcion !== undefined) updateData.descripcion = data.descripcion;

      if (data.fechasiembra !== undefined) {
        updateData.fechasiembra = data.fechasiembra
          ? parsearFechaNegocioOpcional(data.fechasiembra, false)
          : null;
      }
      if (data.fechacierre !== undefined) {
        updateData.fechacierre = data.fechacierre
          ? parsearFechaNegocioOpcional(data.fechacierre, false)
          : null;
      }

      const actualizarConVerificacion = async (tx: Prisma.TransactionClient) => {
        if (data.activo === false) {
          const cicloAbierto = await tx.ciclo_lote.findFirst({
            where: { loteid: loteId, estado: "ABIERTO" },
            select: { id: true },
          });
          if (cicloAbierto) {
            throw new CicloLoteError(
              "No se puede desactivar un lote que tiene un ciclo ABIERTO.",
              409,
              "LOTE_CON_CICLO_ABIERTO",
            );
          }
        }
        return tx.lote.update({ where: { id: loteId }, data: updateData });
      };

      const actualizado =
        data.activo === false
          ? await prisma.$transaction(
              (tx) => actualizarConVerificacion(tx),
              { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
            )
          : await prisma.lote.update({
              where: { id: loteId },
              data: updateData,
            });

      res.json(actualizado);
    } catch (error) {
      if (error instanceof CicloLoteError) {
        return res.status(error.statusCode).json({
          message: error.message,
          codigo: error.codigo,
        });
      }
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2034"
      ) {
        return res.status(409).json({
          message: "El estado del ciclo cambió durante la operación; vuelve a intentarlo.",
          codigo: "CONFLICTO_CONCURRENTE",
        });
      }
      res.status(500).json({ message: "Error al guardar celda." });
    }
  },
);

router.get("/fincas-lotes", authenticateToken, async (req: AuthRequest, res: Response) => {
  try {
    const usuarioId = req.user?.id;
    const usuarioRol = req.user?.rol;

    let loteWhere: any = {
        estado: "ABIERTO",
        activo: true,
        ciclo_lote: { some: { estado: "ABIERTO" } },
    };

    if (usuarioRol === "SOLICITANTE" && usuarioId) {
       loteWhere.encargados = {
         some: { usuarioid: usuarioId }
       };
    }

    const fincas = await prisma.finca.findMany({
      orderBy: { nombre: "asc" },
      include: {
        lote: {
          where: loteWhere,
          select: {
              id: true,
              codigo: true,
              activo: true,
              cultivo: { select: { nombre: true } },
              ciclo_lote: {
                where: { estado: "ABIERTO" },
                select: { id: true, codigo: true, estado: true },
              },
          }
        }
      }
    });

    const fincasVisibles = fincas
        .map(f => ({
            ...f,
            lote: (f.lote || []).map(({ ciclo_lote, ...lote }) => ({
              ...lote,
              cicloLoteId: ciclo_lote[0]?.id ?? null,
              cicloCodigo: ciclo_lote[0]?.codigo ?? null,
              cicloEstado: ciclo_lote[0]?.estado ?? null,
            }))
        }))
        .filter(f => f.lote.length > 0);

    res.json(fincasVisibles);

  } catch (error) {
    console.error("❌ Error en /fincas-lotes:", error);
    res.status(500).json({ error: "Error al obtener fincas y lotes" });
  }
});

export default router;