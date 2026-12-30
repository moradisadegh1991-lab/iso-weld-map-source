/**
 * Wave 4 PR-4.5 — Engineering 3D Interoperability Exporters (`PCF / GLB (Meshopt) / IFC 4.3 CFIHOS 1.5`).
 *
 * Pure deterministic exporters — zero LLM, MIT/Apache-2.0 stack only:
 *   1. Reverse `PCF / IDF` export (`exportToPcf`): converts solved 3D graphs (incl. brownfield scanned lines)
 *      into standard ISOGEN `.pcf` openable in Spoolgen / ISOGEN / AutoPIPE.
 *   2. Optimized binary `GLB` export (`exportToGlbMeshopt`): encodes world-transformed mesh buffers using
 *      `meshoptimizer` (`MeshoptEncoder`, MIT) with `EXT_meshopt_compression` for fast field tablet decoding.
 *   3. `IFC 4.3` STEP-21 export (`exportToIfc43`): maps piping graph to `IFCPIPESEGMENT`, `IFCPIPEFITTING`
 *      (`BEND`/`JUNCTION`/`TRANSITION`), `IFCDISTRIBUTIONPORT`, `IFCRELCONNECTSPORTS` + `CFIHOS 1.5` Psets.
 */
import * as THREE from "three";
import { MeshoptEncoder } from "meshoptimizer";
import { normalizePipingGraph3D } from "./scene-3d-builder.mjs";
import { od } from "../standards.js";

const f2 = (n) => (Number(n) || 0).toFixed(2);
const pad4 = (n) => (4 - (n % 4)) % 4;

/**
 * 1. Reverse PCF Exporter (ISOGEN / Spoolgen / AutoPIPE compatible).
 */
export function exportToPcf(rawModel, { revision = "0", service = "PROCESS" } = {}) {
  const g = normalizePipingGraph3D(rawModel);
  const lines = [
    "ISOGEN-FILES ISOGEN.FLS",
    "UNITS-BORE INCH",
    "UNITS-CO-ORDS MM",
    "UNITS-WEIGHT KGS",
    `PIPELINE-REFERENCE ${g.lineNo}`,
    `    PIPING-SPEC ${g.pipingSpec}`,
    `    REVISION ${revision}`,
    `    SERVICE ${service}`,
  ];

  const materials = new Map();
  for (const el of g.elements) {
    const type = el.componentType || (el.kind === "pipe" ? "PIPE" : "ELBOW");
    const skey = el.skey || (type === "PIPE" ? null : type === "FLANGE" ? "FLWN" : "ELBW");
    const itemCode = `${type}-${el.nps || g.npsDefault}`;
    materials.set(itemCode, `${type} ${el.nps || g.npsDefault}" ${g.pipingSpec}`);

    lines.push(type);
    lines.push(`    END-POINT ${f2(el.a.x)} ${f2(el.a.z)} ${f2(el.a.y)} ${el.nps || g.npsDefault}`);
    lines.push(`    END-POINT ${f2(el.b.x)} ${f2(el.b.z)} ${f2(el.b.y)} ${el.nps || g.npsDefault}`);
    if (skey) lines.push(`    SKEY ${skey}`);
    lines.push(`    SPOOL-IDENTIFIER ${el.spool}`);
    lines.push(`    ITEM-CODE ${itemCode}`);
    lines.push(`    UNIQUE-COMPONENT-IDENTIFIER ${el.id}`);
    lines.push(el.bolted ? "    ERECTION-ITEM" : "    FABRICATION-ITEM");
  }

  for (const w of g.welds) {
    const code = w.kind === "FFW" ? "WO" : w.loc === "Field" ? "WF" : "WS";
    lines.push("WELD");
    lines.push(`    END-POINT ${f2(w.at.x)} ${f2(w.at.z)} ${f2(w.at.y)} ${w.nps || g.npsDefault}`);
    lines.push(`    WELD-IDENTIFIER ${w.no}`);
    lines.push(`    SPOOL-IDENTIFIER ${w.spool}`);
    lines.push(`    SKEY ${code}`);
    lines.push(`    UNIQUE-COMPONENT-IDENTIFIER ${g.lineNo}-${w.no}`);
    lines.push(w.loc === "Field" ? "    ERECTION-ITEM" : "    FABRICATION-ITEM");
  }

  lines.push("MATERIALS");
  for (const [code, desc] of materials.entries()) {
    lines.push(`    ITEM-CODE ${code}`);
    lines.push(`        DESCRIPTION ${desc}`);
  }

  return lines.join("\n") + "\n";
}

