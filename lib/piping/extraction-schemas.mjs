/**
 * AvalAI-Compatible Strict JSON Schemas & Mandatory Server-Side Zod Validators
 * for Stage 1 (BOM + Title Block Lock) and Stage 2 (SoM + ICMAP Geometry & Weld Mapping).
 *
 * Schema Compatibility Rules (OpenAI / AvalAI / Gemini / vLLM):
 *   - Root type is always flat `"object"`
 *   - `additionalProperties: false` on every object
 *   - ZERO root `anyOf` / `allOf` / `oneOf` / `if-then-else`
 *   - Followed by mandatory server-side `Zod` validation & normalization before touching `lib/engine.js`.
 */
import { z } from "zod";

const EVIDENCE_BOX_JSON_SCHEMA = {
  type: ["array", "null"],
  items: { type: "number" },
};

/** AvalAI-compatible strict JSON Schema for Stage 1 (`stage1_bom`). */
export const STAGE1_BOM_JSON_SCHEMA = Object.freeze({
  name: "iso_stage1_bom_lock",
  strict: true,
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["meta", "bom", "cutLengths", "notes", "unreadable", "uncertainties"],
    properties: {
      meta: {
        type: "object",
        additionalProperties: false,
        required: [
          "drawingNo", "rev", "revDate", "sheet", "project", "unit", "area",
          "lineNo", "pipingClass", "nps", "schedule", "clLengthM",
          "testFluid", "testPressureBarg", "insulation", "heatTrace",
          "pipeSpec", "fittingSpec", "materialFamily", "materialClass",
          "pupLength", "pupNote", "mtoCoversWholeLine",
        ],
        properties: {
          drawingNo: { type: ["string", "null"] },
          rev: { type: ["string", "null"] },
          revDate: { type: ["string", "null"] },
          sheet: { type: ["string", "null"] },
          project: { type: ["string", "null"] },
          unit: { type: ["string", "null"] },
          area: { type: ["string", "null"] },
          lineNo: { type: ["string", "null"] },
          pipingClass: { type: ["string", "null"] },
          nps: { type: ["number", "null"] },
          schedule: { type: ["string", "null"] },
          clLengthM: { type: ["number", "null"] },
          testFluid: { type: ["string", "null"] },
          testPressureBarg: { type: ["number", "null"] },
          insulation: { type: ["string", "null"] },
          heatTrace: { type: ["string", "null"] },
          pipeSpec: { type: ["string", "null"] },
          fittingSpec: { type: ["string", "null"] },
          materialFamily: { type: "string", enum: ["METALLIC", "GRE_GRP", "HDPE"] },
          materialClass: { type: "string", enum: ["CS", "SS", "ALLOY", "GRE", "GRP", "HDPE", "OTHER"] },
          pupLength: { type: ["number", "null"] },
          pupNote: { type: ["string", "null"] },
          mtoCoversWholeLine: { type: "boolean" },
        },
      },
      bom: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: [
            "itemNo", "pt", "group", "category", "description",
            "nps", "nps2", "endType", "materialFamily", "stockCode", "qty", "lengthMeters",
          ],
          properties: {
            itemNo: { type: "integer" },
            pt: { type: "integer" },
            group: { type: "string", enum: ["FABRICATION", "ERECTION", "PIPE", "FITTINGS", "FLANGES", "VALVES", "BOLTING", "GASKETS"] },
            category: { type: "string" },
            description: { type: "string" },
            nps: { type: ["number", "null"] },
            nps2: { type: ["number", "null"] },
            endType: { type: "string", enum: ["BW", "SW", "THD", "FLG", "BONDED", "LAMINATED", "BUTT-FUSION", "ELECTROFUSION", "OTHER"] },
            materialFamily: { type: "string", enum: ["METALLIC", "GRE_GRP", "HDPE"] },
            stockCode: { type: ["string", "null"] },
            qty: { type: ["number", "null"] },
            lengthMeters: { type: ["number", "null"] },
          },
        },
      },
      cutLengths: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["piece", "lengthMm", "nps"],
          properties: {
            piece: { type: "string" },
            lengthMm: { type: "number" },
            nps: { type: ["number", "null"] },
          },
        },
      },
      notes: { type: "array", items: { type: "string" } },
      unreadable: { type: "array", items: { type: "string" } },
      uncertainties: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["field", "uncertaintyReason"],
          properties: {
            field: { type: "string" },
            uncertaintyReason: { type: "string" },
          },
        },
      },
    },
  },
});

