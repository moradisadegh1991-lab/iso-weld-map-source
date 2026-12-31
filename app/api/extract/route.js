export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Self-hosted Node + SSE streaming supports long multi-stage MAX_ACCURACY runs.
export const maxDuration = 600;

import crypto from "node:crypto";
import { ELL90, ELL45, TEE_C } from "../../../lib/standards";
import { createLlmRouter } from "../../../lib/llm/index.mjs";
import { createIranDualRouter, ROUTING_MODES } from "../../../lib/llm/iran-router.mjs";
import { resolveEndpoints } from "../../../lib/db/repos/llm-endpoints.mjs";
import {
  resolveRuntimeAiRouterConfig,
  recordAiExtractionAudit,
  recordProjectBreakerState,
} from "../../../lib/db/repos/ai-routing.mjs";
import { redactOutboundImagesForExternalApi } from "../../../lib/piping/title-block-redactor.mjs";
import { buildReconciliationReport, detectLineMaterialFamily } from "../../../lib/piping/bom-reconciliation.mjs";
import { buildModel } from "../../../lib/engine";
import { sanitize, acceptQualityRepair } from "../../../lib/extraction/sanitize.mjs";
import { mergePasses } from "../../../lib/extraction/merge.mjs";
import { ocrReviewContext, checkedOcrReview } from "../../../lib/llm/ocr-cloud-review.mjs";
import { parseLoose, cleanJsonText } from "../../../lib/llm/parse.mjs";
import { authenticate, errorResponse } from "../../../lib/server/session.mjs";
import { withProject } from "../../../lib/db/scope.mjs";
import { assertCan, ACTIONS } from "../../../lib/authz.mjs";
import { recordUsage, monthTokens, monthlyLimit } from "../../../lib/llm/accounting.mjs";

/* Give the model the real B16.9 take-outs instead of one hard-coded size —
   it can then self-check every dimension it reads, at any diameter. */
const TAKEOUT_TABLE = (() => {
  const sizes = Object.keys(ELL90).map(Number).sort((a, b) => a - b);
  const row = (n) => `  ${String(n).padStart(2)}"  ELL90 ${String(ELL90[n]).padStart(4)}   ELL45 ${String(ELL45[n]).padStart(4)}   TEE ${String(TEE_C[n]).padStart(4)}`;
  return sizes.map(row).join("\n");
})();

/* The isometric symbol vocabulary, after the two references the project reads
   its sheets by (docs/epc-llm/09-iso-symbols.md): Wermac's "Mechanical symbols
   for Isometric drawings" (wermac.org/documents/symbols_iso.html) and AQC
   Inspection's "Pipe Line Isometric Drawings and P&ID Drawings". It names what
   may be drawn; it decides nothing — the engine and the project's declared
   weld symbols do. */
const ISO_SYMBOLS = `ISOMETRIC SYMBOLS (what may be drawn on the sheet - recognise them, never infer one that is not drawn):
- An isometric shows a process line in single-line presentation: the pipe, its connections (valves, flanges,
  nipples, reducers, end caps, elbows, ...), the dimensions and the direction of the line. Symbols are drawn in
  heavier lines; the lighter line through them is the connected pipe, not part of the symbol.
- Each fitting and valve is drawn for its END TYPE: butt weld, socket weld, threaded (fittings) or butt weld,
  flanged, socket/threaded (valves). The end type is what says whether there is a weld at that end: a butt-weld
  or socket-weld end is a welded joint, a threaded or flanged-and-bolted end is not.
- Fittings: elbow 90, elbow 45, tee equal, tee reducing, cap, reducer concentric, reducer eccentric, pipe bend
  with special radius, pipe-to-pipe butt weld. Branch outlets: Weldolet, Nipolet, Flangolet.
- Flanges: welding neck, socket weld, threaded, slip-on, lap-joint, blind; also spade, spectacle blind,
  hammer blind, spacer, restriction orifice, orifice assembly with its taps, meter run.
- Valves: gate, globe, Y-type globe, ball, plug, butterfly (wafer type too), needle, diaphragm, three-way, check,
  bottom, relief, control (straight and angle); the direction of the hand wheel / wrench is drawn. Strainers:
  Y-type, conical. Sight glass.
- A FIELD WELD has its own symbol, distinct from a shop weld. On this project's sheets a weld is also numbered
  in a frame whose shape the project declares (shop or field); read the frame's shape and never decide shop or
  field yourself.
- LINE NUMBER: one per line, valid for its whole length until it joins another line or equipment.
  SPOOL NUMBER: a fabrication sub-division of the line (e.g. SP-1), joined on site to complete the line.
- The direction (north) symbol is on top of the sheet. A rolling/offset (change of direction out of the
  isometric planes) is a right-angled triangle hatched vertically (vertical rolling), horizontally (horizontal
  rolling), or both (two triangles).
- The sheet carries a title block with the LINE DATA (line no., piping/line class, design and operating
  pressure and temperature, test fluid and pressure, insulation type and thickness, paint, NDT, PWHT), a bill of
  material (FABRICATION and ERECTION MATERIALS: PT no., description, nominal size N.S., item code, quantity) and,
  on some sheets, a CUT PIPE LENGTH table.`;

const COMMON = `You are a senior piping engineer reading a piping isometric drawing.

${ISO_SYMBOLS}

You are given the FULL SHEET plus overlapping high-resolution QUADRANT crops of the same
drawing. Use the quadrants to read small text and the full sheet for overall routing.
The quadrants overlap, so the same item may appear twice - do not double count it.

Return ONLY a JSON object. No markdown fences, no preamble, no commentary, no explanation.
Be terse: no trailing prose, no repeated fields.
ALL COORDINATES AND LENGTHS IN MILLIMETRES.
If a value is genuinely unreadable use null and list it in "unreadable". Never invent a number.

ASME B16.9 centre-to-face, mm (LR elbows; TEE keyed on the RUN size):
${TAKEOUT_TABLE}

Use this table to verify every dimension you read. On these drawings the dimension printed
between a fitting vertex and the adjacent weld equals the table value PLUS the pup length
from the DETAIL note. If a dimension you read does not decompose that way, you have
mis-read either the dimension or the fitting type — re-read the quadrant crop before answering.`;

const META_PROMPT = `${COMMON}

Extract ONLY the title block, line data and bill of material. Do NOT output geometry.

{
  "meta": {
    "drawingNo": string, "rev": string, "revDate": string|null, "sheet": string, "project": string,
    "unit": string, "area": string, "pipingClass": string,
    "nps": number, "schedule": string, "clLengthM": number|null,
    "testFluid": string, "testPressureBarg": number|null,
    "insulation": string, "heatTrace": string,
    "pipeSpec": string, "fittingSpec": string,
    "pupLength": number|null, "pupNote": string,
    "mtoCoversWholeLine": boolean
  },
  "bom": [{ "pt": number, "group": string, "description": string,
            "diam": number, "stockCode": string, "qty": number }],
  "cutLengths": [{ "piece": number|string, "lengthMm": number, "nps": number }],
  "notes": [string],
  "unreadable": [string]
}

"revDate" is the issue date of THIS revision, as printed in the revision block,
in ISO form (YYYY-MM-DD). Convert a Gregorian date as printed; if the block shows
only a Jamali date or nothing at all, use null rather than guessing.

"cutLengths" is the CUT PIPE LENGTH table, when the drawing carries one: one entry per
piece mark, with the cut length in millimetres and the nominal size. It is the sharpest
check available - the MTO quantity is rounded and usually carries extra for field
adjustment, so it hides errors that a cut length does not. Read it if it is there and
leave the array empty if it is not; never derive it from the geometry.

"pupLength" is set only when a DETAIL note adds short pipe pieces at every fitting
(e.g. "pipe length 150 mm typ."). Otherwise null.
Keep each BOM "description" under 90 characters.
Set "mtoCoversWholeLine" true when the sheet is one of several (e.g. SHEET 2/2) and the
quantities plainly cover the whole line rather than this sheet alone.
"pupLength" applies per fitting END: a tee with three ends therefore consumes 3 x pupLength.`;

