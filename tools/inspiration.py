"""Turn rows of the sheet's Inspiration tab flagged Y into recipes (used by the add-inspiration skill).

    meals_venv/Scripts/python meals/tools/inspiration.py list            # rows flagged Y, plus what the sheet already has
    meals_venv/Scripts/python meals/tools/inspiration.py add recipes.json

recipes.json:
    {"ingredients": [{"name": "Oxtail", "category": "Meat"}],          # new ones only
     "recipes": [{"row": 5, "name": "...", "type": "Heavy", "cuisine": "...", "category": "...",
                  "ingredients": ["..."], "notes": "...", "link": "https://www.instagram.com/reel/<id>/"}]}
Each recipe added sets its row's flag to "Added", so it is never added twice.
"""
import json
import re
import sys
import urllib.parse
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from make_photos import API, http, load_env  # noqa: E402

KEY = load_env().get("MEALS_KEY") or sys.exit("Add MEALS_KEY to .env")


def get(**params):
    data = http(API + "?" + urllib.parse.urlencode({"key": KEY, **params}))
    if "error" in data:
        sys.exit("Sheet: " + data["error"])
    return data


def flag_column(head):
    cols = [h for h in head if re.search(r"\badd", h, re.I)]
    if len(cols) != 1:
        sys.exit(f"Can't tell which Inspiration column is the add flag: {head}")
    return cols[0]


def ig_id(link):
    m = re.search(r"instagram\.com/(?:[\w.]+/)?(?:reels?|p)/([\w-]+)", link or "")
    return m.group(1) if m else None


def list_rows():
    insp = get(action="inspiration")
    flag = flag_column(insp["head"])
    i = insp["head"].index(flag)
    todo = [r for r in insp["rows"] if r["values"][i].strip().upper() == "Y"]
    data = get()
    print("Inspiration columns:", insp["head"], "| add flag:", flag)
    print(f"\n{len(todo)} rows flagged Y:")
    for r in todo:
        print(f"  row {r['row']}: " + " | ".join(f"{h}={v}" for h, v in zip(insp["head"], r["values"]) if v))
    print("\nRecipes already in the sheet:", "; ".join(r["name"] for r in data["recipes"]))
    print("\nTypes: Heavy, Light, Quick, Breakfast, Dessert")
    print("Cuisines:", ", ".join(sorted({r["cuisine"] for r in data["recipes"] if r["cuisine"]})))
    print("Categories:", ", ".join(sorted({r.get("category", "") for r in data["recipes"]} - {""})))
    print("Aisles:", ", ".join(c["name"] for c in data["categories"]))
    print("\nIngredients (aisle):", "; ".join(f"{i['name']} ({i['category']})" for i in data["ingredients"]))


def add(path):
    spec = json.loads(Path(path).read_text(encoding="utf-8"))
    data = get()
    insp = get(action="inspiration")
    flag = flag_column(insp["head"])
    names = {r["name"].lower() for r in data["recipes"]}
    links = {ig_id(r["link"]) for r in data["recipes"] if ig_id(r["link"])}
    known = {i["name"].lower() for i in data["ingredients"]}
    new = {i["name"].lower() for i in spec.get("ingredients", [])}
    unknown = {n for r in spec["recipes"] for n in r["ingredients"] if n.lower() not in known | new}
    if unknown:
        sys.exit(f"Not in Ingredients (match a name, or list them under 'ingredients'): {sorted(unknown)}")

    def send(ops):
        ok = []
        for i in range(0, len(ops), 12):
            batch = ops[i:i + 12]
            res = http(API, {"key": KEY, "ops": batch})
            for op, result in zip(batch, res.get("results", [])):
                what = op.get("name") or op.get("recipe", {}).get("name") or f"row {op.get('row')} -> Added"
                print(("ok     " if result["ok"] else "FAILED ") + what, result.get("error") or "")
                ok.append(result["ok"])
        return ok

    send([{"op": "addIngredient", **i} for i in spec.get("ingredients", []) if i["name"].lower() not in known])
    adding, done = [], []
    for r in spec["recipes"]:
        if r["name"].lower() in names or (ig_id(r.get("link")) and ig_id(r.get("link")) in links):
            print(f"already in the sheet, just marking it: {r['name']}")
            done.append(r)
        else:
            adding.append(r)
    ops = [{"op": "saveRecipe", "original": "", "recipe": {**{k: r.get(k, "") for k in ("name", "type", "cuisine", "category", "notes", "link")},
                                                          "ingredients": r["ingredients"], "status": "Active"}} for r in adding]
    done += [r for r, ok in zip(adding, send(ops)) if ok]
    # only rows whose recipe is really in the sheet get marked
    send([{"op": "setInspiration", "row": r["row"], "column": flag, "value": "Added"} for r in done])


if __name__ == "__main__":
    if sys.argv[1:2] == ["list"]:
        list_rows()
    elif sys.argv[1:2] == ["add"] and len(sys.argv) == 3:
        add(sys.argv[2])
    else:
        sys.exit(__doc__)