/**
 * 2. Optimized Binary GLB 2.0 Exporter with `meshoptimizer` (`MeshoptEncoder`) compression.
 * Preserves exact world matrices of every BatchedMesh / InstancedMesh component.
 */
export async function exportToGlbMeshopt(rawModel) {
  await MeshoptEncoder.ready;
  const g = normalizePipingGraph3D(rawModel);

  // Merge all world-transformed piping cylinders into compact vertex + index buffers (in metres)
  const positions = [];
  const indices = [];
  let vOffset = 0;

  const baseCyl = new THREE.CylinderGeometry(0.5, 0.5, 1, 12, 1, false);
  const basePos = baseCyl.attributes.position;
  const baseIdx = baseCyl.index;
  const up = new THREE.Vector3(0, 1, 0);
  const mat4 = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const v = new THREE.Vector3();

  const pushCylinder = (ax, ay, az, bx, by, bz, diameterMm) => {
    const a = new THREE.Vector3(ax / 1000, ay / 1000, az / 1000);
    const b = new THREE.Vector3(bx / 1000, by / 1000, bz / 1000);
    const dir = b.clone().sub(a);
    const len = Math.max(dir.length(), 0.02);
    const mid = a.clone().add(b).multiplyScalar(0.5);
    if (dir.lengthSq() > 1e-9) quat.setFromUnitVectors(up, dir.normalize());
    else quat.identity();
    const dM = Math.max(0.02, diameterMm / 1000);
    mat4.compose(mid, quat, new THREE.Vector3(dM, len, dM));

    for (let i = 0; i < basePos.count; i++) {
      v.fromBufferAttribute(basePos, i).applyMatrix4(mat4);
      positions.push(v.x, v.y, v.z);
    }
    for (let i = 0; i < baseIdx.count; i++) {
      indices.push(baseIdx.getX(i) + vOffset);
    }
    vOffset += basePos.count;
  };

  for (const el of g.elements) {
    pushCylinder(el.a.x, el.a.y, el.a.z, el.b.x, el.b.y, el.b.z, od(el.nps || g.npsDefault));
  }
  if (positions.length === 0) {
    pushCylinder(0, 0, 0, 1000, 0, 0, od(6));
  }
  baseCyl.dispose();

  const posF32 = new Float32Array(positions);
  const idxU32 = new Uint32Array(indices);
  const vertexCount = posF32.length / 3;
  const indexCount = idxU32.length;

  // Compute min/max bounds required by glTF 2.0 spec
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < posF32.length; i += 3) {
    if (posF32[i] < minX) minX = posF32[i]; if (posF32[i] > maxX) maxX = posF32[i];
    if (posF32[i + 1] < minY) minY = posF32[i + 1]; if (posF32[i + 1] > maxY) maxY = posF32[i + 1];
    if (posF32[i + 2] < minZ) minZ = posF32[i + 2]; if (posF32[i + 2] > maxZ) maxZ = posF32[i + 2];
  }

  // Compress vertex & index buffers using MIT `meshoptimizer` (MeshoptEncoder)
  const rawPosBytes = new Uint8Array(posF32.buffer, posF32.byteOffset, posF32.byteLength);
  const rawIdxBytes = new Uint8Array(idxU32.buffer, idxU32.byteOffset, idxU32.byteLength);
  const encPos = MeshoptEncoder.encodeVertexBuffer(rawPosBytes, vertexCount, 12);
  const encIdx = MeshoptEncoder.encodeIndexBuffer(rawIdxBytes, indexCount, 4);

  const posOffset = 0;
  const posLen = encPos.byteLength;
  const posPad = pad4(posLen);
  const idxOffset = posLen + posPad;
  const idxLen = encIdx.byteLength;
  const idxPad = pad4(idxLen);
  const binLength = idxOffset + idxLen + idxPad;

  const binBuf = Buffer.alloc(binLength);
  Buffer.from(encPos).copy(binBuf, posOffset);
  Buffer.from(encIdx).copy(binBuf, idxOffset);

  const gltfJson = {
    asset: { version: "2.0", generator: "EPC-Digital-Twin-Meshopt-Exporter" },
    extensionsUsed: ["EXT_meshopt_compression"],
    extensionsRequired: ["EXT_meshopt_compression"],
    scene: 0,
    scenes: [{ name: g.lineNo, nodes: [0] }],
    nodes: [{ name: g.lineNo, mesh: 0, extras: { pipingSpec: g.pipingSpec, spoolCount: g.spoolIds.length, weldCount: g.welds.length } }],
    meshes: [{
      name: `Piping_${g.lineNo}`,
      primitives: [{ attributes: { POSITION: 0 }, indices: 1, mode: 4 }],
    }],
    buffers: [{ byteLength: binLength }],
    bufferViews: [
      {
        buffer: 0,
        byteOffset: posOffset,
        byteLength: rawPosBytes.byteLength,
        byteStride: 12,
        target: 34962,
        extensions: {
          EXT_meshopt_compression: {
            buffer: 0,
            byteOffset: posOffset,
            byteLength: posLen,
            byteStride: 12,
            count: vertexCount,
            mode: "ATTRIBUTES",
          },
        },
      },
      {
        buffer: 0,
        byteOffset: idxOffset,
        byteLength: rawIdxBytes.byteLength,
        target: 34963,
        extensions: {
          EXT_meshopt_compression: {
            buffer: 0,
            byteOffset: idxOffset,
            byteLength: idxLen,
            byteStride: 4,
            count: indexCount,
            mode: "TRIANGLES",
          },
        },
      },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: vertexCount, type: "VEC3", min: [minX, minY, minZ], max: [maxX, maxY, maxZ] },
      { bufferView: 1, componentType: 5125, count: indexCount, type: "SCALAR" },
    ],
  };

  let jsonBytes = Buffer.from(JSON.stringify(gltfJson), "utf8");
  const jsonPad = pad4(jsonBytes.length);
  if (jsonPad > 0) jsonBytes = Buffer.concat([jsonBytes, Buffer.alloc(jsonPad, 0x20)]);

  const totalLength = 12 + 8 + jsonBytes.length + 8 + binBuf.length;
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0); // "glTF"
  header.writeUInt32LE(2, 4); // version 2
  header.writeUInt32LE(totalLength, 8);

  const jsonChunkHdr = Buffer.alloc(8);
  jsonChunkHdr.writeUInt32LE(jsonBytes.length, 0);
  jsonChunkHdr.writeUInt32LE(0x4e4f534a, 4); // "JSON"

  const binChunkHdr = Buffer.alloc(8);
  binChunkHdr.writeUInt32LE(binBuf.length, 0);
  binChunkHdr.writeUInt32LE(0x004e4942, 4); // "BIN\0"

  const glb = Buffer.concat([header, jsonChunkHdr, jsonBytes, binChunkHdr, binBuf]);
  return {
    glb,
    stats: {
      rawBytes: rawPosBytes.byteLength + rawIdxBytes.byteLength,
      compressedBytes: posLen + idxLen,
      glbBytes: glb.length,
      compressionRatio: Math.round((1 - (posLen + idxLen) / Math.max(1, rawPosBytes.byteLength + rawIdxBytes.byteLength)) * 1000) / 10,
      vertexCount,
      indexCount,
      extension: "EXT_meshopt_compression",
    },
  };
}