const NODES_PROMPT = `${COMMON}

Extract ONLY the route geometry. Do NOT output the BOM or the title block.

{
  "nps": number,
  "nodes": [{ "id": string,
              "type": "tie-in"|"elbow90"|"elbow45"|"tee"|"reducer"|"olet"|"cap"
                    |"flange-wn"|"flange-blind"|"spacer"
                    |"valve-bw"|"valve-flanged"|"valve-wafer"|"instrument",
              "ref": string,
              "pt": number|null,
              "faceToFace": number|null,
              "E": number, "N": number, "EL": number,
              "px": number|null, "py": number|null }],
  "edges": [{ "from": string, "to": string, "nps": number }],
  "unreadable": [string]
}

"px" and "py" are where the node is DRAWN on the FULL SHEET image (the first image), as fractions
of that image: px 0 at the left edge and 1 at the right edge, py 0 at the top edge and 1 at the
bottom edge, to two decimals - the point on the drawn pipe where the fitting sits (the corner of an
elbow, the centre of a tee, the end of a tie-in). They place marks on the sheet only and are never
used for geometry. null when you cannot see where it is drawn; never guess one.

The route is a GRAPH, not a chain. "edges" lists every pipe leg and its own nominal
size in inches. A tee therefore has THREE incident edges and a branch runs to its own
tie-in node. For a single unbranched line the edges simply chain the nodes in order.

CRITICAL RULES
1. "nodes" must be ordered along the pipe route, from the first tie-in to the last tie-in.
2. Tie-in coordinates are printed on the drawing. Derive INTERMEDIATE node coordinates
   (fitting vertices) from the running dimensions. A fitting node coordinate is the
   intersection of the two centrelines, NOT a weld point.
3. Cross-check every node against the B16.9 table above before you output it.
4. "ref" holds the continuation drawing number for tie-in nodes, "" otherwise.
5. Do NOT number welds and do NOT define spools. That is computed downstream.
6. A reduced tee (e.g. 32X18) is ONE node with three edges: two collinear run edges at
   the run size and one branch edge at the branch size. Give each edge its correct "nps".
7. Every "FOR CONT. SEE ..." callout is its own tie-in node, including continuations to
   another SHEET of the same drawing. A sheet with three callouts has three tie-in nodes.
8. IN-LINE COMPONENTS - a valve, a reducer, a weld-neck flange - have no centreline
   intersection, so their node goes at the CENTRE OF THE BODY, half its length from each
   of its two welds. (An elbow or a tee still goes on the centreline intersection.)
9. A WELD-NECK FLANGE is the exception: it has ONE weld, and its node goes on the FACE -
   the point the drawing dimensions to and the point a continuation callout gives
   coordinates for. Its "faceToFace" is the length through the hub, from that face to
   the weld.
10. "faceToFace" is the body length in mm of such an in-line component, read from the
   dimension printed across it on the drawing. Use null for every other node type, and
   null when the dimension is not shown - do NOT take it from a standards table and do
   NOT estimate it. The tables that would give it (B16.10 for valves, B16.9 for reducers,
   B16.5 for flange hubs) key on valve type, pressure class or reduction ratio, and this
   drawing may state none of them. A null here is handled downstream and reported.
11. INVENTORY FIRST. Before placing nodes, go through the BILL OF MATERIAL printed on this
   sheet - FITTINGS, FLANGES, VALVES / IN-LINE ITEMS - with their QTY. Every one of them drawn
   on THIS sheet is a node, with "pt" set to its BOM item number (PT NO). Count them against
   the QTY column before you answer: a valve, a flange, a weldolet or a spacer that the BOM
   lists and the drawing shows but your node list lacks is the most common error on these
   sheets. Gaskets and bolts are NOT nodes. Pipe is edges, not nodes.
12. FLANGED JOINTS. An item bolted between flanges is its own node between two "flange-wn"
   nodes, and the edges between them are the bolted joints (no pipe):
     - a flanged valve (gate, globe, check with flanged ends)  -> "valve-flanged"
     - a butterfly / wafer / lug valve clamped between flanges  -> "valve-wafer"
     - a blind & open spacer, spectacle blind, paddle blind      -> "spacer"
   The item's node goes at the CENTRE of its body; each flange node on its FACE. A valve with
   butt-weld ends is "valve-bw" and has no flanges.
   Two flanges bolted face to face with nothing between them are two "flange-wn" nodes at the
   same coordinates.
13. A BLIND FLANGE closing a flange is a "flange-blind" node at the SAME coordinates as the face
   of the "flange-wn" it is bolted to. An INSTRUMENT (gauge, transmitter, element - a circle with
   a tag such as "10 930 TG-203") bolted or screwed onto a flange or a valve is an "instrument"
   node where it attaches, with its tag in "ref".
14. An OLET (weldolet, sockolet, threadolet, nipolet - BOM size written "60 x 6", "60 x 1.1/2")
   sits ON the run pipe: ONE node on the run centreline at the branch point. The run passes
   THROUGH it - two collinear edges at the run size - and the branch is a third edge at the
   branch size. Its "faceToFace" is the olet's height off the run if the drawing prints it,
   else null. Never draw an olet as a tee: a tee cuts the run, an olet does not.
15. A CAP closing a pipe end is a "cap" node at that end.
16. NEVER refuse and NEVER explain. If you cannot work out the intermediate fitting
   vertices, still output every tie-in node whose coordinates are printed on the drawing,
   and name what is missing in "unreadable". An incomplete node list is useful;
   prose is not. Your entire reply must be the JSON object and nothing else.`;

const REPAIR_PROMPT = `${COMMON}

Below is a JSON extraction of this drawing together with the automated checks that FAILED.
A failed check means a number was mis-read — the standards arithmetic does not lie.

Re-read the drawing crops and return the SAME JSON structure, corrected. Keep every field
that was already right. Change only what the failed checks point at. Common causes, in order
of likelihood:
  - a digit mis-read in a running dimension (6 vs 8, 1 vs 7, 3 vs 9)
  - a fitting typed as elbow90 when the drawing shows elbow45, or vice versa
  - a missing node: a fitting present on the drawing but absent from the node list - check
    every FITTINGS / FLANGES / VALVES row of the BOM against the nodes' "pt"; a valve, flange,
    olet or spacer is the usual one missing
  - an olet drawn as a tee (a tee cuts the run; an olet sits on it), or a bolted valve,
    spacer or blind flange typed as something welded
  - a missing edge, especially the branch leg of a tee
  - "pupLength" wrong, which shifts every take-out at once
  - the MTO covers several sheets while the geometry is one sheet - if so set
    meta.mtoCoversWholeLine true and leave the geometry alone

HARD RULES FOR THIS PASS
  - NEVER delete a node or an edge unless a failed check explicitly names it as spurious.
    Deleting geometry to make a check pass is a failure, not a fix. Prefer correcting a
    coordinate, a type or a size over removing anything.
  - The result must keep AT LEAST two tie-in nodes and at least as many nodes as the input,
    unless a check literally says a node is duplicated.
  - "nps" must be one of the diameters listed in the MTO DIAM column. If your previous answer
    disagrees with the MTO, the MTO wins.
  - If you cannot find the mis-read number, return the input UNCHANGED with
    repairNotes ["no change - could not identify the error"]. That is a valid, correct answer.

Return the corrected object with the same keys as the input, plus "repairNotes": [string]
saying what you changed and why. Nothing else.`;

/**
 * The fallback for an equipment list that arrived as a scan.
 *
 * Deliberately NOT built on COMMON: that prompt is a piping isometric
 * briefing, and telling a model about B16.9 take-outs while it reads a table
 * is noise that invites it to be clever.
 *
 * It transcribes and nothing else. It does not decide whether something is
 * rotating or static — lib/equipment/parse.mjs does, deterministically, from
 * the same description this returns. Letting the model classify would put an
 * alignment hold point on a vessel on the strength of a guess, and no one
 * downstream would be able to tell which rows were read and which were
 * inferred.
 */
const EQUIPMENT_PROMPT = `You are transcribing an EQUIPMENT LIST from a scanned document.

Return ONLY a JSON object. No markdown fences, no preamble, no commentary.

{
  "headers": [string],
  "rows": [[string]],
  "unreadable": [string]
}

"headers" is the header row exactly as printed, left to right.
"rows" is every data row, each an array of cells in the SAME order as "headers",
padded with "" where a cell is blank.

RULES
1. TRANSCRIBE, DO NOT INTERPRET. Copy each cell as printed. Do not expand an
   abbreviation, do not tidy a description, do not convert units.
2. Do NOT classify anything. Do not add a column saying whether an item is
   rotating or static, and do not reorder or merge columns. That is decided
   downstream from the description you return.
3. Skip nothing. Section headings, continuation rows and totals rows are
   transcribed as they appear; they are filtered downstream by rule.
4. A cell you genuinely cannot read is "" and its tag number and column name
   go in "unreadable". Never invent a tag number - a tag that does not exist
   on the plant becomes a subsystem that waits on it forever.
5. NEVER refuse and NEVER explain. Your entire reply is the JSON object.`;

/**
 * The joint numbers the designer printed on the sheet, as printed.
 *
 * Not built on COMMON: take-outs and dimension arithmetic are noise for a
 * pass that only transcribes markers. It reports the SHAPE of each frame,
 * never "shop" or "field" — which shape means which is the project's
 * declared convention, applied in lib/register/weld-marks.mjs.
 */
