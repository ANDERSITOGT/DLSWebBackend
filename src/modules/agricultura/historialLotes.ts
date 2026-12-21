import { Router, Response } from "express";
import { authenticateToken, AuthRequest } from "../../core/middlewares/auth";
import { lotesService } from "./historialLotesService";
import catalogoLotesService from "./lotesService";

const router = Router();

// GET /api/lotes -> Dashboard Agrupado
router.get("/", authenticateToken, async (req: AuthRequest, res: Response) => {
  try {
    const usuario = { id: req.user!.id, rol: req.user!.rol };
    const data = await lotesService.getLotesDashboard(usuario);
    res.json(data);
  } catch (error) {
    console.error("Error obteniendo lotes:", error);
    res.status(500).json({ message: "Error al cargar el dashboard de lotes." });
  }
});

router.get("/catalogo", authenticateToken, async (req: AuthRequest, res: Response) => {
    try {
        const usuarioId = req.user?.id;
        const usuarioRol = req.user?.rol;
        const lotes = await catalogoLotesService.getLotes(usuarioId, usuarioRol);
        res.json(lotes);
    } catch (error) {
        console.error("❌ Error en /lotes:", error);
        res.status(500).json({ error: "Error al obtener lotes" });
    }
});

// GET /api/lotes/:id -> Detalle Completo
router.get("/:id", authenticateToken, async (req: AuthRequest, res: Response) => {
  try {
    const usuario = { id: req.user!.id, rol: req.user!.rol };
    const rawCicloLoteId = req.query.cicloLoteId;
    if (rawCicloLoteId !== undefined && typeof rawCicloLoteId !== "string") {
      return res.status(400).json({
        message: "El filtro cicloLoteId debe ser un identificador.",
        codigo: "CICLO_LOTE_ID_INVALIDO",
      });
    }
    const data = await lotesService.getDetalleLoteFull(
      req.params.id,
      usuario,
      rawCicloLoteId,
    );
    res.json(data);
  } catch (error: any) {
    // Si el error es de permisos (403 simulado) o no encontrado (404)
    if (error.message.includes("acceso")) return res.status(403).json({ message: error.message });
    if (error.message.includes("encontrado")) return res.status(404).json({ message: error.message });
    
    console.error("Error detalle lote:", error);
    res.status(500).json({ message: "Error al cargar detalle del lote." });
  }
});

// GET /api/lotes/:id/export -> PDF
router.get("/:id/export", authenticateToken, async (req: AuthRequest, res: Response) => {
  try {
    const usuario = { id: req.user!.id, rol: req.user!.rol };
    const { filename, mime, content } = await lotesService.exportLotePDF(req.params.id, usuario);
    
    res.setHeader("Content-Type", mime);
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.send(content);
  } catch (error) {
    console.error("Error exportando lote:", error);
    res.status(500).send("Error al generar PDF.");
  }
});

export default router;