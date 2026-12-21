import prisma from "../../core/prisma";
import {
  parsearFechaNegocioOpcional,
  inicioDelDiaGT,
  finDelDiaGT,
} from "../../core/tiempo";
import { resolverCicloLote } from "../../core/ciclosLote";

/** Tipos de `Prisma` que se pueden actualizar en una edición crítica. */
type CambiosDocumento = Record<string, unknown>;

// ===============================
// Tipos
// ===============================
export type EstadoStock = "Normal" | "Bajo" | "Crítico";
export type EstadoProducto = "ACTIVO" | "INACTIVO";

export type InventarioProductoDTO = {
  id: string;
  nombre: string;
  codigo: string;
  detalle: string;
  categoria: string;
  unidad: string;
  stockTotal: string; 
  estadoProducto: EstadoProducto;
  estadoStock: EstadoStock;
};

export type MovimientoDetalleDTO = {
  id: string;
  documentoId: string;   
  documentoUuid: string; 
  tipo: string;
  cantidadConSigno: string;
  unidad: string;
  bodega: string;
  lote: string | null;
  fecha: string | null;
};

export type DetalleProductoDTO = {
  producto: {
    id: string;
    nombre: string;
    codigo: string;
    detalle: string;
    categoria: string;
    unidad: string;
    estadoProducto: EstadoProducto;
  };
  existenciaTotal: {
    cantidad: number;
    unidad: string;
    texto: string;
    estadoStock: EstadoStock;
  };
  movimientos: MovimientoDetalleDTO[];
};

export type CategoriaFiltroDTO = {
  id: string;
  nombre: string;
};

// ===============================
// Helpers
// ===============================
function calcularEstadoStock(cantidad: number): EstadoStock {
  if (cantidad <= 50) return "Crítico";
  if (cantidad <= 100) return "Bajo"; 
  return "Normal";
}

function numeroDesdeDecimal(value: any): number {
  if (value == null) return 0;
  return Number(value);
}