const WELDS_PROMPT = `You are reading the JOINT (WELD) MARKERS printed on a piping isometric drawing.

${ISO_SYMBOLS}

You are given the FULL SHEET plus overlapping high-resolution QUADRANT crops of the same
drawing. Use the quadrants to read small text and the full sheet to follow leader lines.
The quadrants overlap, so the same marker may appear twice - report it once.

Return ONLY a JSON object. No markdown fences, no preamble, no commentary.

{
  "marks": [{ "no": string, "shape": "circle"|"square"|"diamond"|"hexagon"|"other",
              "outline": "solid"|"dashed", "label": string,
              "nps": string|null, "branch": boolean, "spool": string|null }],
  "unreadable": [string]
}

A joint marker is a NUMBER printed inside a frame, with a leader line ending on the pipe
at a weld point. Report every one on the sheet, in number order.

  "no"      the number exactly as printed (keep leading zeros).
  "shape"   the shape of the frame as drawn. Report the shape only - do NOT decide
            whether the joint is shop or field.
  "outline" "dashed" when the frame is drawn with a dashed line (a joint shown for
            reference that belongs to another sheet), otherwise "solid".
  "label"   short text printed immediately beside the frame, e.g. "FFW" or "THD";
            "" when there is none.
  "nps"     the nominal size of the pipe at that joint, as printed on that leg
            (e.g. "2", "3/4", "1 1/2"). At a reducing fitting give the size of the leg
            the leader ends on. null when no size is printed for that leg.
  "branch"  true only when the leader ends where a branch fitting (half coupling,
            sockolet, weldolet, nipolet) is welded onto the run pipe.
  "spool"   for a joint inside a prefabricated spool, the spool mark printed on that
            spool (e.g. "SP-1"); null otherwise or when no spool mark is printed.

NOT joint markers - never report these:
  - small boxes holding a BOM item number next to a fitting (e.g. a box with 4 beside
    an elbow) - they are smaller than joint frames and have no leader to a weld point
  - support marks in hexagons or ovals (S-2, SW-1, S9), cut-piece marks (<1>, <2>),
    flange or gasket tags (F8, F13, G15, B16), spool marks (SP-1), "MATL" boxes, HOLD
    clouds and revision triangles.

RULES
1. Skip nothing: a joint left out is a joint nobody inspects. Stacked frames (several
   numbers in a staircase or a row with one leader) are each a separate joint.
2. Never invent a number. A frame whose number you cannot read goes in "unreadable"
   with where it is.
3. NEVER refuse and NEVER explain. Your entire reply is the JSON object.`;

const SHEETMARKS_PROMPT = `You are locating the NUMBERED MARKERS printed on a piping isometric drawing, so a person can see them on the sheet.

${ISO_SYMBOLS}

You are given the FULL SHEET first, then overlapping high-resolution QUADRANT crops of the same
drawing. Use the quadrants to read small text and the full sheet to give each marker's place.
The quadrants overlap, so the same marker may appear twice - report it once.

Return ONLY a JSON object. No markdown fences, no preamble, no commentary.

{
  "items": [{ "kind": "weld"|"spool"|"support", "no": string,
              "shape": "circle"|"square"|"oval"|"hexagon"|"diamond"|"other",
              "x": number, "y": number,
              "tx": number|null, "ty": number|null }],
  "unreadable": [string]
}

"x" and "y" are where the CENTRE of the marker's frame (or of its text, when it has no frame) lies
on the FULL SHEET image, as fractions of that image: x 0 at the left edge and 1 at the right edge,
y 0 at the top edge and 1 at the bottom edge. Give them to two decimals.

  kind "weld"    a joint number printed in a frame with a leader line ending on the pipe at a weld
                 point. "shape" is the frame's shape as drawn - report the shape only and NEVER
                 decide whether the joint is shop or field.
                 "tx" and "ty" are where that leader line ENDS on the pipe (the weld point), as
                 fractions of the full sheet like "x" and "y". null when the frame has no leader or
                 you cannot see where it ends: never guess one.
  kind "spool"   a spool mark (e.g. SP-1, SP-01) printed on the drawing.
  kind "support" a support mark (e.g. S-2, SW-1, S9), usually in a hexagon or an oval.

"no" is the number or mark exactly as printed, keeping leading zeros and any prefix.

NOT markers - never report these: small boxes holding a BOM item number next to a fitting,
cut-piece marks (<1>, <2>), flange or gasket tags (F8, G15, B16), "MATL" boxes, HOLD clouds,
revision triangles, anything in the title block or the cut-length table.

Rules
1. Skip nothing you can see: a marker left out is a marker nobody checks.
2. Never invent a number or a place. A marker whose number you cannot read goes in "unreadable"
   with where it is, not in "items".
3. NEVER refuse and NEVER explain. Your entire reply is the JSON object.`;

const OCR_REVIEW_PROMPT = `Review the OCR candidates against the provided isometric sheet. Suggest missing, extra or unreadable weld marks and material items. Return only JSON: {"notes":["..."],"welds":[{"no":"printed number or empty","x":0.5,"y":0.5,"reason":"why to inspect"}]}. Coordinates are fractions of the FULL SHEET, measured from top left, not tile coordinates. If unsure of a point omit it. Do not invent numbers, dimensions, field/shop classification or approval. All findings are proposals for a human engineer.`;

const STAGE1_BOM_PROMPT = `${COMMON}

STAGE 1 — EXACT TITLE BLOCK, MATERIAL SPEC & COMPLETE BILL OF MATERIAL (BOM) EXTRACTION.
Do NOT output pipe routing geometry yet. Focus 100% of attention on reading EVERY SINGLE ROW of the BOM (both FABRICATION MATERIALS and ERECTION MATERIALS), the Title Block, and any CUT PIPE LENGTH table with ZERO digit mistakes.

If VECTOR_TEXT_HINTS from the CAD PDF are provided below, treat their exact spelling/numbers as the authoritative numerical reference and cross-verify against the high-resolution BOM and Title Block crops.

Return ONLY this JSON object:
{
  "meta": {
    "drawingNo": string, "rev": string, "revDate": string|null, "sheet": string, "project": string,
    "unit": string, "area": string, "lineNo": string, "pipingClass": string,
    "nps": number, "schedule": string, "clLengthM": number|null,
    "testFluid": string, "testPressureBarg": number|null,
    "insulation": string, "heatTrace": string,
    "pipeSpec": string, "fittingSpec": string,
    "materialClass": "CS"|"SS"|"ALLOY"|"GRE"|"GRP"|"HDPE"|"OTHER",
    "pupLength": number|null, "pupNote": string,
    "mtoCoversWholeLine": boolean
  },
  "bom": [{
    "pt": number,
    "group": "FABRICATION"|"ERECTION"|"PIPE"|"FITTINGS"|"FLANGES"|"VALVES"|"BOLTING"|"GASKETS",
    "category": "pipe"|"elbow90"|"elbow45"|"tee"|"reducer"|"olet"|"flange_wn"|"flange_so"|"flange_blind"|"valve_bw"|"valve_flg"|"valve_wafer"|"spacer"|"gasket"|"bolt"|"coupling"|"cap"|"stub_end"|"instrument"|"other",
    "description": string,
    "diam": number,
    "nps2": number|null,
    "endType": "BW"|"SW"|"THD"|"FLG"|"BONDED"|"LAMINATED"|"BUTT-FUSION"|"ELECTROFUSION"|"OTHER",
    "materialClass": "CS"|"SS"|"ALLOY"|"GRE"|"GRP"|"HDPE"|"OTHER",
    "stockCode": string,
    "qty": number
  }],
  "cutLengths": [{ "piece": number|string, "lengthMm": number, "nps": number }],
  "notes": [string],
  "unreadable": [string]
}

CRITICAL STAGE 1 RULES:
1. Read EVERY single BOM line item from PT 1 to the last PT. Never merge two PT numbers.
2. Distinguish PIPE (qty in metres) vs FITTINGS / FLANGES / VALVES (qty in integer pieces) vs GASKETS / BOLTS.
3. Explicitly identify non-metallic materials (GRE, GRP, FRP, RTRP, HDPE, PE100) in materialClass and endType (BONDED / LAMINATED / BUTT-FUSION / ELECTROFUSION).
4. Extract CL LENGTH (total centreline length in metres) if printed in the title block.
5. Keep every BOM "description" concise (< 100 chars) and exact.`;

