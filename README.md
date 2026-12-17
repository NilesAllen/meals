# Meals

A phone web app for planning the week's meals and shopping for them. The data lives in my Google Sheet; the app (hosted on GitHub Pages) reaches it only through an Apps Script web app that needs a key.

- `index.html`, `app.js`, `app.css`: the app (no build step, no dependencies).
- `sw.js`, `manifest.webmanifest`, `icons/`: installable, works offline. Bump `VERSION` in `sw.js` when `index.html` changes.
- `apps-script/`: the script bound to the sheet (`Code.gs`, `appsscript.json`).

## Sheet tabs

Recipes, Ingredients, Categories hold the data. The script adds Week, Shop, Settings, History (meals had, for "Not had lately") and Photos (each photo as text split across cells, so everything stays in the one sheet).

## Setup

1. **Sheet**: File › Import › Upload `Meals_import.xlsx` › *Replace spreadsheet*.
2. **Script**: Extensions › Apps Script. Paste `Code.gs`. In Project Settings tick *Show "appsscript.json"*, then paste `appsscript.json`. Save.
3. **Key**: pick `setup` in the function list › Run › allow access (Advanced › Go to … if Google warns). Copy the key from the log.
4. **Deploy**: Deploy › New deployment › Web app; Execute as *Me*; Who has access *Anyone*. Copy the web app URL.
5. **Phone**: open https://nilesallen.github.io/meals/ in Chrome, enter the key, then ⋮ › *Add to Home screen* › *Install*. (The web app URL is set in `app.js`; update it there if the script is ever redeployed as a new deployment.)

After changing `Code.gs`: Deploy › Manage deployments › edit › *New version* (keeps the same URL).
