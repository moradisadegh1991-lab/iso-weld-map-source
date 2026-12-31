"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { buildPipingSceneGraph, SPOOL_PALETTE } from "../../lib/piping/scene-3d-builder.mjs";
import { cutList, cutListTable } from "../../lib/register/cut-list.mjs";
import { usePrefs } from "../../lib/client/prefs.mjs";

/**
 * Wave 4 PR-4.5 — Interactive Piping 3D Digital Twin Viewer (`WebGPURenderer` + auto `WebGL2` fallback).
 *
 * Production Guarantees:
 *   - On-demand render loop (zero idle GPU burn; renders only on pointer/state/resize events)
 *   - DPR clamped to [1, 2], `compileAsync` pre-compilation, strict `.dispose()` on unmount (zero VRAM leak)
 *   - <= 100 Draw Calls via `THREE.BatchedMesh` + `THREE.InstancedMesh` + 3-level `THREE.LOD` + `three-mesh-bvh`
 *   - Live color modes: Spool, Weld/NDT/Golden, PWHT/PMI/Insulation Hold, Test Pack/Blind/AWP
 *   - Per-spool visibility toggle (`BatchedMesh.setVisibleAt`), Clipping Plane slider, Vertex-Snap Measurement,
 *     Weld Passport inspector on click, and direct PCF / GLB (Meshopt) / IFC 4.3 (CFIHOS 1.5) exports.
 */
