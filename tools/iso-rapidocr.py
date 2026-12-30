#!/usr/bin/env python3
"""Lightweight RapidOCR ONNX CPU runner (Apache 2.0, PP-OCRv5/v6, zero AGPL / zero PyMuPDF / zero CUDA).

Usage:
  python3 -I tools/iso-rapidocr.py --probe
  python3 -I tools/iso-rapidocr.py <image.png|.jpg> [--rois rois.json]

Reads a rasterized sheet or cropped ROI patches (already rendered via PDF.js Apache 2.0)
with RapidOCR ONNX Runtime on CPU using 1 thread per process, preserving decimal points
and single characters inside weld balloons.
"""
import sys
import json
import argparse


def probe():
    try:
        import onnxruntime as ort
        try:
            from rapidocr_onnxruntime import RapidOCR
            pkg = "rapidocr_onnxruntime"
        except ImportError:
            from rapidocr import RapidOCR  # type: ignore
            pkg = "rapidocr"
        print(json.dumps({
            "available": True,
            "engine": f"rapidocr-onnx-cpu ({pkg})",
            "license": "Apache-2.0",
            "onnxruntime": getattr(ort, "__version__", "unknown"),
        }))
        return 0
    except Exception as exc:
        print(json.dumps({
            "available": False,
            "engine": None,
            "license": "Apache-2.0",
            "reason": str(exc),
        }))
        return 0


def run_ocr(image_path: str, rois_path: str | None = None):
    import os
    import cv2
    import numpy as np
    threads = max(1, min(4, int(os.environ.get("OMP_NUM_THREADS", "2") or "2")))
    try:
        from rapidocr_onnxruntime import RapidOCR
        engine_name = "rapidocr-onnx-cpu (PP-OCRv5/v6, Apache-2.0)"
        ocr = RapidOCR(intra_op_num_threads=threads, inter_op_num_threads=1)
    except ImportError:
        from rapidocr import RapidOCR  # type: ignore
        engine_name = "rapidocr-onnx-cpu (PP-OCRv5/v6, Apache-2.0)"
        ocr = RapidOCR()

    img = cv2.imread(image_path)
    if img is None:
        raise RuntimeError(f"Cannot load image: {image_path}")
    h, w = img.shape[:2]

    items = []
    if rois_path:
        rois = json.load(open(rois_path, "r", encoding="utf-8"))
        for idx, roi in enumerate(rois):
            x0, y0, x1, y1 = [int(round(v)) for v in roi["bbox"]]
            x0, y0 = max(0, x0), max(0, y0)
            x1, y1 = min(w, x1), min(h, y1)
            patch = img[y0:y1, x0:x1]
            if patch.size == 0:
                continue
            # Upscale tiny balloon crops 2x so single digits & decimal dots ("3.5") survive detector resize
            if patch.shape[0] < 48 or patch.shape[1] < 48:
                patch = cv2.resize(patch, None, fx=2.0, fy=2.0, interpolation=cv2.INTER_CUBIC)
                scale = 0.5
            else:
                scale = 1.0
            res, _ = ocr(patch)
            for box, txt, conf in (res or []):
                xs = [p[0] * scale + x0 for p in box]
                ys = [p[1] * scale + y0 for p in box]
                items.append({
                    "roiIndex": idx,
                    "text": str(txt).strip(),
                    "confidence": round(float(conf), 4),
                    "bbox": [round(min(xs), 1), round(min(ys), 1), round(max(xs), 1), round(max(ys), 1)],
                })
    else:
        res, _ = ocr(img)
        for box, txt, conf in (res or []):
            xs = [p[0] for p in box]
            ys = [p[1] for p in box]
            items.append({
                "text": str(txt).strip(),
                "confidence": round(float(conf), 4),
                "bbox": [round(min(xs), 1), round(min(ys), 1), round(max(xs), 1), round(max(ys), 1)],
            })

    print(json.dumps({
        "engine": engine_name,
        "license": "Apache-2.0",
        "width": w,
        "height": h,
        "items": items,
    }))


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--probe", action="store_true")
    p.add_argument("image", nargs="?")
    p.add_argument("--rois", default=None)
    args = p.parse_args()
    if args.probe:
        sys.exit(probe())
    if not args.image:
        p.error("image path required unless --probe is set")
    run_ocr(args.image, args.rois)


if __name__ == "__main__":
    main()