const STAGE2_GEOMETRY_PROMPT = `${NODES_PROMPT}

STAGE 2 — BOM-LOCKED TOPOLOGY & COORDINATE EXTRACTION (HIGH-ACCURACY MODE).
You are given:
  1. High-resolution DRAWING AREA crop(s) + FULL SHEET image
  2. Exact PDF VECTOR_TEXT_HINTS (when available)
  3. The AUTHORITATIVE Stage 1 BOM table below

HARD BOM-TO-GRAPH LOCK RULES (NON-NEGOTIABLE):
1. EVERY fitting, flange, valve, olet, reducer, spacer, cap node MUST include "bomItemNo" (integer matching "pt" in the Stage 1 BOM table) AND "pt" set to the same integer!
2. EXACT FITTING COUNT MATCH: Count every elbow90, elbow45, tee, reducer, olet, flange, valve, spacer, cap in the Stage 1 BOM (excluding gaskets, bolts, nuts, pipe). Every single one drawn on this sheet MUST appear in "nodes" with its exact "bomItemNo".
3. FITTING-TO-FITTING DIRECT JOINTS: Whenever two fittings connect directly with ZERO straight pipe between them (e.g., elbow welded directly to flange, reducer welded directly to tee), include "fittingToFitting": true on that edge in "edges" so the engine emits ONE single joint instead of double-counting!
4. PRINTED DIMENSIONS & CLOSURE: On each edge in "edges", include "printedLengthMm" (number or null) if the drawing prints a dimension along that leg, so our mathematical engine can verify 3D closure (ΔE, ΔN, ΔEL) against every printed dimension.
5. SLOPES & ROLLING OFFSETS: Accurately transcribe slope ratios and 3D rolling offsets using the exact printed coordinates at start/end/tie-in nodes.

Return ONLY this JSON object:
{
  "nps": number,
  "nodes": [{ "id": string, "bomItemNo": number|null, "pt": number|null,
              "type": "tie-in"|"elbow90"|"elbow45"|"tee"|"reducer"|"olet"|"cap"|"flange-wn"|"flange-blind"|"spacer"|"valve-bw"|"valve-flanged"|"valve-wafer"|"instrument",
              "ref": string, "faceToFace": number|null,
              "E": number, "N": number, "EL": number,
              "px": number|null, "py": number|null }],
  "edges": [{ "from": string, "to": string, "nps": number, "printedLengthMm": number|null, "fittingToFitting": boolean }],
  "unreadable": [string]
}`;

const STAGE3_AUTO_REPAIR_PROMPT = `${COMMON}

STAGE 3 — TARGETED MATHEMATICAL RECONCILIATION & AUTO-REPAIR PASS.
Our deterministic piping engine checked your Stage 2 graph against the Stage 1 BOM, pipe length balance, 3D coordinate closure (ΔE / ΔN / ΔEL), and ASME B16.9 take-outs, and found SPECIFIC MISMATCHES listed below under RECONCILIATION MISMATCHES.

Re-inspect the high-resolution DRAWING AREA and BOM images carefully and fix ONLY what is wrong:
- If a BOM fitting item is missing from "nodes" (e.g. BOM has 3 elbows item #4 but graph has 2), locate the missing fitting on the drawing and add it with its exact "bomItemNo", coordinates (E, N, EL), and connected edges.
- If pipe length or ΔE/ΔN/ΔEL closure failed, find the misread coordinate digit or missing fitting-to-fitting flag ("fittingToFitting": true) or missing faceToFace hub/body length.
- NEVER delete valid tie-ins or collapse the route to pass a check.
- Keep EVERY node's "bomItemNo" / "pt" accurate.

Return ONLY the complete corrected JSON object with keys: "meta", "bom", "cutLengths", "nodes", "edges", "notes", "unreadable", "repairNotes".`;

const PASSES = {
  ocr_review: { prompt: OCR_REVIEW_PROMPT, maxTokens: 2000 },
  meta: { prompt: META_PROMPT, maxTokens: 8192 },
  nodes: { prompt: NODES_PROMPT, maxTokens: 8192 },
  repair: { prompt: REPAIR_PROMPT, maxTokens: 8192 },
  stage1_bom: { prompt: STAGE1_BOM_PROMPT, maxTokens: 4096, reasoningEffort: "low" },
  stage2_geometry: { prompt: STAGE2_GEOMETRY_PROMPT, maxTokens: 12288, reasoningEffort: "medium" },
  stage3_repair: { prompt: STAGE3_AUTO_REPAIR_PROMPT, maxTokens: 12288, reasoningEffort: "medium" },
  // A sheet carries up to ~70 markers; each is a short object.
  welds: { prompt: WELDS_PROMPT, maxTokens: 6000 },
  // every numbered marker with its place on the sheet, to start the marks drawn on the isometric from
  sheetmarks: { prompt: SHEETMARKS_PROMPT, maxTokens: 6000 },
  // A list runs to hundreds of rows, so it gets a larger budget than a
  // drawing pass; `truncated` in the response tells the caller when even
  // that was not enough rather than handing back half a plant.
  equipment: { prompt: EQUIPMENT_PROMPT, maxTokens: 8000 },
};

const MAX_IMAGE_BYTES = 12_000_000;
const UPLOAD_CACHE_TTL_MS = 10 * 60 * 1000;
const UPLOAD_CACHE_MAX = 32;

// Ephemeral user+project-scoped image cache so the client uploads tiles ONCE
// (binary multipart/form-data) and subsequent passes (e.g. repair) reference
// `uploadId` with zero re-upload bytes.
const UPLOAD_CACHE = new Map();

function pruneUploadCache(now = Date.now()) {
  for (const [k, v] of UPLOAD_CACHE) {
    if (v.expiresAt <= now) UPLOAD_CACHE.delete(k);
  }
  while (UPLOAD_CACHE.size > UPLOAD_CACHE_MAX) {
    const oldestKey = UPLOAD_CACHE.keys().next().value;
    if (oldestKey) UPLOAD_CACHE.delete(oldestKey);
    else break;
  }
}

function storeUpload({ projectId, userId, images, bytes }) {
  pruneUploadCache();
  const id = crypto.randomUUID();
  UPLOAD_CACHE.set(id, {
    projectId,
    userId: userId || "anon",
    images,
    bytes,
    expiresAt: Date.now() + UPLOAD_CACHE_TTL_MS,
  });
  return id;
}

function loadUpload(uploadId, { projectId, userId }) {
  pruneUploadCache();
  const entry = UPLOAD_CACHE.get(String(uploadId || ""));
  if (!entry) return null;
  if (entry.projectId !== projectId || entry.userId !== (userId || "anon")) return null;
  entry.expiresAt = Date.now() + UPLOAD_CACHE_TTL_MS;
  return entry;
}

async function parseExtractRequest(req) {
  const ct = String(req.headers.get("content-type") || "").toLowerCase();
  if (ct.includes("multipart/form-data")) {
    const fd = await req.formData();
    const projectId = String(fd.get("projectId") || "").trim();
    const mode = fd.get("mode") ? String(fd.get("mode")) : undefined;
    const pass = fd.get("pass") ? String(fd.get("pass")) : undefined;
    const passesRaw = fd.get("passes") ? String(fd.get("passes")) : null;
    const passes = passesRaw ? JSON.parse(passesRaw) : null;
    const model = fd.get("model") ? String(fd.get("model")) : undefined;
    const provider = fd.get("provider") ? String(fd.get("provider")) : undefined;
    const repairModel = fd.get("repairModel") ? String(fd.get("repairModel")) : undefined;
    const repairProvider = fd.get("repairProvider") ? String(fd.get("repairProvider")) : undefined;
    const secondModel = fd.get("secondModel") ? String(fd.get("secondModel")) : undefined;
    const secondProvider = fd.get("secondProvider") ? String(fd.get("secondProvider")) : undefined;
    const uploadId = fd.get("uploadId") ? String(fd.get("uploadId")) : undefined;
    const json = fd.get("json") ? JSON.parse(String(fd.get("json"))) : undefined;
    const issues = fd.get("issues") ? JSON.parse(String(fd.get("issues"))) : undefined;
    const ocrContext = fd.get("ocrContext") ? JSON.parse(String(fd.get("ocrContext"))) : undefined;
    const vectorTextHints = fd.get("vectorTextHints") ? JSON.parse(String(fd.get("vectorTextHints"))) : undefined;
    const labels = fd.get("labels") ? JSON.parse(String(fd.get("labels"))) : [];
    const includeMarks = fd.get("includeMarks") === "true" || fd.get("includeMarks") === "1";
    const streamProgress = fd.get("streamProgress") === "true" || fd.get("streamProgress") === "1";

    const files = fd.getAll("image").filter((f) => f && typeof f !== "string" && typeof f.arrayBuffer === "function");
    let wireBytes = 0;
    const images = [];
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      const buf = Buffer.from(await f.arrayBuffer());
      wireBytes += buf.length;
      images.push({
        label: String(labels[i] || f.name || (i === 0 ? "FULL SHEET" : `TILE ${i}`)),
        mediaType: f.type || "image/jpeg",
        data: buf.toString("base64"),
      });
    }
    return {
      body: { projectId, mode, pass, passes, model, provider, repairModel, repairProvider, secondModel, secondProvider, uploadId, json, issues, ocrContext, vectorTextHints, includeMarks, streamProgress, images },
      transport: "multipart",
      wireBytes,
    };
  }

  const body = await req.json();
  return { body, transport: "json", wireBytes: null };
}