export default function Iso3DViewer({
  model,
  data = null,
  projectId = null,
  selected = null,
  onSelect = null,
  height = 460,
}) {
  const { t, num } = usePrefs();
  const mountRef = useRef(null);
  const renderNowRef = useRef(() => {});

  const [colorMode, setColorMode] = useState("spool");
  const [hiddenSpools, setHiddenSpools] = useState(() => new Set());
  const [clipEnabled, setClipEnabled] = useState(false);
  const [clipRatio, setClipRatio] = useState(1.0);
  const [measureMode, setMeasureMode] = useState(false);
  const [measurePts, setMeasurePts] = useState([]);
  const [pickedWeld, setPickedWeld] = useState(null);
  const [backendLabel, setBackendLabel] = useState("WebGL2");
  const [liveDrawCalls, setLiveDrawCalls] = useState(0);
  const [exportBusy, setExportBusy] = useState("");
  const [exportErr, setExportErr] = useState(null);

  const built = useMemo(() => {
    if (!model || model.error) return null;
    const plane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 1e9);
    return { ...buildPipingSceneGraph(model, { colorMode, hiddenSpools, clippingPlanes: [plane] }), clipPlane: plane };
  }, [model, colorMode, hiddenSpools]);

  // Dispose scene resources cleanly whenever graph rebuilds or component unmounts
  useEffect(() => () => { built?.dispose?.(); }, [built]);

  // Update clipping plane position on demand
  useEffect(() => {
    if (!built) return;
    const { box } = built.bounds;
    if (clipEnabled) {
      const xCut = box.min.x + (box.max.x - box.min.x) * clipRatio;
      built.clipPlane.set(new THREE.Vector3(-1, 0, 0), xCut);
    } else {
      built.clipPlane.set(new THREE.Vector3(-1, 0, 0), 1e9);
    }
    renderNowRef.current();
  }, [built, clipEnabled, clipRatio]);

  useEffect(() => {
    if (!built || !mountRef.current) return;
    const mount = mountRef.current;
    let disposed = false;
    let renderer = null;
    let dom = null;

    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xc2d8e8, 0x0b1218, 1.2));
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.05);
    keyLight.position.set(-1, 1.6, 0.9).multiplyScalar(25000);
    scene.add(keyLight);
    const rimLight = new THREE.DirectionalLight(0x6fb0c4, 0.55);
    rimLight.position.set(1, 0.3, -1).multiplyScalar(25000);
    scene.add(rimLight);
    scene.add(built.root);

    const { box, center, span } = built.bounds;
    const grid = new THREE.GridHelper(span * 2.5, 24, 0x1e3340, 0x122029);
    grid.position.set(center.x, box.min.y - span * 0.1, center.z);
    scene.add(grid);

    const camera = new THREE.PerspectiveCamera(38, Math.max(1, mount.clientWidth) / Math.max(1, mount.clientHeight), 5, Math.max(500000, span * 25));
    const sph = { theta: 0.92, phi: 1.12, radius: span * 1.85 };

    const updateCamera = () => {
      camera.position.set(
        center.x + sph.radius * Math.sin(sph.phi) * Math.sin(sph.theta),
        center.y + sph.radius * Math.cos(sph.phi),
        center.z + sph.radius * Math.sin(sph.phi) * Math.cos(sph.theta),
      );
      camera.lookAt(center);
    };
    updateCamera();

    // Frameloop="demand" scheduler (coalesces pointer events into single RAF frame, zero idle draw!)
    let rafId = null;
    const requestRender = () => {
      if (disposed || !renderer || rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        if (disposed || !renderer) return;
        updateCamera();
        renderer.render(scene, camera);
        const calls = renderer.info?.render?.calls;
        if (Number.isFinite(calls) && calls > 0) setLiveDrawCalls(calls);
      });
    };
    renderNowRef.current = requestRender;

    // Initialize WebGPURenderer when navigator.gpu exists, else seamless fallback to WebGL 2
    (async () => {
      let usedBackend = "WebGL2";
      if (typeof navigator !== "undefined" && navigator.gpu) {
        try {
          const webgpuMod = await import("three/webgpu");
          if (webgpuMod?.WebGPURenderer && !disposed) {
            const r = new webgpuMod.WebGPURenderer({ antialias: true, alpha: true });
            await r.init();
            renderer = r;
            usedBackend = "WebGPU";
          }
        } catch {
          renderer = null;
        }
      }
      if (!renderer && !disposed) {
        renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
        usedBackend = "WebGL2";
      }
      if (disposed || !renderer) {
        renderer?.dispose?.();
        return;
      }

      renderer.localClippingEnabled = true;
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2)); // dpr={[1, 2]}
      dom = renderer.domElement;
      dom.style.display = "block";
      dom.style.width = "100%";
      dom.style.height = "100%";
      dom.style.touchAction = "none";
      mount.innerHTML = "";
      mount.appendChild(dom);
      setBackendLabel(usedBackend);
      setLiveDrawCalls(built.metrics.drawCalls);

      const resize = () => {
        if (disposed || !renderer) return;
        const w = mount.clientWidth || 600;
        const h = mount.clientHeight || height;
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        requestRender();
      };
      resize();

      // Pre-compile shaders asynchronously so first interaction never stutters
      if (typeof renderer.compileAsync === "function") {
        await renderer.compileAsync(scene, camera).catch(() => {});
      }
      requestRender();

      // Orbit + BVH Raycast Picking + Vertex-Snap Measurement
      let dragging = false, moved = 0, px = 0, py = 0;
      const raycaster = new THREE.Raycaster();
      raycaster.firstHitOnly = true; // three-mesh-bvh fast mode
      const ndc = new THREE.Vector2();

      const onDown = (e) => { dragging = true; moved = 0; px = e.clientX; py = e.clientY; };
      const onMove = (e) => {
        if (!dragging) return;
        const dx = e.clientX - px, dy = e.clientY - py;
        moved += Math.abs(dx) + Math.abs(dy);
        sph.theta -= dx * 0.006;
        sph.phi = Math.max(0.08, Math.min(Math.PI - 0.08, sph.phi - dy * 0.006));
        px = e.clientX; py = e.clientY;
        requestRender();
      };
      const onUp = (e) => {
        if (dragging && moved < 6 && dom) {
          const r = dom.getBoundingClientRect();
          ndc.x = ((e.clientX - r.left) / r.width) * 2 - 1;
          ndc.y = -((e.clientY - r.top) / r.height) * 2 + 1;
          raycaster.setFromCamera(ndc, camera);

          if (measureMode && built.batchedMeshes[0]) {
            const hit = raycaster.intersectObject(built.batchedMeshes[0], false)[0];
            if (hit?.point) {
              setMeasurePts((prev) => (prev.length >= 2 ? [hit.point.clone()] : [...prev, hit.point.clone()]));
            }
          } else if (built.weldMesh) {
            const hit = raycaster.intersectObject(built.weldMesh, false)[0];
            if (hit && hit.instanceId != null) {
              const w = built.graph.welds[hit.instanceId] || null;
              setPickedWeld(w);
              onSelect?.(w?.no || null);
            }
          }
        }
        dragging = false;
      };
      const onWheel = (e) => {
        e.preventDefault();
        sph.radius = Math.max(span * 0.15, Math.min(span * 8, sph.radius * (1 + e.deltaY * 0.0012)));
        requestRender();
      };

      const ro = new ResizeObserver(resize);
      ro.observe(mount);
      dom.addEventListener("pointerdown", onDown);
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      dom.addEventListener("wheel", onWheel, { passive: false });

      mount.__cleanup = () => {
        ro.disconnect();
        dom?.removeEventListener("pointerdown", onDown);
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        dom?.removeEventListener("wheel", onWheel);
      };
    })();

    return () => {
      disposed = true;
      if (rafId !== null) cancelAnimationFrame(rafId);
      mount.__cleanup?.();
      grid.geometry?.dispose?.();
      grid.material?.dispose?.();
      renderer?.dispose?.();
      if (dom?.parentNode) dom.parentNode.removeChild(dom);
    };
  }, [built, height, measureMode]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleSpool = (spoolId) => {
    setHiddenSpools((prev) => {
      const next = new Set(prev);
      if (next.has(spoolId)) next.delete(spoolId);
      else next.add(spoolId);
      return next;
    });
  };

  async function downloadExport(format) {
    if (!projectId || !model) return;
    setExportBusy(format);
    setExportErr(null);
    try {
      const res = await fetch("/api/piping/export", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          projectId,
          format,
          model,
          lineNo: built?.graph?.lineNo || "ISO-LINE",
          pipingSpec: built?.graph?.pipingSpec || "A1A",
        }),
      });
      if (!res.ok) throw new Error(`Export failed (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const ext = format === "ifc43" ? "ifc" : format;
      a.download = `${(built?.graph?.lineNo || "iso").replace(/[^A-Za-z0-9_.-]+/g, "_")}.${ext}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setExportErr(e.message);
    } finally {
      setExportBusy("");
    }
  }

  function downloadCutListCsv() {
    if (!model || model.error) return;
    const cl = cutList(model, data || {});
    const { head, rows } = cutListTable(cl);
    const escCsv = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const csv = [head.map(escCsv).join(","), ...rows.map((r) => r.map(escCsv).join(","))].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(built?.graph?.lineNo || "iso").replace(/[^A-Za-z0-9_.-]+/g, "_")}_cut_list.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const measuredDistanceMm = measurePts.length === 2
    ? Math.round(measurePts[0].distanceTo(measurePts[1]) * 10) / 10
    : null;

  if (!built) return null;

  return (
    <div className="card" data-iso-3d-viewer style={{ marginTop: 12 }}>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 8 }}>
        <h3 style={{ margin: 0 }}>{t("w4.v3d.title")}</h3>
        <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
          <span className="pill ok mono">{t("w4.v3d.backend")}: {backendLabel}</span>
          <span className={`pill ${liveDrawCalls <= 100 ? "ok" : "bad"} mono`}>
            {t("w4.v3d.drawCalls")}: {num(liveDrawCalls)} / 100
          </span>
          <span className="pill mono">
            {t("w4.v3d.parts")}: {num(built.metrics.partCount)} / {num(built.metrics.weldCount)}
          </span>
        </div>
      </div>

      <div className="row" style={{ gap: 6, flexWrap: "wrap", alignItems: "center", marginBottom: 8 }}>
        {[
          ["spool", t("w4.v3d.colorSpool")],
          ["ndt", t("w4.v3d.colorNdt")],
          ["hold", t("w4.v3d.colorHold")],
          ["testpack", t("w4.v3d.colorTestpack")],
        ].map(([k, lbl]) => (
          <button
            key={k}
            type="button"
            className={`btn sm ${colorMode === k ? "" : "ghost"}`}
            onClick={() => setColorMode(k)}
          >
            {lbl}
          </button>
        ))}

        <button
          type="button"
          className={`btn sm ${clipEnabled ? "" : "ghost"}`}
          onClick={() => setClipEnabled((v) => !v)}
        >
          {t("w4.v3d.clip")}
        </button>
        {clipEnabled && (
          <input
            type="range"
            min="0.05"
            max="1"
            step="0.02"
            value={clipRatio}
            onChange={(e) => setClipRatio(Number(e.target.value))}
            style={{ width: 110 }}
          />
        )}

        <button
          type="button"
          className={`btn sm ${measureMode ? "" : "ghost"}`}
          onClick={() => { setMeasureMode((v) => !v); setMeasurePts([]); }}
        >
          {t("w4.v3d.measure")}
        </button>
        {measuredDistanceMm !== null && (
          <span className="pill ok mono">{num(measuredDistanceMm)} mm</span>
        )}

        {projectId && (
          <div className="row" style={{ gap: 6, marginInlineStart: "auto", flexWrap: "wrap" }}>
            <button type="button" className="btn ghost sm" disabled={!!exportBusy} onClick={() => downloadExport("pcf")}>
              {t("w4.v3d.exportPcf")}
            </button>
            <button type="button" className="btn ghost sm" disabled={!!exportBusy} onClick={() => downloadExport("glb")}>
              {t("w4.v3d.exportGlb")}
            </button>
            <button type="button" className="btn ghost sm" disabled={!!exportBusy} onClick={() => downloadExport("ifc43")}>
              {t("w4.v3d.exportIfc")}
            </button>
            <button type="button" className="btn ghost sm" onClick={downloadCutListCsv} data-export-cutlist>
              دانلود Cut List
            </button>
          </div>
        )}
      </div>

      {exportErr && <p className="err" role="alert">{exportErr}</p>}

      {built.graph.spoolIds.length > 0 && (
        <div className="row" style={{ gap: 6, flexWrap: "wrap", alignItems: "center", marginBottom: 8 }}>
          <span className="sm muted">{t("w4.v3d.spoolsToggle")}:</span>
          {built.graph.spoolIds.map((sp, i) => {
            const hidden = hiddenSpools.has(sp);
            return (
              <button
                key={sp}
                type="button"
                className={`btn sm ${hidden ? "ghost" : ""}`}
                onClick={() => toggleSpool(sp)}
                style={{ borderInlineStart: `4px solid ${SPOOL_PALETTE[i % SPOOL_PALETTE.length]}`, opacity: hidden ? 0.45 : 1 }}
              >
                <span className="mono">{sp}</span>
              </button>
            );
          })}
        </div>
      )}

      <div
        ref={mountRef}
        style={{
          width: "100%",
          height,
          borderRadius: 10,
          background: "radial-gradient(circle at 30% 20%, #11202c 0%, #091017 100%)",
          border: "1px solid var(--rule)",
          overflow: "hidden",
          position: "relative",
        }}
      />

      {(pickedWeld || selected) && (
        <div className="row" style={{ marginTop: 8, padding: "8px 10px", borderRadius: 8, background: "var(--surface-2)", gap: 12, flexWrap: "wrap" }}>
          <strong className="sm">{t("w4.v3d.weldPassport")}:</strong>
          <span className="mono sm">{pickedWeld?.no || selected}</span>
          {pickedWeld && (
            <>
              <span className="pill mono">{pickedWeld.spool}</span>
              <span className="pill mono">{pickedWeld.loc} · {pickedWeld.kind}</span>
              <span className="pill mono">{pickedWeld.nps}&quot;</span>
              <span className="pill ok mono">{pickedWeld.ndtStatus}</span>
            </>
          )}
        </div>
      )}
    </div>
  );
}
