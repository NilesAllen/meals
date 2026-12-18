"""Turn my own food photos into recipe cards, using ../photo_map.txt (photo file<TAB>recipe name).

Keeps the whole picture (the app crops cards to 4:3 on screen), longest side 1000px, with a light
crisp/saturation boost, and saves ../photos/<recipe>.jpg.
Then upload with: meals_venv/Scripts/python meals/tools/make_photos.py --upload (--replace to swap photos already there)
The originals are only read, never changed.

Usage: meals_venv/Scripts/python meals/tools/import_photos.py "D:/My Drive/Backup/Photos/Misc/meals_pics"
"""
import io
import sys
from pathlib import Path

from PIL import Image, ImageEnhance, ImageOps

from make_photos import PHOTOS, WORKSPACE, filename


def polish(path):
    im = ImageOps.exif_transpose(Image.open(path)).convert("RGB")
    im.thumbnail((1000, 1000), Image.LANCZOS)
    im = ImageEnhance.Color(im).enhance(1.12)
    im = ImageEnhance.Contrast(im).enhance(1.06)
    im = ImageEnhance.Sharpness(im).enhance(1.3)
    out = io.BytesIO()
    im.save(out, "JPEG", quality=75)
    return out.getvalue()


def main():
    src = Path(sys.argv[1])
    PHOTOS.mkdir(exist_ok=True)
    for line in (WORKSPACE / "photo_map.txt").read_text(encoding="utf-8").splitlines():
        if not line.strip() or line.startswith("#"):
            continue
        photo, recipe = (s.strip() for s in line.split("\t"))
        (PHOTOS / filename(recipe)).write_bytes(polish(src / photo))
        print(f"{recipe}  <-  {photo}")


if __name__ == "__main__":
    main()
