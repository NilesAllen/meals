/**
 * Meals API: the app's only way into this spreadsheet.
 * @OnlyCurrentDoc
 *
 * Setup: run setup() once, copy the key from the log, then Deploy > New deployment >
 * Web app, Execute as: Me, Who has access: Anyone. Every request must carry the key.
 */

const TABS = {
  Week: ['Recipe'],
  Shop: ['Item', 'Extra', 'Ticked'],
  Settings: ['Setting', 'Value'],
  Photos: ['Id', 'Recipe', 'Data'],
};
const CHUNK = 45000; // a cell holds 50,000 characters; photos are split across cells

function setup() {
  const props = PropertiesService.getScriptProperties();
  let key = props.getProperty('KEY');
  if (!key) {
    key = Utilities.getUuid().replace(/-/g, '');
    props.setProperty('KEY', key);
  }
  ensureTabs_();
  Logger.log('Your key: ' + key);
}

function doGet(e) {
  return respond_(() => {
    checkKey_(e.parameter.key);
    if (e.parameter.action === 'photos') {
      return { photos: getPhotos_(String(e.parameter.ids || '').split(',').filter(String)) };
    }
    if (e.parameter.action === 'inspiration') return inspiration_();
    return getAll_();
  });
}

function doPost(e) {
  return respond_(() => {
    const body = JSON.parse(e.postData.contents);
    checkKey_(body.key);
    const lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      ensureTabs_();
      const results = body.ops.map((op) => {
        try {
          return { ok: true, value: OPS[op.op](op) || null };
        } catch (err) {
          return { ok: false, error: String(err.message || err) };
        }
      });
      SpreadsheetApp.flush();
      return { results };
    } finally {
      lock.releaseLock();
    }
  });
}

