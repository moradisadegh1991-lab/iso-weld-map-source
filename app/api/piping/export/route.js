export const runtime = "nodejs";
export const dynamic = "force-dynamic";

import { authenticate, errorResponse } from "../../../../lib/server/session.mjs";
import { assertCan, ACTIONS } from "../../../../lib/authz.mjs";
import { exportToPcf, exportToGlbMeshopt, exportToIfc43 } from "../../../../lib/piping/exporters-3d.mjs";

/**
 * POST /api/piping/export
 * Body: { projectId, format: "pcf" | "glb" | "ifc43", model, lineNo, pipingSpec, subsystemCode }
 * Deterministic engineering interoperability export (Spoolgen/ISOGEN PCF, Meshopt GLB, IFC 4.3 CFIHOS 1.5).
 */
export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const { projectId, format = "pcf", model, lineNo = "ISO-LINE", pipingSpec = "A1A", subsystemCode = "SYS-01" } = body;
    if (!projectId || !model) {
      return Response.json({ error: "projectId and model are required" }, { status: 400 });
    }
    const { membership } = await authenticate(request, { projectId });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    assertCan(membership, ACTIONS.VIEW_PROJECT);

    const safeName = String(lineNo || model?.meta?.drawingNo || model?.header?.pipelineReference || "iso-line")
      .replace(/[^A-Za-z0-9_.-]+/g, "_");
    const fmt = String(format).toLowerCase();

    if (fmt === "pcf" || fmt === "idf") {
      const pcf = exportToPcf({ ...model, lineNo, pipingSpec });
      return new Response(pcf, {
        status: 200,
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "content-disposition": `attachment; filename="${safeName}.pcf"`,
          "x-export-format": "PCF-ISOGEN",
        },
      });
    }

    if (fmt === "glb") {
      const { glb, stats } = await exportToGlbMeshopt({ ...model, lineNo, pipingSpec });
      return new Response(glb, {
        status: 200,
        headers: {
          "content-type": "model/gltf-binary",
          "content-disposition": `attachment; filename="${safeName}.glb"`,
          "x-export-format": "GLB-MESHOPT",
          "x-meshopt-ratio": String(stats.compressionRatio),
        },
      });
    }

    if (fmt === "ifc" || fmt === "ifc43") {
      const ifc = exportToIfc43({ ...model, lineNo, pipingSpec }, { subsystemCode });
      return new Response(ifc, {
        status: 200,
        headers: {
          "content-type": "application/x-step; charset=utf-8",
          "content-disposition": `attachment; filename="${safeName}.ifc"`,
          "x-export-format": "IFC4X3-CFIHOS15",
        },
      });
    }

    return Response.json({ error: `unsupported export format: ${format}` }, { status: 400 });
  } catch (e) {
    return errorResponse(e);
  }
}
