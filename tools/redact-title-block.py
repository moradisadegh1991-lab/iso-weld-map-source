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
        wp = min(14.0, max(5.0, args.width_pct * 0.45)) / 100.0
        hp = min(9.0, max(4.0, args.height_pct * 0.36)) / 100.0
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