function wantsProgressStream(req, body) {
  const accept = String(req.headers.get("accept") || "").toLowerCase();
  if (accept.includes("text/event-stream")) return true;
  if (body?.streamProgress === true || body?.streamProgress === 1 || body?.streamProgress === "1" || body?.streamProgress === "true") return true;
  try {
    const sp = new URL(req.url).searchParams.get("streamProgress");
    if (sp === "1" || sp === "true") return true;
  } catch { /* ignore */ }
  return false;
}

function formatVectorHints(hints, zone = "all") {
  const items = Array.isArray(hints?.items) ? hints.items : (Array.isArray(hints) ? hints : []);
  if (!items.length) return "";
  const filtered = items.filter((it) => {
    const x = Number(it?.x ?? 0.5);
    const y = Number(it?.y ?? 0.5);
    if (zone === "bom_title") return x >= 0.56 || y >= 0.74;
    if (zone === "drawing") return x <= 0.74 && y <= 0.86;
    return true;
  }).slice(0, 450);
  if (!filtered.length) return "";
  const lines = filtered.map((it) => `(${Number(it.x).toFixed(2)},${Number(it.y).toFixed(2)}) ${String(it.text).slice(0, 120)}`);
  return `CAD PDF VECTOR_TEXT_HINTS (exact text & normalized x,y — authoritative numeric reference):\n${lines.join("\n")}`;
}

function selectImagesForStage(list, stage) {
  if (!Array.isArray(list) || list.length <= 2) return list;
  const full = list.filter((im) => /FULL\s*SHEET/i.test(im.label || ""));
  const bomTitle = list.filter((im) => /BOM|TITLE\s*BLOCK/i.test(im.label || ""));
  const drawing = list.filter((im) => /DRAWING/i.test(im.label || ""));
  if (stage === "bom" && bomTitle.length) return [...bomTitle, ...full];
  if (stage === "drawing" && drawing.length) return [...drawing, ...full];
  return list;
}