// ===============================
// Servicio principal
// ===============================
export const edicionCriticaService = {
  // ========================================================
  // 1. BÚSQUEDA AVANZADA Y PAGINADA
  // ========================================================
  async buscarDocumentos(filtros: any, page: number, limit: number) {
    const skip = (page - 1) * limit;

    const whereDocumento: any = {};
    
    if (filtros.documentoId) {
      whereDocumento.id = { contains: filtros.documentoId, mode: "insensitive" };
    }
    if (filtros.tipo) {
      whereDocumento.tipo = filtros.tipo;
    }
        // Fechas en hora Guatemala: `fechaInicio` arranca a las 00:00:00.000 GT y
    // `fechaFin` se expande hasta el último instante de ese día en GT.
    // Se permite filtrar solo `fechaInicio`, solo `fechaFin` o ambas.
    const inicio = parsearFechaNegocioOpcional(filtros.fechaInicio, false);
    const fin = parsearFechaNegocioOpcional(filtros.fechaFin, false);
    if (inicio || fin) {
      const filtroFecha: { gte?: Date; lte?: Date } = {};
      if (inicio) filtroFecha.gte = inicioDelDiaGT(inicio);
      if (fin) filtroFecha.lte = finDelDiaGT(fin);
      whereDocumento.fecha = filtroFecha;
    }

    const whereItems: any = {};
    if (filtros.productoId) whereItems.productoid = filtros.productoId;
    if (filtros.fincaId) whereItems.lote = { fincaid: filtros.fincaId };
    if (filtros.loteId) whereItems.loteid = filtros.loteId;

    if (Object.keys(whereItems).length > 0) {
      whereDocumento.documento_item = { some: whereItems };
    }

    const documentos = await prisma.documento.findMany({
      where: whereDocumento,
      skip,
      take: limit,
      orderBy: { fecha: "desc" },
      include: {
        usuario_documento_creadoridTousuario: { select: { nombre: true } },
        bodega_documento_bodegadestinoidTobodega: { select: { nombre: true } },
        bodega_documento_bodegaorigenidTobodega: { select: { nombre: true } },
        documento_item: {
          where: Object.keys(whereItems).length > 0 ? whereItems : undefined,
          include: {
            producto: { select: { nombre: true, codigo: true } },
            lote: {
              select: { 
                id: true,
                codigo: true, 
                activo: true,
                finca: { select: { nombre: true } } 
              }
            },
            ciclo_lote: { select: { id: true, codigo: true, estado: true } },
            unidad: { select: { id: true, abreviatura: true } } 
          }
        }
      }
    });

    const total = await prisma.documento.count({ where: whereDocumento });

    return {
      data: documentos.map((documento) => ({
        ...documento,
        documento_item: documento.documento_item.map((item) => ({
          ...item,
          cicloLoteId: item.ciclo_lote?.id ?? null,
          cicloCodigo: item.ciclo_lote?.codigo ?? null,
          cicloEstado: item.ciclo_lote?.estado ?? null,
          activo: item.lote?.activo ?? null,
        })),
      })),
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit)
      }
    };
  },

  // ========================================================
  // 2. EDICIÓN CRÍTICA Y AUDITORÍA (Modo Dios)
  // ========================================================
  async ejecutarEdicionCritica(
    documentoId: string, 
    usuarioId: string, 
    justificacion: string, 
    cambios: { documento: any, itemsModificados: any[] }
  ) {
    return await prisma.$transaction(async (tx) => {
      
      // 1. Tomar la "Fotografía" del Estado Anterior
      const estadoAnterior = await tx.documento.findUnique({
        where: { id: documentoId },
        include: { documento_item: true }
      });

      if (!estadoAnterior) throw new Error("Documento no encontrado");

            // 2. Aplicar cambios al Documento (Cabecera)
      if (cambios.documento && Object.keys(cambios.documento).length > 0) {
        
        // Clonamos los datos para no mutar el objeto original directamente
        const dataActualizar: CambiosDocumento = { ...cambios.documento };

        // ⚠️ NUNCA se sobrescribe `createdat`: es el timestamp real de creación
        // y lo usan la auditoría, el kardex y la resolución de costos
        // (`resolverCostoDespacho` ordena por `createdat desc`). Si el cliente
        // lo envía, se descarta.
        delete dataActualizar.createdat;

        // La fecha del documento se interpreta en hora Guatemala. Con
        // `conservarHoraActual = false` se fija a mediodía GT, de modo que un
        // `YYYY-MM-DD` no retroceda de día ni falsee el orden cronológico.
        if (dataActualizar.fecha !== undefined && dataActualizar.fecha !== null && dataActualizar.fecha !== "") {
          dataActualizar.fecha = parsearFechaNegocioOpcional(
            dataActualizar.fecha as string | Date,
            false
          );
        }

        await tx.documento.update({
          where: { id: documentoId },
          data: dataActualizar as any
        });
      }

      // 3. Aplicar cambios a los Items
      for (const itemModificado of cambios.itemsModificados) {
        
        // Validación de seguridad estricta para evitar crash
        if (!itemModificado.unidadid) {
            throw new Error(`Error Crítico: No se detectó la unidad de medida para el producto seleccionado (ID Producto: ${itemModificado.productoid}).`);
        }

        const itemAnterior = itemModificado.id
          ? estadoAnterior.documento_item.find((item) => item.id === itemModificado.id)
          : undefined;
        if (itemModificado.id && !itemAnterior) {
          throw new Error("El ítem que se intenta editar no pertenece al documento.");
        }

        const loteid =
          itemModificado.loteid !== undefined
            ? itemModificado.loteid
            : itemAnterior?.loteid ?? null;
        const cicloExplicito =
          itemModificado.cicloLoteId !== undefined ||
          itemModificado.ciclo_loteid !== undefined;
        const cicloSolicitado = cicloExplicito
          ? itemModificado.cicloLoteId ?? itemModificado.ciclo_loteid ?? null
          : itemAnterior?.ciclo_loteid ?? null;
        const ciclo = await resolverCicloLote(tx, {
          loteId: loteid,
          cicloLoteId: cicloSolicitado,
          exigirAbierto: !itemAnterior && !!loteid && !cicloExplicito,
        });

        if (itemModificado.id) {
          // Actualizar item existente
          await tx.documento_item.update({
            where: { id: itemModificado.id },
            data: {
              cantidad: itemModificado.cantidad,
              productoid: itemModificado.productoid,
              unidadid: itemModificado.unidadid, 
              loteid,
              ciclo_loteid: ciclo?.id ?? null,
              notas: itemModificado.notas
            }
          });
        } else {
          // Crear nuevo item en el documento histórico
          await tx.documento_item.create({
            data: {
              documentoid: documentoId,
              productoid: itemModificado.productoid,
              unidadid: itemModificado.unidadid,
              loteid,
              ciclo_loteid: ciclo?.id ?? null,
              cantidad: itemModificado.cantidad,
              notas: itemModificado.notas
            }
          });
        }
      }

      // 4. Tomar la "Fotografía" del Estado Nuevo
      const estadoNuevo = await tx.documento.findUnique({
        where: { id: documentoId },
        include: {
          documento_item: {
            include: {
              lote: { select: { activo: true } },
              ciclo_lote: { select: { id: true, codigo: true, estado: true } },
            },
          },
        },
      });
      const estadoNuevoConAliases = estadoNuevo
        ? {
            ...estadoNuevo,
            documento_item: estadoNuevo.documento_item.map((item) => ({
              ...item,
              cicloLoteId: item.ciclo_lote?.id ?? null,
              cicloCodigo: item.ciclo_lote?.codigo ?? null,
              cicloEstado: item.ciclo_lote?.estado ?? null,
              activo: item.lote?.activo ?? null,
            })),
          }
        : null;

      // 5. Registrar en Auditoría
      const payloadAuditoria = {
        justificacion: justificacion,
        antes: estadoAnterior,
        despues: estadoNuevoConAliases
      };

      await tx.auditoria.create({
        data: {
          usuarioid: usuarioId,
          entidad: "documento",
          entidadid: documentoId,
          accion: "EDICION_CRITICA",
          payload: payloadAuditoria,
          ip: "Sistema Web" 
        }
      });

      return estadoNuevoConAliases;
    });
  }
};