/** AvalAI-compatible strict JSON Schema for Stage 2 (`stage2_geometry` with SoM + EvidenceBox + Confidence). */
export const STAGE2_GEOMETRY_JSON_SCHEMA = Object.freeze({
  name: "iso_stage2_som_topology",
  strict: true,
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["nps", "nodes", "edges", "joints", "unreadable"],
    properties: {
      nps: { type: ["number", "null"] },
      nodes: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: [
            "id", "anchorId", "bomItemNo", "pt", "type", "ref",
            "faceToFace", "E", "N", "EL", "px", "py", "confidence", "evidenceBox",
          ],
          properties: {
            id: { type: "string" },
            anchorId: { type: ["string", "null"] },
            bomItemNo: { type: ["integer", "null"] },
            pt: { type: ["integer", "null"] },
            type: {
              type: "string",
              enum: [
                "tie-in", "elbow90", "elbow45", "tee", "reducer", "olet", "cap",
                "flange-wn", "flange-blind", "spacer",
                "valve-bw", "valve-flanged", "valve-wafer", "instrument",
              ],
            },
            ref: { type: "string" },
            faceToFace: { type: ["number", "null"] },
            E: { type: "number" },
            N: { type: "number" },
            EL: { type: "number" },
            px: { type: ["number", "null"] },
            py: { type: ["number", "null"] },
            confidence: { type: "number" },
            evidenceBox: EVIDENCE_BOX_JSON_SCHEMA,
          },
        },
      },
      edges: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["from", "to", "nps", "printedLengthMm", "fittingToFitting"],
          properties: {
            from: { type: "string" },
            to: { type: "string" },
            nps: { type: "number" },
            printedLengthMm: { type: ["number", "null"] },
            fittingToFitting: { type: "boolean" },
          },
        },
      },
      joints: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: [
            "anchorId", "bomItemNoA", "bomItemNoB", "weldCategory",
            "fittingToFitting", "evidenceBox", "confidence",
          ],
          properties: {
            anchorId: { type: "string" },
            bomItemNoA: { type: ["integer", "null"] },
            bomItemNoB: { type: ["integer", "null"] },
            weldCategory: {
              type: "string",
              enum: ["SW", "FW", "FFW", "FLANGED", "THREADED", "BONDED", "FUSED"],
            },
            fittingToFitting: { type: "boolean" },
            evidenceBox: { type: "array", items: { type: "number" } },
            confidence: { type: "number" },
          },
        },
      },
      unreadable: { type: "array", items: { type: "string" } },
    },
  },
});

// ── Server-Side Zod Schemas ─────────────────────────────────────────────────
const EvidenceBoxZod = z
  .tuple([
    z.number().min(0).max(1000),
    z.number().min(0).max(1000),
    z.number().min(0).max(1000),
    z.number().min(0).max(1000),
  ])
  .nullable()
  .optional();

const BomItemZod = z.object({
  itemNo: z.coerce.number().int().positive().optional(),
  pt: z.coerce.number().int().positive().optional(),
  group: z.string().default("FABRICATION"),
  category: z.string().default("other"),
  description: z.string().default(""),
  nps: z.coerce.number().positive().nullable().optional(),
  diam: z.coerce.number().positive().nullable().optional(),
  nps2: z.coerce.number().positive().nullable().optional(),
  endType: z.string().default("BW"),
  materialFamily: z.enum(["METALLIC", "GRE_GRP", "HDPE"]).optional(),
  materialClass: z.string().optional(),
  stockCode: z.string().nullable().optional(),
  qty: z.coerce.number().nonnegative().nullable().optional(),
  lengthMeters: z.coerce.number().nonnegative().nullable().optional(),
}).transform((row, ctx) => {
  const num = row.pt ?? row.itemNo;
  if (!num) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "BOM item requires integer itemNo or pt" });
    return z.NEVER;
  }
  const diam = row.diam ?? row.nps ?? null;
  const qty = row.qty ?? row.lengthMeters ?? null;
  return {
    ...row,
    itemNo: num,
    pt: num,
    diam,
    nps: diam,
    qty,
    lengthMeters: row.lengthMeters ?? (row.category === "pipe" ? qty : null),
    stockCode: row.stockCode || "",
    materialFamily: row.materialFamily || (
      /GRE|GRP/i.test(`${row.materialClass || ""} ${row.description}`) ? "GRE_GRP"
        : /HDPE|PE100/i.test(`${row.materialClass || ""} ${row.description}`) ? "HDPE"
          : "METALLIC"
    ),
  };
});