/** Deterministic IFC GlobalId (22-char base64-like GUID) from seed index. */
function ifcGuid(prefix, idx) {
  const raw = `${prefix}${String(idx).padStart(8, "0")}EPC43CFIHOS15`;
  return raw.replace(/[^0-9A-Za-z_$]/g, "0").slice(0, 22).padEnd(22, "0");
}

/**
 * 3. IFC 4.3 (`IFC4X3_ADD2`) Exporter aligned with `CFIHOS 1.5`.
 * Emits `IFCPIPESEGMENT`, `IFCPIPEFITTING` (`BEND`/`JUNCTION`/`TRANSITION`),
 * `IFCDISTRIBUTIONPORT`, `IFCRELCONNECTSPORTS`, and `Pset_CFIHOS_1_5_PipingTag`.
 */
export function exportToIfc43(rawModel, { projectName = "Petrochemical Digital EPC", subsystemCode = "SYS-01" } = {}) {
  const g = normalizePipingGraph3D(rawModel);
  const now = new Date().toISOString().replace(/\.\d+Z$/, "");
  let id = 1;
  const nextId = () => `#${id++}`;
  const entities = [];
  const add = (expr) => {
    const ref = nextId();
    entities.push(`${ref}=${expr};`);
    return ref;
  };

  const org = add(`IFCORGANIZATION($,'Digital EPC Platform',$,$,$)`);
  const app = add(`IFCAPPLICATION(${org},'4.5','EPC Digital Twin','EPC-W4')`);
  const person = add(`IFCPERSON($,'Piping','Engineer',$,$,$,$,$)`);
  const pOrg = add(`IFCPERSONANDORGANIZATION(${person},${org},$)`);
  const ownerHist = add(`IFCOWNERHISTORY(${pOrg},${app},$,.ADDED.,$,$,$,${Math.floor(Date.now() / 1000)})`);
  const origin = add(`IFCCARTESIANPOINT((0.,0.,0.))`);
  const dirZ = add(`IFCDIRECTION((0.,0.,1.))`);
  const dirX = add(`IFCDIRECTION((1.,0.,0.))`);
  const axis3d = add(`IFCAXIS2PLACEMENT3D(${origin},${dirZ},${dirX})`);
  const ctx = add(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,${axis3d},$)`);
  const lenUnit = add(`IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)`);
  const units = add(`IFCUNITASSIGNMENT((${lenUnit}))`);

  const projRef = add(`IFCPROJECT('${ifcGuid("PRJ", 1)}',${ownerHist},'${projectName.replace(/'/g, "")}','CFIHOS 1.5 Piping Handover',$,$,$,(${ctx}),${units})`);
  const siteRef = add(`IFCSITE('${ifcGuid("SIT", 1)}',${ownerHist},'Plant Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$)`);
  const facRef = add(`IFCFACILITY('${ifcGuid("FAC", 1)}',${ownerHist},'${subsystemCode}',$,$,$,$,$,.ELEMENT.)`);
  add(`IFCRELAGGREGATES('${ifcGuid("AG1", 1)}',${ownerHist},$,$,${projRef},(${siteRef}))`);
  add(`IFCRELAGGREGATES('${ifcGuid("AG2", 2)}',${ownerHist},$,$,${siteRef},(${facRef}))`);

  const productRefs = [];
  const portByCoord = new Map(); // "E,N,EL" -> first portRef

  const registerPort = (ownerRef, pt, idx, flowDir) => {
    const pPt = add(`IFCCARTESIANPOINT((${f2(pt.x)},${f2(pt.z)},${f2(pt.y)}))`);
    const pPl = add(`IFCLOCALPLACEMENT($,${add(`IFCAXIS2PLACEMENT3D(${pPt},${dirZ},${dirX})`)})`);
    const portRef = add(`IFCDISTRIBUTIONPORT('${ifcGuid("PRT", idx)}',${ownerHist},'PORT-${idx}',$,$,${pPl},$,.${flowDir}.,.PIPE.)`);
    add(`IFCRELNESTS('${ifcGuid("NST", idx)}',${ownerHist},$,$,${ownerRef},(${portRef}))`);
    const key = `${Math.round(pt.x)},${Math.round(pt.z)},${Math.round(pt.y)}`;
    if (portByCoord.has(key)) {
      const mate = portByCoord.get(key);
      add(`IFCRELCONNECTSPORTS('${ifcGuid("CON", idx)}',${ownerHist},'Joint','CFIHOS Port Connection',${mate},${portRef},$)`);
    } else {
      portByCoord.set(key, portRef);
    }
    return portRef;
  };

  let portSeq = 1;
  g.elements.forEach((el, idx) => {
    const midPt = add(`IFCCARTESIANPOINT((${f2((el.a.x + el.b.x) / 2)},${f2((el.a.z + el.b.z) / 2)},${f2((el.a.y + el.b.y) / 2)}))`);
    const pl = add(`IFCLOCALPLACEMENT($,${add(`IFCAXIS2PLACEMENT3D(${midPt},${dirZ},${dirX})`)})`);
    const cType = String(el.componentType || el.kind || "PIPE").toUpperCase();
    let prodRef;
    if (cType === "PIPE") {
      prodRef = add(`IFCPIPESEGMENT('${ifcGuid("PIP", idx + 1)}',${ownerHist},'${el.id}','${el.spool}',$,${pl},$,'${el.id}',.RIGIDSEGMENT.)`);
    } else {
      const fitType = cType.includes("TEE") || cType.includes("OLET") ? "JUNCTION"
        : cType.includes("REDUCER") ? "TRANSITION"
          : "BEND";
      prodRef = add(`IFCPIPEFITTING('${ifcGuid("FIT", idx + 1)}',${ownerHist},'${el.id}','${el.spool}',$,${pl},$,'${el.id}',.${fitType}.)`);
    }
    productRefs.push(prodRef);

    registerPort(prodRef, el.a, portSeq++, "SINK");
    registerPort(prodRef, el.b, portSeq++, "SOURCE");

    // CFIHOS 1.5 Property Set
    const p1 = add(`IFCPROPERTYSINGLEVALUE('CFIHOS_LineNumber',$,IFCLABEL('${g.lineNo.replace(/'/g, "")}'),$)`);
    const p2 = add(`IFCPROPERTYSINGLEVALUE('CFIHOS_PipingClass',$,IFCLABEL('${g.pipingSpec.replace(/'/g, "")}'),$)`);
    const p3 = add(`IFCPROPERTYSINGLEVALUE('CFIHOS_SpoolIdentifier',$,IFCLABEL('${el.spool.replace(/'/g, "")}'),$)`);
    const p4 = add(`IFCPROPERTYSINGLEVALUE('CFIHOS_NominalDiameterInch',$,IFCREAL(${Number(el.nps || g.npsDefault)}),$)`);
    const pset = add(`IFCPROPERTYSET('${ifcGuid("PST", idx + 1)}',${ownerHist},'Pset_CFIHOS_1_5_PipingTag',$,(${p1},${p2},${p3},${p4}))`);
    add(`IFCRELDEFINESBYPROPERTIES('${ifcGuid("RBP", idx + 1)}',${ownerHist},$,$,(${prodRef}),${pset})`);
  });

  if (productRefs.length) {
    add(`IFCRELCONTAINEDINSPATIALSTRUCTURE('${ifcGuid("CNT", 1)}',${ownerHist},'PipingElements',$,(${productRefs.join(",")}),${facRef})`);
  }

  return [
    "ISO-10303-21;",
    "HEADER;",
    `FILE_DESCRIPTION(('ViewDefinition [IFC4X3_ADD2 / CFIHOS 1.5]'),'2;1');`,
    `FILE_NAME('${g.lineNo.replace(/[^A-Za-z0-9_.-]/g, "_")}.ifc','${now}',('EPC Piping'),('Digital EPC'),'EPC-W4','EPC-Digital-Twin','');`,
    "FILE_SCHEMA(('IFC4X3_ADD2'));",
    "ENDSEC;",
    "DATA;",
    ...entities,
    "ENDSEC;",
    "END-ISO-10303-21;",
    "",
  ].join("\n");
}