async function executeOnePass({
  db, user, projectId, router, iranRouter, projectAi, list, passName, modelName, providerName, json, issues, ocrContext, extraContextText = null,
}) {
  const started = Date.now();
  let reviewContext = null;
  if (passName === "ocr_review") {
    try { reviewContext = ocrReviewContext(ocrContext); }
    catch {
      return { ok: false, status: 400, payload: { code: "INVALID_OCR_CONTEXT", error: "دادهٔ OCR نامعتبر است." } };
    }
  }
  const cfg = PASSES[passName] || PASSES.meta;
  const label = passName || "meta";

  const limit = monthlyLimit();
  if (limit != null) {
    const spent = await withProject(db, projectId, () => monthTokens(db, { projectId }));
    if (spent >= limit) {
      return {
        ok: false,
        status: 429,
        payload: {
          error: `سهمیهٔ توکن این ماه پروژه تمام شده است (${spent.toLocaleString("en-US")} از ${limit.toLocaleString("en-US")}). مدیر سامانه می‌تواند LLM_MONTHLY_TOKENS را بیشتر کند.`,
          code: "LLM_MONTHLY_LIMIT",
        },
      };
    }
  }

  const extraText = extraContextText
    ? extraContextText
    : passName === "repair" || passName === "stage3_repair"
      ? `CURRENT EXTRACTION:\n${JSON.stringify(json)}\n\nRECONCILIATION MISMATCHES / FAILED CHECKS:\n` +
        (issues || []).map((i) => `- ${i}`).join("\n")
      : passName === "ocr_review"
        ? `OCR CANDIDATES (unverified):\n${JSON.stringify(reviewContext)}`
        : null;

  // Decide whether to route through the project's Iran Dual-Router (AvalAI / Air-Gapped Local vLLM)
  // vs a legacy explicit provider (anthropic / gemini / openai-compatible).
  const rt = projectAi?.runtime || null;
  const prof = projectAi?.profile || null;
  const hasProjectAvalai = Boolean(rt?.avalaiApiKey) && prof?.routing_mode !== ROUTING_MODES.AIR_GAPPED_VLLM_ONLY;
  const hasProjectVllm = Boolean(rt?.vllmBaseUrl);
  const projectRouterConfigured = Boolean(
    iranRouter && prof && (
      (prof.routing_mode === ROUTING_MODES.HYBRID_ONLINE_AVALAI && (hasProjectAvalai || hasProjectVllm)) ||
      (prof.routing_mode === ROUTING_MODES.AIR_GAPPED_VLLM_ONLY && hasProjectVllm) ||
      prof.routing_mode === ROUTING_MODES.NO_MODEL_LOCAL_ONLY
    ),
  );

  const explicitLegacyProvider = providerName && ["anthropic", "gemini", "openai-compatible"].includes(providerName);
  const legacyClient = router.clientFor(modelName);
  const useProjectRouter = projectRouterConfigured && !explicitLegacyProvider && (
    providerName === "avalai" ||
    providerName === "local_vllm" ||
    !modelName ||
    !legacyClient.configured
  );

  let out;
  let providerId;
  let viaTag = null;
  let redactionInfo = { titleBlockRedacted: false, redactedSha256: null, maskedTileCount: 0 };

  if (useProjectRouter) {
    const providerPreference = providerName === "local_vllm" || prof.routing_mode === ROUTING_MODES.AIR_GAPPED_VLLM_ONLY
      ? "local_vllm"
      : (providerName === "avalai" ? "avalai" : null);

    const isExternalTarget = providerPreference !== "local_vllm" && prof.routing_mode !== ROUTING_MODES.AIR_GAPPED_VLLM_ONLY && hasProjectAvalai;
    const defaultModelForPass = providerPreference === "local_vllm"
      ? (passName === "repair" ? (rt.vllmModelT4 || rt.vllmModelT3) : rt.vllmModelT3)
      : (passName === "repair" ? (rt.avalaiModelT4Secondary || rt.avalaiModelT3) : rt.avalaiModelT3);
    const effectiveModel = modelName || defaultModelForPass;

    // Server-side Logo-Only / Title-Block Redaction Shield when sending to external AvalAI
    let outboundImages = list;
    if (isExternalTarget && prof.redact_title_block) {
      const redacted = await redactOutboundImagesForExternalApi(list, {
        redactTitleBlock: true,
        logoOnly: prof.redact_logo_only !== false,
        widthPct: prof.title_block_width_pct ?? 28,
        heightPct: prof.title_block_height_pct ?? 22,
      });
      outboundImages = redacted.images;
      redactionInfo = {
        titleBlockRedacted: redacted.titleBlockRedacted,
        redactedSha256: redacted.redactedSha256,
        maskedTileCount: redacted.maskedTileCount,
      };
    }

    const accountProject = async (fields) => {
      const usageObj = fields.usage || {};
      const inputTokens = Number(usageObj.input_tokens || 0);
      const outputTokens = Number(usageObj.output_tokens || 0);
      const cachedTokens = Number(usageObj.cached_tokens || 0);
      const estCost = Number(usageObj.estimatedCostUsd || 0);
      const auditProvider = fields.provider || (isExternalTarget ? "avalai" : "local_vllm");
      await withProject(db, projectId, async () => {
        await recordUsage(db, {
          projectId, userId: user?.id, provider: auditProvider, via: "iran-router",
          model: fields.model || effectiveModel, pass: label, ms: Date.now() - started,
          ok: fields.ok, usage: usageObj, stopReason: fields.stopReason, errorCode: fields.errorCode,
        });
        await recordAiExtractionAudit(db, {
          projectId,
          tier: passName === "repair" ? "T4" : "T3",
          provider: auditProvider,
          model: fields.model || effectiveModel,
          roiCount: outboundImages.length,
          titleBlockRedacted: redactionInfo.titleBlockRedacted,
          redactedSha256: redactionInfo.redactedSha256,
          inputTokens,
          outputTokens,
          cachedTokens,
          estimatedCostUsd: estCost,
          failoverReason: fields.failoverReason || null,
          status: !fields.ok ? "error" : (fields.failoverReason ? "failover" : "ok"),
          meta: { pass: label, route: "/api/extract", maskedTileCount: redactionInfo.maskedTileCount },
          userId: user?.id || null,
        });
      }).catch((e) => console.error("project ai audit not recorded:", e.message));
    };

    const stageReasoningOverride = passName === "stage1_bom"
      ? (prof?.reasoning_effort === "none" ? "none" : "low")
      : (passName === "stage2_geometry" || passName === "stage3_repair")
        ? (prof?.quality_profile === "MAX_ACCURACY"
            ? (prof?.reasoning_effort === "high" ? "high" : "medium")
            : (cfg.reasoningEffort || null))
        : null;

    try {
      out = await iranRouter.completeVision({
        model: effectiveModel,
        maxTokens: cfg.maxTokens,
        temperature: 0,
        images: outboundImages,
        prompt: cfg.prompt,
        extraText,
        background: false,
        providerPreference,
        passName: label,
        reasoningEffortOverride: stageReasoningOverride,
      });
      recordProjectBreakerState(projectId, iranRouter.getState());
      providerId = out.provider;
      viaTag = "iran-router";
    } catch (e) {
      recordProjectBreakerState(projectId, iranRouter.getState());
      await accountProject({ ok: false, errorCode: e.code || "LLM_ERROR", model: e.model || effectiveModel });
      return { ok: false, status: e.status || 502, payload: { error: hint(e), code: e.code || "LLM_ERROR" } };
    }

    let review = null;
    if (passName === "ocr_review" && out.text.trim() && out.stopReason !== "max_tokens") {
      try { review = checkedOcrReview(JSON.parse(cleanJsonText(out.text))); } catch { /* ignore */ }
    }
    const cleaned0 = passName === "ocr_review" ? review : out.text.trim() ? parseLoose(cleanJsonText(out.text)) : null;
    await accountProject({
      ok: !!cleaned0,
      provider: out.provider,
      usage: out.usage,
      model: out.model,
      stopReason: out.stopReason,
      failoverReason: out.failoverReason,
      errorCode: cleaned0 ? null : out.text.trim() ? "LLM_BAD_JSON" : "LLM_EMPTY",
    });

    if (passName === "ocr_review" && !review) {
      return {
        ok: false,
        status: 502,
        payload: { code: "OCR_REVIEW_INVALID", error: "پاسخ مدل ناقص یا نامعتبر است؛ نتیجهٔ OCR بدون تغییر باقی ماند." },
      };
    }
    if (!out.text.trim()) {
      return {
        ok: false,
        status: 502,
        payload: { error: `پاس «${label}»: مدل هیچ متنی برنگرداند (stop_reason: ${out.stopReason || "نامشخص"}).` },
      };
    }
    const cleaned = cleanJsonText(out.text);
    const parsed = parseLoose(cleaned);
    if (!parsed) {
      return {
        ok: false,
        status: 502,
        payload: {
          error: `پاس «${label}»: خروجی مدل JSON معتبری نبود` +
            (out.stopReason === "max_tokens"
              ? " و به سقف توکن خورد (بریده شد)."
              : `. stop_reason: ${out.stopReason || "نامشخص"}.`),
          raw: cleaned.slice(0, 800),
          stopReason: out.stopReason,
        },
      };
    }
    return {
      ok: true,
      status: 200,
      payload: {
        data: passName === "ocr_review" ? review : parsed,
        usage: Object.keys(out.usage || {}).length ? out.usage : null,
        model: out.model,
        provider: providerId,
        via: viaTag,
        titleBlockRedacted: redactionInfo.titleBlockRedacted,
        redactedSha256: redactionInfo.redactedSha256,
        failoverReason: out.failoverReason || null,
        ms: Date.now() - started,
        pass: label,
        stopReason: out.stopReason,
        truncated: out.stopReason === "max_tokens",
      },
    };
  }

  // Legacy provider path (explicit Anthropic/Gemini/OpenAI-compatible or projects without /project#piping-ai vault)
  const client = legacyClient;
  if (!client.configured) {
    return {
      ok: false,
      status: 400,
      payload: {
        error: client.id === "anthropic"
          ? "Anthropic روی سرور تنظیم نشده: کلید AvalAI/Local vLLM را در /project#piping-ai ثبت کنید یا ANTHROPIC_API_KEY را در Environment Variables بگذارید."
          : client.id === "gemini"
            ? "Gemini تنظیم نشده: GEMINI_RELAY_TOKEN یا GEMINI_API_KEY را روی سرور بگذارید."
            : "سرویس سازگار با OpenAI تنظیم نشده: آدرس و کلید را در تنظیمات پایپینگ و AI (/project#piping-ai) ثبت کنید، یا LLM_BASE_URL را در Environment Variables بگذارید.",
        code: "LLM_NOT_CONFIGURED",
      },
    };
  }

  const account = (fields) => withProject(db, projectId, () => recordUsage(db, {
    projectId, userId: user?.id, provider: client.id, via: client.via || null,
    model: fields.model || modelName || client.defaultModel, pass: label, ms: Date.now() - started, ...fields,
  })).catch((e) => console.error("llm usage not recorded:", e.message));

  try {
    out = await client.complete({
      model: modelName, maxTokens: cfg.maxTokens, temperature: 0,
      images: list, prompt: cfg.prompt, extraText,
    });
  } catch (e) {
    await account({ ok: false, errorCode: e.code || "LLM_ERROR", model: e.model });
    return { ok: false, status: e.status || 502, payload: { error: hint(e), code: e.code || "LLM_ERROR" } };
  }

  let review = null;
  if (passName === "ocr_review" && out.text.trim() && out.stopReason !== "max_tokens") {
    try { review = checkedOcrReview(JSON.parse(cleanJsonText(out.text))); } catch { /* partial or invalid JSON is not a review */ }
  }
  const cleaned0 = passName === "ocr_review" ? review : out.text.trim() ? parseLoose(cleanJsonText(out.text)) : null;
  await account({
    ok: !!cleaned0, usage: out.usage, model: out.model, stopReason: out.stopReason,
    errorCode: cleaned0 ? null : out.text.trim() ? "LLM_BAD_JSON" : "LLM_EMPTY",
  });

  if (passName === "ocr_review" && !review) {
    return {
      ok: false,
      status: 502,
      payload: { code: "OCR_REVIEW_INVALID", error: "پاسخ مدل ناقص یا نامعتبر است؛ نتیجهٔ OCR بدون تغییر باقی ماند." },
    };
  }

  if (!out.text.trim()) {
    return {
      ok: false,
      status: 502,
      payload: { error: `پاس «${label}»: مدل هیچ متنی برنگرداند (stop_reason: ${out.stopReason || "نامشخص"}).` },
    };
  }

  const cleaned = cleanJsonText(out.text);
  const parsed = parseLoose(cleaned);
  if (!parsed) {
    return {
      ok: false,
      status: 502,
      payload: {
        error: `پاس «${label}»: خروجی مدل JSON معتبری نبود` +
          (out.stopReason === "max_tokens"
            ? " و به سقف توکن خورد (بریده شد)."
            : `. stop_reason: ${out.stopReason || "نامشخص"}.`),
        raw: cleaned.slice(0, 800),
        stopReason: out.stopReason,
      },
    };
  }

  return {
    ok: true,
    status: 200,
    payload: {
      data: passName === "ocr_review" ? review : parsed,
      usage: Object.keys(out.usage || {}).length ? out.usage : null,
      model: out.model,
      provider: client.id,
      ms: Date.now() - started,
      pass: label,
      stopReason: out.stopReason,
      truncated: out.stopReason === "max_tokens",
    },
  };
}

/**
 * Single-pass OR server-side parallel multi-pass extraction over ONE uploaded image set.
 *
 * Supports:
 *   - `multipart/form-data` binary tile upload (preferred — eliminates Base64 +33% bloat
 *     and eliminates uploading the same 1.76 MB payload 4-6 times simultaneously)
 *   - `passes: ["meta", "nodes", "welds", "sheetmarks"]` + optional `secondModel`
 *     executed in parallel on the server over the single uploaded image set
 *   - `uploadId` reuse for follow-up passes (e.g. `repair`) with 0 bytes re-upload
 *   - Legacy JSON `{ pass, images, projectId }` preserved 100% for backwards compatibility
 */
