#!/usr/bin/env python3
"""
Set-of-Mark (SoM) Overlay & Targeted ROI Cropper (MIT/HPND Pillow only — zero AGPL).

Modes:
  --mode som : Stencil clean high-contrast Set-of-Mark anchor tags (`J1`, `J2`, ...)
               onto a DRAWING AREA crop from JSON anchors passed via `--anchors`.
  --mode roi : Crop a zoomed high-res ROI box `[ymin, xmin, ymax, xmax]` (0..1000)
               for Stage 3 targeted Auto-Repair.

Reads image bytes from stdin and writes JPEG/PNG bytes to stdout.
"""
import argparse
import io
import json
import sys
from PIL import Image, ImageDraw, ImageFont


def clamp(v, lo, hi):
    return max(lo, min(hi, v))


def apply_som(img, anchors):
    draw = ImageDraw.Draw(img)
    w, h = img.size
    font = ImageFont.load_default()
    r = max(6, int(min(w, h) * 0.006))
    for a in anchors:
        aid = str(a.get("anchorId") or "").strip()
        if not aid:
            continue
        x_norm = float(a.get("xNorm", -1))
        y_norm = float(a.get("yNorm", -1))
        if not (0.0 <= x_norm <= 1.0 and 0.0 <= y_norm <= 1.0):
            continue
        cx = int(clamp(x_norm * w, r + 2, w - r - 2))
        cy = int(clamp(y_norm * h, r + 2, h - r - 2))
        # Crisp amber-black bullseye + tag pill that never obscures adjacent dimensions
        draw.ellipse((cx - r, cy - r, cx + r, cy + r), outline=(220, 38, 38), width=2)
        tx = clamp(cx + r + 3, 2, max(2, w - 38))
        ty = clamp(cy - r - 6, 2, max(2, h - 18))
        pill_w = max(24, len(aid) * 8 + 8)
        draw.rectangle((tx, ty, min(w - 1, tx + pill_w), min(h - 1, ty + 16)), fill=(254, 240, 138), outline=(180, 83, 9), width=1)
        draw.text((tx + 4, ty + 2), aid, fill=(17, 24, 39), font=font)
    return img


def crop_roi(img, box, pad_norm=0.06):
    w, h = img.size
    ymin, xmin, ymax, xmax = [float(v) / 1000.0 for v in box]
    x0 = int(clamp((min(xmin, xmax) - pad_norm) * w, 0, w - 2))
    y0 = int(clamp((min(ymin, ymax) - pad_norm) * h, 0, h - 2))
    x1 = int(clamp((max(xmin, xmax) + pad_norm) * w, x0 + 2, w))
    y1 = int(clamp((max(ymin, ymax) + pad_norm) * h, y0 + 2, h))
    cropped = img.crop((x0, y0, x1, y1))
    # Upscale small crops slightly so fine digits are crystal clear
    if max(cropped.size) < 900:
        scale = min(2.0, 900.0 / max(1, max(cropped.size)))
        cropped = cropped.resize((int(cropped.width * scale), int(cropped.height * scale)), Image.Resampling.LANCZOS)
    return cropped


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--mode", choices=["som", "roi"], required=True)
    p.add_argument("--anchors", default="[]")
    p.add_argument("--box", default="[]")
    p.add_argument("--format", default="JPEG")
    args = p.parse_args()

    raw = sys.stdin.buffer.read()
    if not raw:
        sys.exit(1)

    img = Image.open(io.BytesIO(raw)).convert("RGB")
    if args.mode == "som":
        anchors = json.loads(args.anchors)
        out_img = apply_som(img, anchors)
    else:
        box = json.loads(args.box)
        if len(box) != 4:
            sys.exit(2)
        out_img = crop_roi(img, box)

    buf = io.BytesIO()
    fmt = "PNG" if args.format.upper() == "PNG" else "JPEG"
    if fmt == "PNG":
        out_img.save(buf, format="PNG")
    else:
        out_img.save(buf, format="JPEG", quality=92, subsampling=0)
    sys.stdout.buffer.write(buf.getvalue())


if __name__ == "__main__":
    main()
