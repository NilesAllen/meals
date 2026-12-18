"""Turn my own food photos into recipe cards, using ../photo_map.txt (photo file<TAB>recipe name).

Crops to 4:3, shrinks to 800x600 with a light crisp/saturation boost, and saves ../photos/<recipe>.jpg.
Then upload with: meals_venv/Scripts/python meals/tools/make_photos.py --upload
The originals are only read, never changed.

Usage: meals_venv/Scripts/python meals/tools/import_photos.py "D:/My Drive/Backup/Photos/Misc/meals_pics"
"""
import io
import sys
from pathlib import Path

from PIL import Image, ImageEnhance, ImageOps

from make_photos import PHOTOS, WORKSPACE, card_jpeg, filename


def polish(path):
    im = ImageOps.exif_transpose(Image.open(path)).convert("RGB")
    im.thumbnail((1600, 1600))
    im = ImageEnhance.Color(im).enhance(1.12)
    im = ImageEnhance.Contrast(im).enhance(1.06)
    buf = io.BytesIO()
    im.save(buf, "JPEG", quality=95)
    card = Image.open(io.BytesIO(card_jpeg(buf.getvalue())))
    out = io.BytesIO()
    ImageEnhance.Sharpness(card).enhance(1.3).save(out, "JPEG", quality=78)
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
