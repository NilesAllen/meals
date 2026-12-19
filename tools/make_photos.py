"""Generate a photo for every recipe that has none, then upload them to the sheet.

Keys live in ../.env (workspace folder, outside the repo), never in code:
    GEMINI_API_KEY=...   (Google AI Studio, billing on)
    MEALS_KEY=...        (the app's key)

Usage (from the workspace folder):
    meals_venv/Scripts/python meals/tools/make_photos.py --limit 3   # make a few to check the style
    meals_venv/Scripts/python meals/tools/make_photos.py             # make the rest
    meals_venv/Scripts/python meals/tools/make_photos.py --upload    # send them to the sheet
Photos are saved in ../photos/<recipe>.jpg; delete one and re-run to redo it.
"""
import argparse
import base64
import io
import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from PIL import Image

WORKSPACE = Path(__file__).resolve().parents[2]
PHOTOS = WORKSPACE / "photos"
API = "https://script.google.com/macros/s/AKfycbwoYwJ__9tUM32euRDWpEPRBHj5hUsivRKSe7slwcYJBlmRZZWWYA2y5g6b3PRbrUHt/exec"
GEMINI = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
STYLE = (
    "Appetising home-cooked food photo, shot from about 45 degrees, soft natural daylight, "
    "served on a simple plate or bowl on a warm off-white table, shallow depth of field. "
    "Realistic, not overly styled. No text, no people, no hands."
)


def load_env():
    env = {}
    path = WORKSPACE / ".env"
    if path.exists():
        for line in path.read_text(encoding="utf-8").splitlines():
            if "=" in line and not line.lstrip().startswith("#"):
                k, v = line.split("=", 1)
                env[k.strip()] = v.strip().strip('"')
    return env


def http(url, body=None, headers=None, tries=5):
    data = json.dumps(body).encode() if body is not None else None
    for attempt in range(tries):
        req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json", **(headers or {})})
        try:
            with urllib.request.urlopen(req, timeout=180) as res:
                return json.loads(res.read())
        except urllib.error.HTTPError as err:
            detail = err.read().decode(errors="replace")[:300]
            if err.code in (429, 500, 502, 503) and attempt < tries - 1:
                time.sleep(10 * (attempt + 1))
                continue
            raise RuntimeError(f"HTTP {err.code}: {detail}") from None


def filename(name):
    return re.sub(r'[<>:"/\\|?*]', "-", name) + ".jpg"


def prompt_for(r):
    parts = [f'A photo of "{r["name"]}"']
    if r["cuisine"]:
        parts.append(f'({r["cuisine"]} {r["type"].lower() or "dish"})')
    text = " ".join(parts) + "."
    if r["ingredients"]:
        text += " Made with " + ", ".join(r["ingredients"]) + "."
    if r["notes"]:
        text += " Notes: " + r["notes"][:200]
    return text + " " + STYLE


def generate(r, key, model):
    body = {
        "contents": [{"parts": [{"text": prompt_for(r)}]}],
        "generationConfig": {"responseModalities": ["IMAGE"], "imageConfig": {"aspectRatio": "4:3"}},
    }
    url = GEMINI.format(model=model)
    try:
        res = http(url, body, {"x-goog-api-key": key})
    except RuntimeError as err:
        if "imageConfig" not in str(err) and "aspect" not in str(err).lower():
            raise
        del body["generationConfig"]["imageConfig"]  # older models: crop to 4:3 ourselves
        res = http(url, body, {"x-goog-api-key": key})
    for part in res.get("candidates", [{}])[0].get("content", {}).get("parts", []):
        if "inlineData" in part:
            return base64.b64decode(part["inlineData"]["data"])
    raise RuntimeError("no image returned: " + json.dumps(res)[:300])


def card_jpeg(raw):
    """Crop to 4:3 and shrink to 800x600, as the app does for photos taken on the phone."""
    im = Image.open(io.BytesIO(raw)).convert("RGB")
    w, h = im.size
    if w / h > 4 / 3:
        nw = round(h * 4 / 3)
        im = im.crop(((w - nw) // 2, 0, (w - nw) // 2 + nw, h))
    else:
        nh = round(w * 3 / 4)
        im = im.crop((0, (h - nh) // 2, w, (h - nh) // 2 + nh))
    out = io.BytesIO()
    im.resize((800, 600), Image.LANCZOS).save(out, "JPEG", quality=72)
    return out.getvalue()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, help="only make this many new photos")
    ap.add_argument("--upload", action="store_true", help="upload saved photos for recipes that have none in the sheet")
    ap.add_argument("--replace", action="store_true", help="with --upload: also replace photos already in the sheet")
    ap.add_argument("--model", default="gemini-2.5-flash-image")
    args = ap.parse_args()

    env = load_env()
    meals_key = env.get("MEALS_KEY") or sys.exit("Add MEALS_KEY to .env")
    data = http(API + "?" + urllib.parse.urlencode({"key": meals_key}))
    if "error" in data:
        sys.exit("Sheet: " + data["error"])
    todo = [r for r in data["recipes"] if not r["photo"]]
    PHOTOS.mkdir(exist_ok=True)

    if args.upload:
        known = {filename(r["name"]) for r in data["recipes"]}
        for f in sorted(PHOTOS.glob("*.jpg")):
            if f.name not in known:
                print(f"skipped {f.stem!r}: no recipe of that name (deleted recipes are never re-added)")
        ready = [r for r in (data["recipes"] if args.replace else todo) if (PHOTOS / filename(r["name"])).exists()]
        for i in range(0, len(ready), 4):
            ops = [{"op": "setPhoto", "id": f"p{int(time.time() * 1000):x}{j}", "recipe": r["name"],
                    "data": base64.b64encode((PHOTOS / filename(r["name"])).read_bytes()).decode()}
                   for j, r in enumerate(ready[i:i + 4])]
            res = http(API, {"key": meals_key, "ops": ops})
            for op, result in zip(ops, res.get("results", [])):
                print(("uploaded " if result["ok"] else "FAILED ") + op["recipe"], result.get("error", ""))
        print(f"{len(ready)} uploaded; {len([r for r in todo if r not in ready])} still without a photo")
        return

    gemini_key = env.get("GEMINI_API_KEY") or sys.exit("Add GEMINI_API_KEY to .env")
    missing = [r for r in todo if not (PHOTOS / filename(r["name"])).exists()]
    if args.limit:
        missing = missing[:args.limit]
    print(f"Making {len(missing)} photos into {PHOTOS}")
    for n, r in enumerate(missing, 1):
        try:
            (PHOTOS / filename(r["name"])).write_bytes(card_jpeg(generate(r, gemini_key, args.model)))
            print(f"{n}/{len(missing)} {r['name']}")
        except Exception as err:
            print(f"{n}/{len(missing)} {r['name']} FAILED: {err}")


if __name__ == "__main__":
    main()