export async function POST(req) {
  const started = Date.now();
  try {
    let body, transport, wireBytes;
    try {
      ({ body, transport, wireBytes } = await parseExtractRequest(req));
    } catch {
      try { await authenticate(req); } catch (e) { return errorResponse(e); }
      return Response.json(
        { error: "بدنهٔ درخواست خوانده نشد. قالب و حجم درخواست را بررسی کنید." },
        { status: 413 });
    }

    const { images, imageBase64, mediaType, mode, model, provider, repairModel, repairProvider, secondModel, secondProvider, pass, passes, uploadId, json, issues, projectId, ocrContext, vectorTextHints, includeMarks } = body || {};

    let db, user, membership;
    try {
      ({ db, user, membership } = await authenticate(req, { projectId: projectId || undefined }));
    } catch (e) {
      return errorResponse(e);
    }
    if (!projectId) return Response.json({ error: "projectId لازم است: مصرف مدل به حساب پروژه نوشته می‌شود." }, { status: 400 });
    if (!membership) return Response.json({ error: "not found" }, { status: 404 });
    try { assertCan(membership, ACTIONS.RUN_EXTRACTION); } catch (e) { return errorResponse(e); }

    let list = Array.isArray(images) && images.length
      ? images
      : imageBase64
        ? [{ label: "FULL SHEET", data: imageBase64, mediaType: mediaType || "image/jpeg" }]
        : [];
    let resolvedUploadId = uploadId || null;

    if (!list.length && uploadId) {
      const cached = loadUpload(uploadId, { projectId, userId: user?.id });
      if (!cached) {
        return Response.json(
          { error: "تصویر ذخیره‌شدهٔ موقت منقضی شده است؛ لطفاً نقشه را دوباره ارسال کنید.", code: "UPLOAD_EXPIRED" },
          { status: 410 });
      }
      list = cached.images;
    }

    if (!list.length) return Response.json({ error: "تصویری دریافت نشد." }, { status: 400 });

    const bytes = list.reduce((a, i) => a + (i.data ? i.data.length : 0), 0);
    if (bytes > MAX_IMAGE_BYTES) {
      return Response.json(
        { error: `حجم ارسالی ${(bytes / 1e6).toFixed(1)} MB و از سقف درخواست استخراج بیشتر است.` },
        { status: 413 });
    }

    if (!resolvedUploadId) {
      resolvedUploadId = storeUpload({ projectId, userId: user?.id, images: list, bytes });
    }

    const { endpoints, projectAi } = await withProject(db, projectId, async () => {
      const [epRes, aiRes] = await Promise.all([
        resolveEndpoints(db, { projectId }),
        resolveRuntimeAiRouterConfig(db, { projectId }),
      ]);
      return { endpoints: epRes.endpoints, projectAi: aiRes };
    });
    const router = createLlmRouter({ endpoints });
    const iranRouter = createIranDualRouter(projectAi.runtime);
    const streamEnabled = wantsProgressStream(req, body);

    const runQuality3Stage = async (emit = () => {}) => {
      const bomImages = selectImagesForStage(list, "bom");
      const drawingImages = selectImagesForStage(list, "drawing");
      const bomHints = formatVectorHints(vectorTextHints, "bom_title");
      const drawingHints = formatVectorHints(vectorTextHints, "drawing");

      // STAGE 1: Exact Title Block + Complete BOM Extraction (fast low reasoning, 4096 tokens)
      emit({
        type: "stage1_start",
        stage: "stage1_bom",
        imageCount: bomImages.length,
        message: "مرحله ۱/۳: در حال استخراج جدول BOM و تایتل‌بلاک…",
        elapsedMs: Date.now() - started,
      });
      const stage1 = await executeOnePass({
        db, user, projectId, router, iranRouter, projectAi,
        list: bomImages,
        passName: "stage1_bom",
        modelName: model,
        providerName: provider,
        extraContextText: bomHints || null,
      });
      if (!stage1.ok) {
        return {
          ok: false,
          status: stage1.status || 502,
          payload: { ...stage1.payload, uploadId: resolvedUploadId, stage: "stage1_bom" },
        };
      }

      const bomData = stage1.payload.data || {};
      const matFamily = detectLineMaterialFamily(bomData.meta, bomData.bom);
      const lineNo = bomData.meta?.lineNo || bomData.meta?.drawingNo || "";
      emit({
        type: "stage1_done",
        stage: "stage1_bom",
        bomCount: Array.isArray(bomData.bom) ? bomData.bom.length : 0,
        lineNo,
        drawingNo: bomData.meta?.drawingNo || "",
        materialFamily: matFamily.family,
        model: stage1.payload.model,
        provider: stage1.payload.provider,
        ms: stage1.payload.ms,
        elapsedMs: Date.now() - started,
      });

      // STAGE 2: BOM-Constrained Geometry & Topology Pass (locked to Stage 1 BOM + drawing high-res crops)
      const stage2Context = [
        `STAGE 1 AUTHORITATIVE BOM TABLE (${(bomData.bom || []).length} items — EVERY fitting MUST be mapped with its exact "bomItemNo"/"pt"):`,
        JSON.stringify({ meta: bomData.meta || {}, bom: bomData.bom || [], cutLengths: bomData.cutLengths || [] }),
        matFamily.isNonMetallic ? `DETECTED NON-METALLIC LINE: ${matFamily.family} (${matFamily.defaultJointKind}) — do NOT treat joints as carbon-steel butt welds.` : "",
        drawingHints,
      ].filter(Boolean).join("\n\n");

      emit({
        type: "stage2_start",
        stage: "stage2_geometry",
        imageCount: drawingImages.length,
        bomCount: Array.isArray(bomData.bom) ? bomData.bom.length : 0,
        lineNo,
        message: "مرحله ۲/۳: در حال استخراج توپولوژی و سرجوش‌گذاری قفل‌شده به BOM…",
        elapsedMs: Date.now() - started,
      });

      const stage2Tasks = [
        executeOnePass({
          db, user, projectId, router, iranRouter, projectAi,
          list: drawingImages,
          passName: "stage2_geometry",
          modelName: model,
          providerName: provider,
          extraContextText: stage2Context,
        }),
      ];
      if (includeMarks) {
        stage2Tasks.push(
          executeOnePass({ db, user, projectId, router, iranRouter, projectAi, list: drawingImages, passName: "welds", modelName: model, providerName: provider }),
          executeOnePass({ db, user, projectId, router, iranRouter, projectAi, list: drawingImages, passName: "sheetmarks", modelName: model, providerName: provider }),
        );
      }
      if (secondModel) {
        stage2Tasks.push(
          executeOnePass({ db, user, projectId, router, iranRouter, projectAi, list: drawingImages, passName: "stage2_geometry", modelName: secondModel, providerName: secondProvider, extraContextText: stage2Context }),
        );
      }

      const [stage2, weldsRes, sheetmarksRes, secondGeomRes] = await Promise.all(stage2Tasks);
      if (!stage2.ok) {
        // Still return Stage 1 BOM so engineer doesn't lose work
        return {
          ok: true,
          status: 200,
          payload: {
            uploadId: resolvedUploadId,
            mode: "quality_3stage",
            partial: true,
            data: { ...bomData, nodes: [], edges: [] },
            error: stage2.payload?.error || "مرحله ۲ (استخراج توپولوژی لوله) ناموفق بود.",
            stages: { bom: stage1.payload, geometry: stage2.payload },
            transport,
            uploadBytes: wireBytes ?? bytes,
            ms: Date.now() - started,
          },
        };
      }

      let merged = mergePasses(stage1.payload, stage2.payload);
      sanitize(merged);
      let currentModel = buildModel(merged, { strictBom: true });
      let currentRec = buildReconciliationReport(merged, currentModel);

      emit({
        type: "stage2_done",
        stage: "stage2_geometry",
        nodeCount: Array.isArray(merged.nodes) ? merged.nodes.length : 0,
        edgeCount: Array.isArray(merged.edges) ? merged.edges.length : 0,
        weldCount: currentModel?.register?.length || currentRec?.summary?.weldCount || 0,
        model: stage2.payload.model,
        provider: stage2.payload.provider,
        ms: stage2.payload.ms,
        elapsedMs: Date.now() - started,
      });

      emit({
        type: "reconcile_done",
        stage: "reconcile",
        allPassed: Boolean(currentRec.allPassed),
        needsAutoRepair: Boolean(currentRec.needsAutoRepair),
        mismatchCount: (currentRec.repairFeedbackLines || []).length,
        weldCount: currentRec?.summary?.weldCount || 0,
        gates: currentRec.gates || [],
        elapsedMs: Date.now() - started,
      });

      // STAGE 3: Deterministic 4-Gate Mathematical Check + Server-Side Auto-Repair Loop (up to 2 rounds)
      const maxRounds = Math.max(0, Math.min(3, Number(projectAi?.runtime?.autoRepairRounds ?? 2)));
      const repairHistory = [];

      for (let round = 1; round <= maxRounds && currentRec.needsAutoRepair; round++) {
        const roundEvent = `repair_round_${round}`;
        emit({
          type: roundEvent,
          stage: roundEvent,
          round,
          maxRounds,
          phase: "start",
          mismatchCount: (currentRec.repairFeedbackLines || []).length,
          message: `مرحله ۳/۳: اصلاح خودکار دور ${round} از ${maxRounds}…`,
          elapsedMs: Date.now() - started,
        });

        const repairContext = [
          `AUTO-REPAIR ROUND ${round}/${maxRounds}`,
          `STAGE 1 AUTHORITATIVE BOM:\n${JSON.stringify(merged.bom || [])}`,
          `CURRENT EXTRACTION TO FIX:\n${JSON.stringify({ meta: merged.meta, nodes: merged.nodes, edges: merged.edges, cutLengths: merged.cutLengths })}`,
          `RECONCILIATION MISMATCHES (MUST FIX EVERY ITEM):\n${currentRec.repairFeedbackLines.map((l) => `- ${l}`).join("\n")}`,
          drawingHints,
        ].filter(Boolean).join("\n\n");

        const repRes = await executeOnePass({
          db, user, projectId, router, iranRouter, projectAi,
          list: [...drawingImages, ...bomImages.filter((im) => /BOM/i.test(im.label || ""))],
          passName: "stage3_repair",
          modelName: repairModel || model,
          providerName: repairProvider || provider,
          extraContextText: repairContext,
        });

        if (!repRes.ok) {
          repairHistory.push({ round, accepted: false, reason: repRes.payload?.error || "auto-repair call failed" });
          emit({
            type: roundEvent,
            stage: roundEvent,
            round,
            maxRounds,
            phase: "done",
            accepted: false,
            reason: repRes.payload?.error || "auto-repair call failed",
            elapsedMs: Date.now() - started,
          });
          break;
        }

        const candidate = {
          ...merged,
          ...repRes.payload.data,
          // Keep authoritative Stage 1 BOM if repair omitted it
          bom: Array.isArray(repRes.payload.data?.bom) && repRes.payload.data.bom.length ? repRes.payload.data.bom : merged.bom,
          meta: { ...(merged.meta || {}), ...(repRes.payload.data?.meta || {}) },
        };
        sanitize(candidate);
        const candModel = buildModel(candidate, { strictBom: true });
        const candRec = buildReconciliationReport(candidate, candModel);
        const verdict = acceptQualityRepair(currentModel, candModel, merged, candidate, currentRec, candRec);

        const entry = {
          round,
          accepted: verdict.accept,
          reason: verdict.why || "مغایرت‌های BOM/هندسه برطرف یا کاهش یافت",
          notes: repRes.payload.data?.repairNotes || [],
          beforeMismatchCount: currentRec.repairFeedbackLines.length,
          afterMismatchCount: candRec.repairFeedbackLines.length,
          model: repRes.payload.model,
        };
        repairHistory.push(entry);

        if (verdict.accept) {
          merged = candidate;
          currentModel = candModel;
          currentRec = candRec;
        }

        emit({
          type: roundEvent,
          stage: roundEvent,
          round,
          maxRounds,
          phase: "done",
          accepted: entry.accepted,
          reason: entry.reason,
          beforeMismatchCount: entry.beforeMismatchCount,
          afterMismatchCount: entry.afterMismatchCount,
          weldCount: currentRec?.summary?.weldCount || 0,
          allPassed: Boolean(currentRec.allPassed),
          model: entry.model,
          elapsedMs: Date.now() - started,
        });

        if (!verdict.accept) break;
      }

      return {
        ok: true,
        status: 200,
        payload: {
          uploadId: resolvedUploadId,
          mode: "quality_3stage",
          data: merged,
          reconciliation: currentRec,
          reconciliationReport: currentRec,
          repairRounds: repairHistory,
          vectorTextHintsCount: Array.isArray(vectorTextHints?.items) ? vectorTextHints.items.length : 0,
          stages: {
            bom: { ok: true, model: stage1.payload.model, provider: stage1.payload.provider, ms: stage1.payload.ms, usage: stage1.payload.usage },
            geometry: { ok: true, model: stage2.payload.model, provider: stage2.payload.provider, ms: stage2.payload.ms, usage: stage2.payload.usage },
            welds: weldsRes?.ok ? weldsRes.payload : null,
            sheetmarks: sheetmarksRes?.ok ? sheetmarksRes.payload : null,
            secondGeometry: secondGeomRes?.ok ? secondGeomRes.payload : null,
          },
          transport,
          uploadBytes: wireBytes ?? bytes,
          ms: Date.now() - started,
        },
      };
    };

    // ── Quality-First 3-Stage BOM-Locked Pipeline (`mode === "quality_3stage"`) ──
    if (mode === "quality_3stage") {
      if (streamEnabled) {
        const enc = new TextEncoder();
        const heartbeatMs = Math.max(50, Math.min(30_000, Number(process.env.EXTRACT_SSE_HEARTBEAT_MS) || 10_000));
        const stream = new ReadableStream({
          async start(controller) {
            let closed = false;
            let currentStage = "init";
            const sendEvent = (ev) => {
              if (closed) return;
              const eventName = ev?.type || "message";
              if (eventName !== "heartbeat") currentStage = eventName;
              try {
                controller.enqueue(enc.encode(`event: ${eventName}\ndata: ${JSON.stringify(ev)}\n\n`));
              } catch {
                closed = true;
              }
            };

            const hbTimer = setInterval(() => {
              sendEvent({
                type: "heartbeat",
                stage: currentStage,
                elapsedMs: Date.now() - started,
                ts: Date.now(),
              });
            }, heartbeatMs);

            try {
              const outcome = await runQuality3Stage(sendEvent);
              if (!outcome.ok) {
                sendEvent({
                  type: "error",
                  status: outcome.status || 502,
                  stage: outcome.payload?.stage || currentStage,
                  error: outcome.payload?.error || "خطا در استخراج نقشه.",
                  code: outcome.payload?.code || "EXTRACT_FAILED",
                  payload: outcome.payload,
                  elapsedMs: Date.now() - started,
                });
              } else {
                sendEvent({
                  type: "final_result",
                  result: outcome.payload,
                  reconciliationReport: outcome.payload.reconciliationReport || outcome.payload.reconciliation || null,
                  elapsedMs: Date.now() - started,
                });
              }
            } catch (err) {
              sendEvent({
                type: "error",
                status: 500,
                stage: currentStage,
                error: "خطای داخلی: " + String(err?.message || err),
                code: "INTERNAL_ERROR",
                elapsedMs: Date.now() - started,
              });
            } finally {
              clearInterval(hbTimer);
              if (!closed) {
                closed = true;
                try { controller.close(); } catch { /* ignore */ }
              }
            }
          },
        });

        return new Response(stream, {
          status: 200,
          headers: {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            Connection: "keep-alive",
            "X-Accel-Buffering": "no",
          },
        });
      }

      const outcome = await runQuality3Stage();
      return Response.json(outcome.payload, { status: outcome.status });
    }

    // Multi-pass server-side fan-out (legacy bundle): client uploads ONCE, server runs all passes concurrently.
    const passList = Array.isArray(passes) && passes.length
      ? passes.map((p) => String(p)).filter((p) => p in PASSES)
      : null;

    if (passList && passList.length) {
      const jobs = passList.map((p) => ({ key: p, passName: p, modelName: model, providerName: provider }));
      if (secondModel) {
        jobs.push({ key: "nodes2", passName: "nodes", modelName: secondModel, providerName: secondProvider });
        jobs.push({ key: "meta2", passName: "meta", modelName: secondModel, providerName: secondProvider });
      }

      const settled = await Promise.all(
        jobs.map(async (job) => {
          const res = await executeOnePass({
            db, user, projectId, router, iranRouter, projectAi, list,
            passName: job.passName, modelName: job.modelName, providerName: job.providerName, json, issues, ocrContext,
          });
          return [job.key, res];
        }),
      );

      const results = {};
      let anyOk = false;
      let firstError = null;
      for (const [k, res] of settled) {
        if (res.ok) {
          anyOk = true;
          results[k] = { ok: true, ...res.payload };
        } else {
          if (!firstError) firstError = res;
          results[k] = { ok: false, status: res.status, ...res.payload };
        }
      }

      if (!anyOk && firstError) {
        return Response.json(
          { ...firstError.payload, uploadId: resolvedUploadId, results },
          { status: firstError.status || 502 },
        );
      }

      return Response.json({
        uploadId: resolvedUploadId,
        results,
        transport,
        uploadBytes: wireBytes ?? bytes,
        ms: Date.now() - started,
      });
    }

    // Single pass (legacy JSON OR single multipart pass OR `uploadId` repair pass)
    const one = await executeOnePass({
      db, user, projectId, router, iranRouter, projectAi, list,
      passName: pass || "meta", modelName: model, providerName: provider, json, issues, ocrContext,
    });
    if (!one.ok) {
      return Response.json(one.payload, { status: one.status || 502 });
    }
    return Response.json({ ...one.payload, uploadId: resolvedUploadId });
  } catch (err) {
    return Response.json(
      { error: "خطای داخلی: " + String(err?.message || err) },
      { status: 500 });
  }
}

/** Turn an upstream failure into something a site engineer can act on. */
function hint(e) {
  if (e.code === "LLM_NOT_CONFIGURED") return e.message;
  const s = e.upstreamStatus;
  if (s === 401 || s === 403) return e.message + " — کلید API نامعتبر است.";
  if (s === 429) return e.message + " — محدودیت نرخ؛ کمی بعد دوباره تلاش کنید.";
  if (/model/i.test(e.raw || "")) return e.message + ` — نام مدل «${e.model}» پذیرفته نشد.`;
  return e.message;
}
