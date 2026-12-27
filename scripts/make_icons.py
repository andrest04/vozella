"""Draw the Vozella icons from the mark: the docs/brand SVGs, the Electron app icons, or the Store tiles.

The mark is five flat bars hung from one line. Their lengths trace a V, so it
reads as the initial and as a sound level at once. It sits on a 24-unit grid,
which keeps it sharp at taskbar size. Needs Pillow, which the app does not:

    python scripts/make_icons.py                           # docs/brand
    python scripts/make_icons.py --electron-out DIR        # only DIR/icon.ico and DIR/tray.ico
    python scripts/make_icons.py --store-out DIR           # only the Microsoft Store tiles, in DIR
    python scripts/make_icons.py --check-brand             # fail if docs/brand differs from the geometry

With --electron-out or --store-out nothing else is written: docs/brand stays untouched.
"""
from __future__ import annotations

import argparse
import sys
from dataclasses import dataclass
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
BRAND = ROOT / "docs" / "brand"

INK = "#0a0a0a"
PAPER = "#ffffff"
TILE_RADIUS = 0.225
SUPERSAMPLE = 8


@dataclass(frozen=True)
class Grid:
    """Bar geometry in grid units: the canvas is `units` wide and tall."""

    units: int
    bar: int
    gap: int
    left: int
    top: int
    lengths: tuple[int, int, int]


MASTER = Grid(24, 2, 1, 5, 6, (3, 8, 13))
# Sizes that do not divide 24 get their own whole-pixel geometry.
HINTED = {
    16: Grid(16, 1, 1, 3, 4, (2, 5, 9)),
    32: Grid(32, 2, 2, 7, 7, (4, 11, 18)),
}


def bars(grid: Grid) -> list[tuple[int, int, int, int]]:
    """Return (x, y, width, height) for each bar, in grid units."""
    short, middle, long = grid.lengths
    return [
        (grid.left + i * (grid.bar + grid.gap), grid.top, grid.bar, length)
        for i, length in enumerate((short, middle, long, middle, short))
    ]


def render(size: int, background: str | None, foreground: str) -> Image.Image:
    """Render the mark at `size` pixels, on a tile when `background` is set."""
    grid = HINTED.get(size, MASTER)
    canvas = size * SUPERSAMPLE
    image = Image.new("RGBA", (canvas, canvas), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    if background:
        draw.rounded_rectangle(
            (0, 0, canvas - 1, canvas - 1),
            radius=round(canvas * TILE_RADIUS),
            fill=background,
        )
    unit = canvas / grid.units
    for x, y, width, height in bars(grid):
        draw.rectangle(
            (
                round(x * unit),
                round(y * unit),
                round((x + width) * unit) - 1,
                round((y + height) * unit) - 1,
            ),
            fill=foreground,
        )
    # Box filtering keeps thin bars free of the halo that Lanczos adds.
    return image.resize((size, size), Image.BOX)


def svg(background: str | None, foreground: str) -> str:
    """Return the mark as a 24-unit SVG, on a tile when `background` is set."""
    parts = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">']
    if background:
        radius = 24 * TILE_RADIUS
        parts.append(
            f'  <rect width="24" height="24" rx="{radius:g}" fill="{background}"/>'
        )
    parts.extend(
        f'  <rect x="{x}" y="{y}" width="{width}" height="{height}" fill="{foreground}"/>'
        for x, y, width, height in bars(MASTER)
    )
    parts.append("</svg>\n")
    return "\n".join(parts)


BRAND_VARIANTS = {
    "vozella-tile-dark.svg": (INK, PAPER),
    "vozella-tile-light.svg": (PAPER, INK),
    "vozella-mark-ink.svg": (None, INK),
    "vozella-mark-paper.svg": (None, PAPER),
}
# The window and installer icon, and the smaller set the tray picks from.
ICON_SIZES = [16, 24, 32, 48, 64, 256]
TRAY_SIZES = [16, 20, 24, 32, 48]
STORE_ICON_SIZES = [16, 24, 32, 48, 256]


def save_ico(path: Path, sizes: list[int]) -> None:
    """Write a multi-frame ICO of the ink tile with the paper mark."""
    frames = [render(size, INK, PAPER) for size in sizes]
    frames[-1].save(
        path,
        format="ICO",
        sizes=[(size, size) for size in sizes],
        append_images=frames[:-1],
    )


def write_electron(out: Path) -> None:
    """The Electron app icons. Writes nothing outside `out`."""
    out.mkdir(parents=True, exist_ok=True)
    save_ico(out / "icon.ico", ICON_SIZES)
    save_ico(out / "tray.ico", TRAY_SIZES)


def tile(width: int, height: int) -> Image.Image:
    """The paper mark centred on a clear tile; the manifest gives the background color."""
    image = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    size = min(width, height)
    image.paste(render(size, None, PAPER), ((width - size) // 2, (height - size) // 2))
    return image


def write_store(out: Path) -> None:
    """The Microsoft Store package tiles, under the names electron-builder looks for."""
    out.mkdir(parents=True, exist_ok=True)
    render(50, INK, PAPER).save(out / "StoreLogo.png")
    tile(150, 150).save(out / "Square150x150Logo.png")
    tile(44, 44).save(out / "Square44x44Logo.png")
    tile(310, 150).save(out / "Wide310x150Logo.png")
    # The taskbar and Start list draw these as they are, in the dark and the light theme.
    for size in STORE_ICON_SIZES:
        for form in ("unplated", "lightunplated"):
            name = f"Square44x44Logo.targetsize-{size}_altform-{form}.png"
            render(size, INK, PAPER).save(out / name)


def check_brand() -> bool:
    """True when the committed brand SVGs are exactly what the geometry draws."""
    ok = True
    for name, (background, foreground) in BRAND_VARIANTS.items():
        path = BRAND / name
        same = path.exists() and path.read_text(encoding="utf-8") == svg(background, foreground)
        print(f"{name}: {'same' if same else 'DIFFERENT'}")
        ok = ok and same
    return ok


def write_brand() -> None:
    """The brand SVGs under docs/brand."""
    BRAND.mkdir(parents=True, exist_ok=True)
    for name, (background, foreground) in BRAND_VARIANTS.items():
        (BRAND / name).write_text(svg(background, foreground), encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--electron-out", type=Path, help="write only the Electron icons here")
    parser.add_argument("--store-out", type=Path, help="write only the Store tiles here")
    parser.add_argument("--check-brand", action="store_true", help="compare docs/brand, write nothing")
    args = parser.parse_args()
    if args.check_brand:
        return 0 if check_brand() else 1
    if args.electron_out is not None:
        write_electron(args.electron_out)
        return 0
    if args.store_out is not None:
        write_store(args.store_out)
        return 0
    write_brand()
    return 0


if __name__ == "__main__":
    sys.exit(main())
