#!/usr/bin/env python3
"""Exports the extension, toolbar-animation and Mac app icons from the artwork in art/.

Needs Pillow:  python3 -m pip install Pillow
Run:           python3 scripts/make-icons.py
"""
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
ART = ROOT / "art"
ICONS = ROOT / "extension" / "icons"
FRAMES = ICONS / "frames"
APPICON = ROOT / "ClearPage" / "ClearPage" / "Assets.xcassets" / "AppIcon.appiconset"

FRAME_NAMES = ["center", "look-left", "look-right-soft", "look-right", "closed"]
STATIC = "center"


def squared(name: str, pad: float) -> Image.Image:
    """Crop a frame to its artwork and centre it on a transparent square, so every
    frame lines up with the others and nothing jumps during the animation."""
    im = Image.open(ART / f"{name}.png").convert("RGBA")
    box = im.getchannel("A").point(lambda a: 255 if a > 8 else 0).getbbox()
    im = im.crop(box)
    side = round(max(im.size) * (1 + 2 * pad))
    canvas = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    canvas.paste(im, ((side - im.width) // 2, (side - im.height) // 2), im)
    return canvas


def save(img: Image.Image, size: int, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    img.resize((size, size), Image.LANCZOS).save(path, optimize=True)


def main() -> None:
    # Extension icons (Safari settings, App Store listing).
    static = squared(STATIC, pad=0.04)
    for size in (16, 32, 48, 96, 128, 256, 512, 1024):
        save(static, size, ICONS / f"icon-{size}.png")

    # Toolbar animation frames: no padding, so the face is as large as possible.
    for name in FRAME_NAMES:
        frame = squared(name, pad=0.0)
        for size in (32, 48, 96):
            save(frame, size, FRAMES / f"{name}-{size}.png")

    # Mac app icon, if the Xcode project is present.
    if APPICON.is_dir():
        for base in (16, 32, 128, 256, 512):
            save(static, base, APPICON / f"mac-icon-{base}@1x.png")
            save(static, base * 2, APPICON / f"mac-icon-{base}@2x.png")
        # Picture shown in the small ClearPage app window.
        save(static, 512, ROOT / "ClearPage" / "ClearPage" / "Resources" / "Icon.png")
    print("icons written")


if __name__ == "__main__":
    main()