function respond_(fn) {
  let out;
  try {
    out = fn();
  } catch (err) {
    out = { error: String(err.message || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function checkKey_(key) {
  const real = PropertiesService.getScriptProperties().getProperty('KEY');
  if (!real || key !== real) throw new Error('bad key');
}

// ---- reading ----

function getAll_() {
  ensureTabs_();
  const recipes = rows_('Recipes').map((r) => ({
    name: str_(r.Name),
    type: str_(r.Type),
    cuisine: str_(r.Cuisine),
    ingredients: splitList_(r.Ingredients),
    notes: str_(r.Notes),
    link: str_(r.Link),
    photo: str_(r.Photo),
    tier: str_(r.Tier || r.tier),
    category: str_(r.Category),
    status: str_(r.Status) || 'Active',
  })).filter((r) => r.name);
  const ingredients = rows_('Ingredients').map((r) => ({
    name: str_(r.Name),
    category: str_(r.Category),
    lowFodmap: str_(r['Low FODMAP']),
    staple: str_(r.Staple),
  })).filter((r) => r.name);
  const categories = rows_('Categories').map((r) => ({ name: str_(r.Category), order: Number(r['Shop order']) || 99 }))
    .filter((c) => c.name).sort((a, b) => a.order - b.order);
  const settings = {};
  rows_('Settings').forEach((r) => { settings[str_(r.Setting)] = str_(r.Value); });
  const shop = rows_('Shop');
  return {
    sheetUrl: SpreadsheetApp.getActive().getUrl(),
    recipes,
    ingredients,
    categories,
    week: { recipes: rows_('Week').map((r) => str_(r.Recipe)).filter(String), weekly: settings['Weekly staples'] !== 'Off' },
    shop: {
      extras: shop.filter((r) => str_(r.Extra) === 'Y').map((r) => str_(r.Item)),
      ticked: shop.filter((r) => str_(r.Ticked) === 'Y').map((r) => str_(r.Item)),
    },
  };
}

function getPhotos_(ids) {
  // read the id column, then only the rows asked for (reading every photo each time was slow)
  const out = {};
  const sheet = sheet_('Photos');
  const all = column_(sheet, 1);
  ids.forEach((id) => {
    const i = all.indexOf(id);
    if (i >= 0) out[id] = sheet.getRange(i + 2, 3, 1, sheet.getLastColumn() - 2).getValues()[0].join('');
  });
  return out;
}

// my Inspiration tab (ideas to review), read by tools/inspiration.py
function inspiration_() {
  const values = sheet_('Inspiration').getDataRange().getValues();
  const head = values.shift().map(str_);
  return { head, rows: values.map((r, i) => ({ row: i + 2, values: r.map(str_) })) };
}

// ---- writing ----

const OPS = {
  saveRecipe(op) {
    const r = op.recipe;
    const name = clean_(r.name);
    if (!name) throw new Error('A recipe needs a name');
    const sheet = sheet_('Recipes');
    if (r.category !== undefined) ensureColumn_(sheet, 'Category');
    const head = header_(sheet);
    const names = column_(sheet, head.Name);
    const existing = names.indexOf(name);
    const original = op.original ? names.indexOf(op.original) : -1;
    if (existing >= 0 && existing !== original) throw new Error('"' + name + '" already exists');
    // editing a recipe deleted from the sheet meanwhile: never bring it back
    if (op.original && original < 0) throw new Error('"' + op.original + '" was deleted from the sheet');
    const values = {
      Name: name, Type: r.type || '', Cuisine: clean_(r.cuisine), Ingredients: (r.ingredients || []).join(', '),
      Notes: r.notes || '', Link: clean_(r.link), Status: r.status || 'Active',
    };
    if (r.category !== undefined) values.Category = clean_(r.category);
    if (r.tier !== undefined) values[head.tier && !head.Tier ? 'tier' : 'Tier'] = clean_(r.tier);
    if (original < 0) {
      sheet.appendRow(head.$names.map((h) => (h in values ? values[h] : '')));
      return;
    }
    Object.keys(values).forEach((k) => { if (head[k]) sheet.getRange(original + 2, head[k]).setValue(values[k]); });
    if (op.original !== name) renameEverywhere_(op.original, name);
  },

  deleteRecipe(op) {
    const sheet = sheet_('Recipes');
    const i = column_(sheet, header_(sheet).Name).indexOf(op.name);
    if (i >= 0) sheet.deleteRow(i + 2);
    deleteRowsWhere_('Week', 1, op.name);
    deleteRowsWhere_('Photos', 2, op.name);
  },

  addIngredient(op) {
    const name = clean_(op.name).replace(/,/g, '');
    if (!name) throw new Error('An ingredient needs a name');
    const sheet = sheet_('Ingredients');
    const head = header_(sheet);
    const lower = column_(sheet, head.Name).map((n) => n.toLowerCase());
    if (lower.indexOf(name.toLowerCase()) >= 0) return;
    const row = head.$names.map(() => '');
    row[head.Name - 1] = name;
    if (head.Category) row[head.Category - 1] = op.category || '';
    sheet.appendRow(row);
  },

  setPhoto(op) {
    if (column_(sheet_('Recipes'), header_(sheet_('Recipes')).Name).indexOf(op.recipe) < 0) throw new Error('No recipe called "' + op.recipe + '"');
    deleteRowsWhere_('Photos', 2, op.recipe);
    const chunks = [];
    for (let i = 0; i < op.data.length; i += CHUNK) chunks.push(op.data.slice(i, i + CHUNK));
    const sheet = sheet_('Photos');
    sheet.appendRow([op.id, op.recipe].concat(chunks));
    const recipes = sheet_('Recipes');
    const head = header_(recipes);
    const i = column_(recipes, head.Name).indexOf(op.recipe);
    if (i >= 0 && head.Photo) recipes.getRange(i + 2, head.Photo).setValue(op.id);
  },

  removePhoto(op) {
    deleteRowsWhere_('Photos', 2, op.recipe);
    const recipes = sheet_('Recipes');
    const head = header_(recipes);
    const i = column_(recipes, head.Name).indexOf(op.recipe);
    if (i >= 0 && head.Photo) recipes.getRange(i + 2, head.Photo).setValue('');
  },

  setCategory(op) {
    const sheet = sheet_('Recipes');
    ensureColumn_(sheet, 'Category');
    const head = header_(sheet);
    const i = column_(sheet, head.Name).indexOf(op.recipe);
    if (i < 0) throw new Error('No recipe called "' + op.recipe + '"');
    sheet.getRange(i + 2, head.Category).setValue(clean_(op.category));
  },

  setInspiration(op) {
    // one cell of the Inspiration tab, e.g. the add flag set to 'Added' once the recipe is in
    const sheet = sheet_('Inspiration');
    const col = header_(sheet)[op.column];
    if (!col) throw new Error('No column "' + op.column + '" in Inspiration');
    if (!(op.row >= 2 && op.row <= sheet.getLastRow())) throw new Error('No row ' + op.row + ' in Inspiration');
    sheet.getRange(op.row, col).setValue(op.value);
  },

  setStaple(op) {
    // the Staple column: 'Weekly' on or off for one ingredient (a 'Check' staple becomes Weekly when turned on)
    const sheet = sheet_('Ingredients');
    const head = header_(sheet);
    const i = column_(sheet, head.Name).map((n) => n.toLowerCase()).indexOf(String(op.name).toLowerCase());
    if (i < 0 || !head.Staple) throw new Error('No ingredient called "' + op.name + '"');
    const cell = sheet.getRange(i + 2, head.Staple);
    if (op.on) cell.setValue('Weekly');
    else if (str_(cell.getValue()) === 'Weekly') cell.setValue('');
  },

  setWeek(op) {
    replaceRows_('Week', op.recipes.map((r) => [r]));
    setSetting_('Weekly staples', op.weekly ? 'On' : 'Off');
  },

  setShop(op) {
    const items = {};
    op.extras.forEach((x) => { items[x] = [x, 'Y', '']; });
    op.ticked.forEach((x) => { items[x] = items[x] || [x, '', '']; items[x][2] = 'Y'; });
    replaceRows_('Shop', Object.keys(items).map((k) => items[k]));
  },

  newWeek() {
    // kept for older copies of the app: clears the week and shop list, no history
    replaceRows_('Week', []);
    replaceRows_('Shop', []);
  },
};

function renameEverywhere_(from, to) {
  ['Week', 'Photos'].forEach((tab) => {
    const sheet = sheet_(tab);
    const col = tab === 'Week' ? 1 : 2;
    if (sheet.getLastRow() < 2) return;
    const range = sheet.getRange(2, col, sheet.getLastRow() - 1, 1);
    range.setValues(range.getValues().map((r) => [r[0] === from ? to : r[0]]));
  });
}

// ---- helpers ----

function ensureTabs_() {
  const ss = SpreadsheetApp.getActive();
  Object.keys(TABS).forEach((name) => {
    if (!ss.getSheetByName(name)) {
      const s = ss.insertSheet(name);
      s.getRange(1, 1, 1, TABS[name].length).setValues([TABS[name]]).setFontWeight('bold');
      s.setFrozenRows(1);
    }
  });
}

function ensureColumn_(sheet, name) {
  const names = header_(sheet).$names;
  if (names.indexOf(name) < 0) sheet.getRange(1, names.length + 1).setValue(name).setFontWeight('bold');
}

function sheet_(name) {
  const s = SpreadsheetApp.getActive().getSheetByName(name);
  if (!s) throw new Error('Missing tab: ' + name);
  return s;
}

function header_(sheet) {
  const names = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(str_);
  const head = { $names: names };
  names.forEach((n, i) => { if (n) head[n] = i + 1; });
  return head;
}

function rows_(name) {
  const sheet = sheet_(name);
  const values = sheet.getDataRange().getValues();
  const head = values.shift().map(str_);
  return values.map((row) => {
    const o = {};
    head.forEach((h, i) => { o[h] = row[i]; });
    return o;
  });
}

function column_(sheet, col) {
  if (sheet.getLastRow() < 2) return [];
  return sheet.getRange(2, col, sheet.getLastRow() - 1, 1).getValues().map((r) => str_(r[0]));
}

function replaceRows_(name, rows) {
  const sheet = sheet_(name);
  if (sheet.getLastRow() > 1) sheet.getRange(2, 1, sheet.getLastRow() - 1, sheet.getLastColumn()).clearContent();
  if (rows.length) sheet.getRange(2, 1, rows.length, rows[0].length).setValues(rows);
}

function deleteRowsWhere_(name, col, value) {
  const sheet = sheet_(name);
  const vals = column_(sheet, col);
  for (let i = vals.length - 1; i >= 0; i--) if (vals[i] === value) sheet.deleteRow(i + 2);
}

function setSetting_(key, value) {
  const sheet = sheet_('Settings');
  const i = column_(sheet, 1).indexOf(key);
  if (i >= 0) sheet.getRange(i + 2, 2).setValue(value);
  else sheet.appendRow([key, value]);
}

function str_(v) {
  return v === null || v === undefined ? '' : String(v).trim();
}

function clean_(v) {
  return str_(v).replace(/\s+/g, ' ');
}

function splitList_(v) {
  return str_(v).split(',').map((s) => s.trim()).filter(String);
}
