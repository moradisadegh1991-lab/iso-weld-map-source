#!/usr/bin/env python3
"""Server-side irreversible Logo / Title-Block blackout mask (Apache 2.0 / MIT — Pillow only, zero AGPL).

Supports two modes:
  - `--logo-only` (DEFAULT, P0 Quality-First): blacks out ONLY the employer logo /
    contract stamp sub-box in the extreme bottom-right corner (~13% x 8%) so technical
    fields (Line No, Piping Class, NPS, Insulation, Test Pressure, Rev, CL LENGTH)
    remain 100% readable!
  - Full title-block mode (without `--logo-only`): blacks out `widthPct x heightPct` bottom-right.
"""
import sys
import io
import argparse


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--width-pct", type=float, default=28.0)
    p.add_argument("--height-pct", type=float, default=22.0)
    p.add_argument("--logo-only", action="store_true", default=False)
    p.add_argument("--tile-kind", default="full", choices=["full", "title-strip", "title-bottom-right"])
    p.add_argument("--format", default="JPEG")
    args = p.parse_args()

    raw = sys.stdin.buffer.read()
    if not raw:
        sys.exit(1)

    from PIL import Image, ImageDraw

    img = Image.open(io.BytesIO(raw))
    w, h = img.size
    if w < 16 or h < 16:
        sys.stdout.buffer.write(raw)
        return

    rgb = img.convert("RGB")
    draw = ImageDraw.Draw(rgb)

    if args.logo_only:
        if args.tile_kind == "title-bottom-right":
            # Bottom-right half of bottom strip (x: 46..100%, y: 76..100%):
            # Cover ONLY the extreme lower-right logo stamp (~18% of half-width x ~26% of strip height)
            # so Line No, Piping Class, Test Pressure, Rev, and CL Length stay 100% intact.
            wp = min(18.0, max(6.0, args.width_pct * 0.60)) / 100.0
            hp = min(26.0, max(10.0, args.height_pct * 1.05)) / 100.0
        elif args.tile_kind == "title-strip":
            # Full-width bottom strip (x: 0..100%, y: 76..100%):
            # Cover ONLY the extreme lower-right logo corner (~11% of width x ~26% of strip height).
            wp = min(11.5, max(5.0, args.width_pct * 0.40)) / 100.0
            hp = min(26.0, max(10.0, args.height_pct * 1.05)) / 100.0
        else:
            # Full sheet: cover ONLY the small extreme bottom-right logo corner (<=12% x <=8%)
            # leaving the entire horizontal technical strip along the bottom readable.
            wp = min(12.0, max(5.0, args.width_pct * 0.40)) / 100.0
            hp = min(8.0, max(4.0, args.height_pct * 0.35)) / 100.0
    else:
        wp = max(5.0, min(60.0, args.width_pct)) / 100.0
        hp = max(5.0, min(60.0, args.height_pct)) / 100.0

    x0 = max(0, int(w * (1.0 - wp)))
    y0 = max(0, int(h * (1.0 - hp)))
    draw.rectangle([x0, y0, w, h], fill=(0, 0, 0))

    buf = io.BytesIO()
    fmt = "PNG" if str(args.format).upper() == "PNG" else "JPEG"
    if fmt == "JPEG":
        rgb.save(buf, format="JPEG", quality=92)
    else:
        rgb.save(buf, format="PNG")
    sys.stdout.buffer.write(buf.getvalue())


if __name__ == "__main__":
    main()
