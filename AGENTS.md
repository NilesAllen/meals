# Meals

My meal planner: a web app on my Pixel 9a over a Google Sheet that holds the data.
Screens: Meals (photo grid, filter by type / cuisine, add to this week), This week (picked meals, weekly staples, suggestions that share ingredients), Shop (list in aisle order, tick off, extras, "Check I have" staples), New recipe (quick to fill: name, type, cuisine, ingredients picked from the Ingredients tab as I type, optional link e.g. an Instagram reel that opens in the Instagram app).
Mock-up: https://claude.ai/artifact/VKbhyiJMyyDQD5bDq5mJHk

## Layout
- Repo https://github.com/NilesAllen/meals (public, so GitHub Pages hosts it free). Workspace folder above it (`../`) holds the repo and, if needed, `../meals_venv/` (kept outside the repo so backups skip it).
- Data lives in the Google Sheet (Recipes, Ingredients with category, low FODMAP and staple, Categories with shop order; plus Week, Shop, Settings, Photos tabs the script adds). Photos are stored in the sheet too, so the script needs access to that one sheet only (`@OnlyCurrentDoc`). The app reaches the sheet only through that script, which rejects requests without my key. The app works offline and syncs when back online.
- No build step: plain HTML/CSS/JS served by GitHub Pages. Setup steps in README.md.
- Script changes: Claude deploys `apps-script/` itself with clasp (installed in `../clasp-cli`, linked by `../.clasp.json`, logged in on this PC). From the workspace: `clasp-cli/node_modules/.bin/clasp push -f`, then `clasp deploy -i <the deployment id in app.js's API URL> -d Meals` (keeps the same URL). Never create a new deployment.
- Later: an Ideas list of new recipes to approve. No history of meals had: I don't want it.
- Source of the original data: `D:/My Drive/Backup/Spreadsheets/Current/Excel/Misc/Meals.xlsm` — read-only, never modify it.

## Rules
- Be concise: short answers, high level first, detail only when I ask. No long multi-section replies.
- I don't want third-party services where avoidable, and I own my data.
- The data isn't personal: Claude may read/write the sheet (e.g. via the script and key). It must never be public or editable by others.
- Never commit secrets (the key) or my data. Commit or push only when I ask.
- Never re-add a recipe I've deleted from the sheet. Photos in meals_pics with no recipe are deliberate: skip them, don't make recipes for them unless I ask.