export const Stage1BomSchema = z.object({
  meta: z.object({
    drawingNo: z.string().nullable().optional().transform((v) => v || ""),
    rev: z.string().nullable().optional().transform((v) => v || ""),
    revDate: z.string().nullable().optional(),
    sheet: z.string().nullable().optional().transform((v) => v || "1/1"),
    project: z.string().nullable().optional().transform((v) => v || ""),
    unit: z.string().nullable().optional().transform((v) => v || ""),
    area: z.string().nullable().optional().transform((v) => v || ""),
    lineNo: z.string().nullable().optional().transform((v) => v || ""),
    pipingClass: z.string().nullable().optional().transform((v) => v || ""),
    nps: z.coerce.number().positive().nullable().optional(),
    schedule: z.string().nullable().optional().transform((v) => v || ""),
    clLengthM: z.coerce.number().nonnegative().nullable().optional(),
    testFluid: z.string().nullable().optional().transform((v) => v || ""),
    testPressureBarg: z.coerce.number().nonnegative().nullable().optional(),
    insulation: z.string().nullable().optional().transform((v) => v || ""),
    heatTrace: z.string().nullable().optional().transform((v) => v || ""),
    pipeSpec: z.string().nullable().optional().transform((v) => v || ""),
    fittingSpec: z.string().nullable().optional().transform((v) => v || ""),
    materialFamily: z.enum(["METALLIC", "GRE_GRP", "HDPE"]).optional(),
    materialClass: z.string().optional(),
    pupLength: z.coerce.number().nonnegative().nullable().optional(),
    pupNote: z.string().nullable().optional().transform((v) => v || ""),
    mtoCoversWholeLine: z.boolean().optional().default(false),
  }).passthrough(),
  bom: z.array(BomItemZod).default([]),
  cutLengths: z.array(z.object({
    piece: z.union([z.string(), z.number()]),
    lengthMm: z.coerce.number().positive(),
    nps: z.coerce.number().positive().nullable().optional(),
  })).default([]),
  notes: z.array(z.string()).default([]),
  unreadable: z.array(z.string()).default([]),
  uncertainties: z.array(z.object({
    field: z.string(),
    uncertaintyReason: z.string(),
  })).default([]),
}).passthrough();

const NodeZod = z.object({
  id: z.string().min(1),
  anchorId: z.string().nullable().optional(),
  bomItemNo: z.coerce.number().int().positive().nullable().optional(),
  pt: z.coerce.number().int().positive().nullable().optional(),
  type: z.enum([
    "tie-in", "elbow90", "elbow45", "tee", "reducer", "olet", "cap",
    "flange-wn", "flange-blind", "spacer",
    "valve-bw", "valve-flanged", "valve-wafer", "instrument",
  ]),
  ref: z.string().nullable().optional().transform((v) => v || ""),
  faceToFace: z.coerce.number().nonnegative().nullable().optional(),
  E: z.coerce.number().finite(),
  N: z.coerce.number().finite(),
  EL: z.coerce.number().finite(),
  px: z.coerce.number().min(0).max(1).nullable().optional(),
  py: z.coerce.number().min(0).max(1).nullable().optional(),
  confidence: z.coerce.number().min(0).max(1).optional().default(0.9),
  evidenceBox: EvidenceBoxZod,
}).transform((n) => ({
  ...n,
  bomItemNo: n.bomItemNo ?? n.pt ?? null,
  pt: n.pt ?? n.bomItemNo ?? null,
}));

const EdgeZod = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
  nps: z.coerce.number().positive(),
  printedLengthMm: z.coerce.number().positive().nullable().optional(),
  fittingToFitting: z.boolean().optional().default(false),
});

const JointZod = z.object({
  anchorId: z.string().min(1),
  bomItemNoA: z.coerce.number().int().positive().nullable().optional(),
  bomItemNoB: z.coerce.number().int().positive().nullable().optional(),
  weldCategory: z.enum(["SW", "FW", "FFW", "FLANGED", "THREADED", "BONDED", "FUSED"]),
  fittingToFitting: z.boolean().optional().default(false),
  evidenceBox: z.tuple([
    z.number().min(0).max(1000),
    z.number().min(0).max(1000),
    z.number().min(0).max(1000),
    z.number().min(0).max(1000),
  ]),
  confidence: z.coerce.number().min(0).max(1),
}).transform((j) => ({
  ...j,
  badge: j.confidence >= 0.85 ? "HIGH" : j.confidence >= 0.6 ? "MEDIUM" : "MISS",
}));

export const Stage2GeometrySchema = z.object({
  nps: z.coerce.number().positive().nullable().optional(),
  nodes: z.array(NodeZod).min(1),
  edges: z.array(EdgeZod).default([]),
  joints: z.array(JointZod).default([]),
  unreadable: z.array(z.string()).default([]),
}).passthrough();

export function validateStage1Bom(raw) {
  const res = Stage1BomSchema.safeParse(raw);
  if (!res.success) {
    return {
      ok: false,
      errors: res.error.issues.map((i) => `${i.path.join(".") || "root"}: ${i.message}`),
      data: null,
    };
  }
  return { ok: true, errors: [], data: res.data };
}

export function validateStage2Geometry(raw) {
  const res = Stage2GeometrySchema.safeParse(raw);
  if (!res.success) {
    return {
      ok: false,
      errors: res.error.issues.map((i) => `${i.path.join(".") || "root"}: ${i.message}`),
      data: null,
    };
  }
  return { ok: true, errors: [], data: res.data };
}
