'use strict';

// ---- storage ----

const store = {
  get(k, fallback) {
    try {
      const v = localStorage.getItem('meals.' + k);
      return v ? JSON.parse(v) : fallback;
    } catch {
      return fallback;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem('meals.' + k, JSON.stringify(v));
    } catch {
      toast('Phone storage is full; changes may not be kept');
    }
  },
};

// My sheet's script (not secret: it refuses anything without the key)
const API = 'https://script.google.com/macros/s/AKfycbwoYwJ__9tUM32euRDWpEPRBHj5hUsivRKSe7slwcYJBlmRZZWWYA2y5g6b3PRbrUHt/exec';
const TYPES = ['Heavy', 'Light', 'Quick', 'Breakfast', 'Dessert'];
// placeholder colours: the background's bands, softened
const SWATCHES = ['#ffe3b8', '#c9e2f9', '#ffc9b6', '#e2d2fb', '#d3f4f8', '#ffd5bb'];
const EMPTY = { recipes: [], ingredients: [], categories: [], week: { recipes: [], weekly: true }, shop: { extras: [], ticked: [] } };

let config = store.get('config', null); // { key }
let snapshot = store.get('data', null); // last copy from the sheet
let queue = store.get('queue', []); // changes not yet sent
let lastSync = store.get('lastSync', null);
let data = EMPTY; // snapshot + queued changes
const SORTS = { az: 'A–Z', za: 'Z–A', type: 'Type', cuisine: 'Cuisine', category: 'Category', tier: 'Tier', newest: 'Newest' };
const ui = { type: 'All', cuisine: '', category: '', tier: '', aisle: '', staples: false, stapleNew: '', q: '', sort: SORTS[store.get('sort')] ? store.get('sort') : 'az', open: '', checkOpen: false, form: null, syncing: false, error: '' };

// ---- local copy of the sheet's changes (mirrors apps-script/Code.gs OPS) ----

function applyOp(d, op) {
  switch (op.op) {
    case 'saveRecipe': {
      const r = op.recipe;
      const i = op.original ? d.recipes.findIndex((x) => x.name === op.original) : -1;
      if (op.original && i < 0) return;   // deleted from the sheet meanwhile: don't bring it back
      if (i < 0 && d.recipes.some((x) => x.name === r.name)) return;
      const prev = i >= 0 ? d.recipes[i] : { photo: '' };
      const next = { ...prev, ...r, ingredients: [...r.ingredients] };
      if (i >= 0) d.recipes[i] = next;
      else d.recipes.push(next);
      if (op.original && op.original !== r.name) {
        d.week.recipes = d.week.recipes.map((n) => (n === op.original ? r.name : n));
      }
      break;
    }
    case 'deleteRecipe':
      d.recipes = d.recipes.filter((x) => x.name !== op.name);
      d.week.recipes = d.week.recipes.filter((n) => n !== op.name);
      break;
    case 'addIngredient':
      if (!d.ingredients.some((x) => x.name.toLowerCase() === op.name.toLowerCase())) {
        d.ingredients.push({ name: op.name, category: op.category, lowFodmap: '', staple: '' });
      }
      break;
    case 'setPhoto': {
      const r = d.recipes.find((x) => x.name === op.recipe);
      if (r) r.photo = op.id;
      break;
    }
    case 'removePhoto': {
      const r = d.recipes.find((x) => x.name === op.recipe);
      if (r) r.photo = '';
      break;
    }
    case 'setCategory': {
      const r = d.recipes.find((x) => x.name === op.recipe);
      if (r) r.category = op.category;
      break;
    }
    case 'setStaple': {
      const i = d.ingredients.find((x) => lc(x.name) === lc(op.name));
      if (i && op.on) i.staple = 'Weekly';
      else if (i && i.staple === 'Weekly') i.staple = '';
      break;
    }
    case 'setWeek':
      d.week = { recipes: [...op.recipes], weekly: op.weekly };
      break;
    case 'setShop':
      d.shop = { extras: [...op.extras], ticked: [...op.ticked] };
      break;
    case 'newWeek':   // older copies of the app
      d.week = { recipes: [], weekly: d.week.weekly };
      d.shop = { extras: [], ticked: [] };
      break;
  }
}

function rebuild() {
  data = structuredClone(snapshot || EMPTY);
  queue.forEach((op) => applyOp(data, op));
}

function act(op) {
  queue.push(op);
  store.set('queue', queue);
  rebuild();
  render();
  scheduleSync();
}

// ---- talking to the Apps Script ----

let syncTimer = null;
function scheduleSync(ms = 800) {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(sync, ms);
}

async function api(params, body) {
  const url = new URL(API);
  Object.entries(params || {}).forEach(([k, v]) => url.searchParams.set(k, v));
  const res = await fetch(url, body
    ? { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body) }
    : {});
  if (!res.ok) throw new Error('Sheet replied ' + res.status);
  let json;
  try {
    json = await res.json();
  } catch {
    throw new Error("that web app URL isn't the Meals script: check Settings");
  }
  if (json.error) throw new Error(json.error === 'bad key' ? 'Wrong key: check Settings' : json.error);
  return json;
}

async function sync() {
  if (!config || ui.syncing) return;
  ui.syncing = true;
  try {
    if (queue.length) {
      const sending = queue.slice();
      const { results } = await api(null, { key: config.key, ops: sending });
      queue = queue.slice(sending.length);
      store.set('queue', queue);
      const failed = results.map((r, i) => (r.ok ? null : describe(sending[i]) + ': ' + r.error)).filter(Boolean);
      if (failed.length) toast("Couldn't save\n" + failed.join('\n'));
    }
    snapshot = await api({ key: config.key });
    store.set('data', snapshot);
    lastSync = new Date().toISOString();
    store.set('lastSync', lastSync);
    ui.error = '';
  } catch (err) {
    ui.error = navigator.onLine ? err.message : '';
  }
  ui.syncing = false;
  rebuild();
  render(true);
  loadPhotos();
  if (queue.length && !ui.error && navigator.onLine) scheduleSync();
}

function describe(op) {
  return { saveRecipe: 'Recipe ' + op.recipe?.name, setPhoto: 'Photo', removePhoto: 'Removing photo', setStaple: 'Weekly staple ' + op.name, setCategory: 'Category for ' + op.recipe, addIngredient: 'Ingredient ' + op.name }[op.op] || op.op;
}

// ---- photos: kept in the sheet, cached on the phone ----

const photoUrls = {};
const PHOTO_CACHE = 'meals-photos';

function photoKey(id) {
  return new URL('photo/' + id, location.href).href;
}

async function cachePhoto(id, base64) {
  const blob = await (await fetch('data:image/jpeg;base64,' + base64)).blob();
  try {
    const cache = await caches.open(PHOTO_CACHE);
    await cache.put(photoKey(id), new Response(blob, { headers: { 'Content-Type': 'image/jpeg' } }));
  } catch { /* no cache in this browser: keep it in memory */ }
  photoUrls[id] = URL.createObjectURL(blob);
}

let loadingPhotos = false;
let photosAgain = false;
async function loadPhotos() {
  if (!('caches' in window)) return;
  if (loadingPhotos) {
    photosAgain = true;
    return;
  }
  loadingPhotos = true;
  photosAgain = false;
  try {
    const cache = await caches.open(PHOTO_CACHE);
    // let go of saved photos no recipe uses any more (replaced or removed)
    const live = new Set([...data.recipes.map((r) => r.photo), ...queue.map((o) => o.id)].filter(Boolean));
    if (data.recipes.length) {
      for (const req of await cache.keys()) {
        if (!live.has(req.url.split('/photo/')[1])) cache.delete(req);
      }
    }
    const missing = [];
    for (const r of data.recipes) {
      if (!r.photo || photoUrls[r.photo]) continue;
      const hit = await cache.match(photoKey(r.photo));
      if (hit) photoUrls[r.photo] = URL.createObjectURL(await hit.blob());
      else missing.push(r.photo);
    }
    showPhotos();
    if (config && navigator.onLine) {
      const pending = new Set(queue.filter((o) => o.op === 'setPhoto').map((o) => o.id));
      const ids = missing.filter((id) => !pending.has(id));
      const batches = [];
      for (let i = 0; i < ids.length; i += 6) batches.push(ids.slice(i, i + 6));
      // a few requests at once: each one takes the script a couple of seconds
      const worker = async () => {
        while (batches.length) {
          const { photos } = await api({ key: config.key, action: 'photos', ids: batches.shift().join(',') });
          for (const [id, b64] of Object.entries(photos)) await cachePhoto(id, b64);
          showPhotos();
        }
      };
      await Promise.all([worker(), worker(), worker(), worker()]);
    }
  } catch { /* try again next sync */ }
  loadingPhotos = false;
  if (photosAgain) loadPhotos();
}

function showPhotos() {
  // the edit form opened before its photo had loaded: draw it again now that it has
  const f = ui.form;
  if (route().name === 'edit' && f?.photo && photoUrls[f.photo] && !f.newPhoto && !f.removePhoto && !document.querySelector('.photo-slot img')) render();
  document.querySelectorAll('[data-photo]').forEach((el) => {
    const url = photoUrls[el.dataset.photo];
    if (url && el.tagName !== 'IMG') {
      const img = document.createElement('img');
      img.className = el.className.replace('empty', '').trim();
      img.src = url;
      img.alt = '';
      el.replaceWith(img);
    }
  });
}

// The whole picture, longest side 1000px (cards crop it to 4:3 on screen; the enlarged view shows all of it)
function resizePhoto(file) {
  return createImageBitmap(file).then((bmp) => {
    const scale = Math.min(1, 1000 / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.75).split(',')[1];
  });
}

// ---- derived data ----

const lc = (s) => s.toLowerCase();
const ingIndex = () => new Map(data.ingredients.map((i) => [lc(i.name), i]));
const recipeByName = (n) => data.recipes.find((r) => r.name === n);
const inWeek = (n) => data.week.recipes.includes(n);
const weekRecipes = () => data.week.recipes.map(recipeByName).filter(Boolean);
// aisles in shop order, then any used in Ingredients but missing from the Categories tab
const aisles = () => [...new Set([...data.categories.map((c) => c.name), ...data.ingredients.map((i) => i.category).filter(Boolean)])];
const cuisines = () => [...new Set(data.recipes.map((r) => r.cuisine).filter(Boolean))].sort();
const groups = () => [...new Set(data.recipes.map((r) => r.category).filter(Boolean))].sort();   // a recipe's category, e.g. Burgers
// tier-list order (S, A, B, ...), anything else after, no tier last
const tierRank = (t) => { if (!t) return 9; const i = 'SABCDEF'.indexOf(t[0].toUpperCase()); return i < 0 ? 8 : i; };
const tiers = () => [...new Set(data.recipes.map((r) => r.tier).filter(Boolean))].sort((a, b) => tierRank(a) - tierRank(b) || a.localeCompare(b));

function shopList() {
  const idx = ingIndex();
  const counts = new Map();
  const checks = new Set();
  for (const r of weekRecipes()) {
    for (const name of r.ingredients) {
      if (idx.get(lc(name))?.staple === 'Check') checks.add(name);
      else counts.set(name, (counts.get(name) || 0) + 1);
    }
  }
  if (data.week.weekly) {
    data.ingredients.filter((i) => i.staple === 'Weekly').forEach((i) => { if (!counts.has(i.name)) counts.set(i.name, 1); });
  }
  const extras = new Set(data.shop.extras);
  extras.forEach((n) => { if (!counts.has(n)) counts.set(n, 1); checks.delete(n); });
  const ticked = new Set(data.shop.ticked);
  const order = new Map(data.categories.map((c) => [c.name, c.order]));
  const sections = new Map();
  for (const [name, n] of counts) {
    const cat = idx.get(lc(name))?.category || 'Other';
    if (!sections.has(cat)) sections.set(cat, []);
    sections.get(cat).push({ name, qty: n > 1 ? '×' + n : '', done: ticked.has(name), extra: extras.has(name) });
  }
  const list = [...sections].map(([name, items]) => ({ name, items: items.sort((a, b) => a.name.localeCompare(b.name)) }))
    .sort((a, b) => (order.get(a.name) ?? (a.name === 'Other' ? 98 : 99)) - (order.get(b.name) ?? (b.name === 'Other' ? 98 : 99)));   // aisles missing from Categories (e.g. Kitchen goods) go last
  const total = counts.size;
  const left = [...counts.keys()].filter((n) => !ticked.has(n)).length;
  return { sections: list, checks: [...checks].sort(), total, left };
}

function suggestions() {
  const idx = ingIndex();
  const isStaple = (n) => !!idx.get(lc(n))?.staple;
  const freq = new Map();
  data.recipes.forEach((r) => r.ingredients.forEach((n) => freq.set(lc(n), (freq.get(lc(n)) || 0) + 1)));
  const buying = new Set(weekRecipes().flatMap((r) => r.ingredients).filter((n) => !isStaple(n)).map(lc));
  if (!buying.size) return [];
  return data.recipes
    .filter((r) => !inWeek(r.name))
    .map((r) => {
      const shared = r.ingredients.filter((n) => buying.has(lc(n)));
      return { r, shared, score: shared.reduce((s, n) => s + 1 / freq.get(lc(n)), 0) };
    })
    .filter((x) => x.shared.length)
    .sort((a, b) => b.score - a.score || a.r.name.localeCompare(b.r.name))
    .slice(0, 4);
}

// ---- rendering ----

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const enc = encodeURIComponent;

const ICON = {
  check: (c = 'currentColor', s = 20) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="${c}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12l5 5L20 7"/></svg>`,
  plus: (c = 'currentColor', s = 20) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="${c}" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>`,
  x: (s = 20) => `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>`,
  search: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#57534E" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg>',
  back: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 6l-6 6 6 6"/></svg>',
  down: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>',
  gear: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
  copy: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>',
  link: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1"/><path d="M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1"/></svg>',
};

function swatch(name) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) | 0;
  return SWATCHES[Math.abs(h) % SWATCHES.length];
}

function pic(r, cls) {
  if (r.photo && photoUrls[r.photo]) return `<img class="${cls}" src="${photoUrls[r.photo]}" alt="">`;
  const attr = r.photo ? ` data-photo="${esc(r.photo)}"` : '';
  return `<div class="${cls} empty"${attr} style="background:${swatch(r.name)}">${esc(r.name[0] || '')}</div>`;
}

const subline = (r) => [r.type, r.cuisine].filter(Boolean).join(' · ');

function card(r) {
  const on = inWeek(r.name);
  return `<div class="card">
    <a href="#recipe/${enc(r.name)}">${pic(r, 'pic')}
      <div class="meta"><div class="title">${esc(r.name)}</div><div class="small">${esc(subline(r)) || '&nbsp;'}</div></div></a>
    <button class="pick" data-act="toggleWeek" data-name="${esc(r.name)}" aria-pressed="${on}" aria-label="${on ? 'Remove ' + esc(r.name) + ' from' : 'Add ' + esc(r.name) + ' to'} this week">${on ? ICON.check() : ICON.plus()}</button>
  </div>`;
}

function route() {
  const [name, arg] = location.hash.slice(1).split('/');
  return { name: name || 'meals', arg: arg ? decodeURIComponent(arg) : '' };
}

function render(background = false) {
  const r = route();
  renderNav(r.name);
  renderBanner();
  // a background sync must not wipe a half-filled form
  if (background && (r.name === 'add' || r.name === 'edit' || r.name === 'settings')) return;
  if (!config && r.name !== 'settings') {
    location.hash = '#settings';
    return;
  }
  const focus = document.activeElement?.id;
  const sel = focus && document.activeElement.selectionStart;
  const app = document.getElementById('app');
  app.dataset.screen = r.name;
  app.innerHTML = (SCREENS[r.name] || SCREENS.meals)(r.arg);
  if (focus && document.getElementById(focus)) {
    const el = document.getElementById(focus);
    el.focus();
    if (sel != null && el.setSelectionRange) el.setSelectionRange(sel, sel);
  }
  showPhotos();
}

function renderNav(current) {
  const tab = { recipe: 'meals', edit: 'meals', add: 'add', settings: 'meals' }[current] || current;
  const n = data.week.recipes.length;
  const link = (id, label, icon, extra = '') =>
    `<a href="#${id}"${tab === id ? ' aria-current="page"' : ''}>${icon}${label}${extra}</a>`;
  document.getElementById('nav').innerHTML =
    link('meals', 'Meals', '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>') +
    link('week', 'This week', '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>', n ? `<span class="badge">${n}</span>` : '') +
    link('shop', 'Shop', '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M5 8h14l-1 12H6L5 8z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/></svg>') +
    link('add', 'Add', '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/></svg>');
}

function renderBanner() {
  const el = document.getElementById('banner');
  const waiting = queue.length ? `${queue.length} change${queue.length > 1 ? 's' : ''} waiting to sync` : '';
  let text = '';
  if (ui.error) text = `Sync failed: ${ui.error}${waiting ? ' · ' + waiting : ''}`;
  else if (!navigator.onLine) text = 'Offline' + (waiting ? ' · ' + waiting : ' · showing saved copy');
  el.textContent = text;
  el.className = ui.error ? 'error' : '';
  el.hidden = !text;
}

const SCREENS = {
  meals() {
    return `
      <div class="between" style="align-items:baseline">
        <h1>Meals</h1>
        <div class="row"><span class="sub">${data.recipes.length} recipes</span>
          <a class="icon-btn" href="#settings" aria-label="Settings">${ICON.gear}</a></div>
      </div>
      <label class="field">${ICON.search}<input id="q" type="search" placeholder="Search meals or ingredients" value="${esc(ui.q)}" data-input="search" aria-label="Search meals or ingredients"></label>
      <div class="scroller"><div class="seg">${['All', ...TYPES].map((t) => `<button data-act="type" data-v="${t}" aria-pressed="${ui.type === t}">${t}</button>`).join('')}</div></div>
      <div class="row" style="flex-wrap:wrap">
        ${menu('cuisine', 'Cuisine: ' + (ui.cuisine || 'Any'), [['', 'Any'], ...cuisines().map((c) => [c, c])], ui.cuisine)}
        ${groups().length ? menu('category', 'Category: ' + (ui.category || 'Any'), [['', 'Any'], ...groups().map((c) => [c, c])], ui.category) : ''}
        ${tiers().length ? menu('tier', 'Tier: ' + (ui.tier || 'Any'), [['', 'Any'], ...tiers().map((t) => [t, t])], ui.tier) : ''}
        ${menu('sort', 'Sort: ' + SORTS[ui.sort], Object.entries(SORTS), ui.sort)}
        ${ui.type !== 'All' || ui.cuisine || ui.category || ui.tier || ui.q ? `<button class="menu-btn" data-act="reset">${ICON.x(16)}Reset</button>` : ''}
      </div>
      <div id="grid">${mealsGrid()}</div>`;
  },

  recipe(name) {
    const r = recipeByName(name);
    if (!r) return `<a class="icon-btn back" href="#meals" aria-label="Back">${ICON.back}</a><p class="empty-state">That recipe isn't here any more.</p>`;
    const on = inWeek(r.name);
    return `
      <div class="between" style="align-items:center">
        <a class="icon-btn back" href="#meals" aria-label="Back">${ICON.back}</a>
        <a class="btn secondary" href="#edit/${enc(r.name)}">Edit</a>
      </div>
      ${r.photo ? `<button class="hero-btn" data-act="zoom" data-photo-id="${esc(r.photo)}" aria-label="Enlarge photo">${pic(r, 'hero')}</button>` : pic(r, 'hero')}
      <div><h1>${esc(r.name)}</h1><p class="sub">${esc([subline(r), r.category, r.tier && r.tier + ' tier'].filter(Boolean).join(' · '))}</p></div>
      <div class="row" style="flex-wrap:wrap">
        <button class="btn ${on ? 'secondary' : ''}" data-act="toggleWeek" data-name="${esc(r.name)}">${on ? ICON.check('currentColor', 18) + 'In this week' : ICON.plus('currentColor', 18) + 'Add to this week'}</button>
        ${r.link ? `<a class="btn secondary" href="${esc(openUrl(r.link))}" target="_blank" rel="noopener">${ICON.link}${/instagram\.com/.test(r.link) ? 'Open in Instagram' : 'Open link'}</a>` : ''}
      </div>
      ${r.ingredients.length ? `<div class="stack"><div class="label">Ingredients</div><div class="chips wrap">${r.ingredients.map((i) => `<span class="tag plain">${esc(i)}</span>`).join('')}</div></div>` : ''}
      ${r.notes ? `<div class="stack"><div class="label">Notes</div><div class="notes">${esc(r.notes)}</div></div>` : ''}`;
  },

  week() {
    const rs = weekRecipes();
    const shop = shopList();
    const weekly = data.ingredients.filter((i) => i.staple === 'Weekly').map((i) => i.name);
    const sugg = suggestions();
    const shared = [...new Set(sugg.flatMap((s) => s.shared))].slice(0, 3).map(lc);
    return `
      <div><h1>This week</h1><p class="sub">${rs.length} meal${rs.length === 1 ? '' : 's'} · ${shop.total} thing${shop.total === 1 ? '' : 's'} to buy</p></div>
      ${rs.length ? `<div class="box">${rs.map((r) => `
        <div class="item">
          <a href="#recipe/${enc(r.name)}">${pic(r, 'thumb')}</a>
          <a class="grow" href="#recipe/${enc(r.name)}"><div class="title">${esc(r.name)}</div><div class="small">${esc(subline(r))}</div></a>
          <button class="icon-btn" data-act="toggleWeek" data-name="${esc(r.name)}" aria-label="Remove ${esc(r.name)}">${ICON.x()}</button>
        </div>`).join('')}</div>`
        : '<div class="panel"><div class="grow small">Nothing picked yet. Tap + on a meal to add it.</div><a class="btn secondary" href="#meals">Meals</a></div>'}
      <div class="panel">
        <div class="grow"><div class="title">Weekly staples</div><div class="small">${weekly.length ? esc(listText(weekly)) : 'None yet'}</div></div>
        <button class="btn secondary" data-act="staples" aria-expanded="${ui.staples}">${ui.staples ? 'Done' : 'Edit'}</button>
        <button class="switch" role="switch" aria-checked="${data.week.weekly}" aria-label="Include weekly staples" data-act="weekly"></button>
      </div>
      ${ui.staples ? `<div class="panel" style="flex-direction:column;align-items:stretch">
        ${weekly.length ? `<div class="chips wrap">${weekly.map((n) => `<span class="tag">${esc(n)}<button data-act="unstaple" data-name="${esc(n)}" aria-label="Remove ${esc(n)}">${ICON.x(14)}</button></span>`).join('')}</div>` : ''}
        <form class="field" data-submit="staple" style="padding-right:4px">
          <input id="staple" type="text" placeholder="Add a weekly staple" aria-label="Add a weekly staple" autocomplete="off" list="staple-list">
          <button class="icon-btn add-extra" aria-label="Add staple">${ICON.plus('currentColor', 18)}</button>
          <datalist id="staple-list">${data.ingredients.filter((i) => i.staple !== 'Weekly').map((i) => `<option value="${esc(i.name)}">`).join('')}</datalist>
        </form>
        ${ui.stapleNew ? `<div><div class="small" style="margin-bottom:8px">Which aisle is "${esc(ui.stapleNew)}" in?</div>
          <div class="chips wrap">${aisles().map((c) => `<button class="chip" data-act="stapleCat" data-v="${esc(c)}">${esc(c)}</button>`).join('')}</div></div>` : ''}
      </div>` : ''}
      ${sugg.length ? `<div class="stack" style="gap:10px">
        <div><h2>Goes with this week</h2><p class="small">Uses up the ${esc(joinAnd(shared))} I'm buying</p></div>
        <div class="grid">${sugg.map((s) => card(s.r)).join('')}</div>
      </div>` : ''}
      ${rs.length || data.shop.extras.length ? '<button class="btn secondary block" data-act="resetWeek">Reset</button>' : ''}`;
  },

  shop() {
    const s = shopList();
    return `
      <div class="between">
        <div><h1>Shop</h1><p class="sub">${s.total ? `${s.left} of ${s.total} left · tap to tick off` : 'Nothing to buy yet'}</p></div>
        <button class="btn secondary" data-act="copy">${ICON.copy}Copy</button>
      </div>
      <form class="field" data-submit="extra" style="padding-right:4px">
        <input id="extra" type="text" placeholder="Add an extra item, e.g. ketchup" aria-label="Add an extra item" autocomplete="off" list="ing-list">
        <button class="icon-btn add-extra" aria-label="Add item">${ICON.plus('currentColor', 18)}</button>
        <datalist id="ing-list">${data.ingredients.map((i) => `<option value="${esc(i.name)}">`).join('')}</datalist>
      </form>
      <div class="stack" style="gap:10px">
        <div class="row">${menu('aisle', 'Browse: ' + (ui.aisle || 'pick an aisle'), [['', 'Close'], ...aisles().map((c) => [c, c])], ui.aisle)}</div>
        ${ui.aisle ? `<div class="chips wrap">${data.ingredients.filter((i) => i.category === ui.aisle).sort((a, b) => a.name.localeCompare(b.name)).map((i) => {
          const on = s.sections.some((sec) => sec.items.some((it) => it.name === i.name));
          return `<button class="chip" data-act="browse" data-name="${esc(i.name)}" aria-pressed="${on}">${on ? ICON.check('currentColor', 14) : ''}${esc(i.name)}</button>`;
        }).join('')}</div>` : ''}
      </div>
      ${s.sections.map((sec) => `<div>
        <div class="section-name">${esc(sec.name)}</div>
        <div class="box">${sec.items.map((it) => `
          <div class="tick" data-done="${it.done}">
            <button data-act="tick" data-name="${esc(it.name)}" aria-pressed="${it.done}">
              <span class="dot">${it.done ? ICON.check('#fff', 14) : ''}</span><span class="name">${esc(it.name)}</span><span class="qty">${it.qty}</span>
            </button>
            ${it.extra ? `<button class="icon-btn" data-act="unextra" data-name="${esc(it.name)}" aria-label="Remove ${esc(it.name)}">${ICON.x(16)}</button>` : ''}
          </div>`).join('')}</div>
      </div>`).join('')}
      ${s.checks.length ? `<div class="box check">
        <button class="check-head" data-act="checkOpen" aria-expanded="${ui.checkOpen}">
          <span class="grow"><span class="title" style="display:block">Check I have</span><span class="small">${esc(listText(s.checks))}</span></span>${ICON.down}
        </button>
        ${ui.checkOpen ? s.checks.map((n) => `<div class="item" style="padding-left:14px"><span class="grow">${esc(n)}</span><button class="need" data-act="need" data-name="${esc(n)}">Need it</button></div>`).join('') : ''}
      </div>` : ''}`;
  },

  add() {
    if (!ui.form || ui.form.original) ui.form = blankForm();
    return recipeForm();
  },

  edit(name) {
    if (!ui.form || ui.form.original !== name) {
      const r = recipeByName(name);
      if (!r) return SCREENS.recipe(name);
      ui.form = { ...blankForm(), ...structuredClone(r), original: r.name };
    }
    return recipeForm();
  },

  settings() {
    const c = config || { key: '' };
    return `
      <div class="row">${config ? `<a class="icon-btn back" href="#meals" aria-label="Back">${ICON.back}</a>` : ''}<h1>Settings</h1></div>
      ${config ? '' : '<p class="sub">Enter your key to connect to the sheet.</p>'}
      <form class="stack" style="gap:14px" data-submit="settings">
        <label class="stack"><span class="label">Key</span><input class="input" name="key" required value="${esc(c.key)}" autocomplete="off"></label>
        <button class="btn block">Save</button>
      </form>
      ${config ? `<div class="panel"><div class="grow small">${lastSync ? 'Last synced ' + esc(new Date(lastSync).toLocaleString()) : 'Not synced yet'}${queue.length ? ` · ${queue.length} waiting` : ''}</div>
        <button class="btn secondary" data-act="syncNow">Sync now</button></div>` : ''}
      ${config && data.sheetUrl ? `<a class="btn secondary block" href="${esc(data.sheetUrl)}" target="_blank" rel="noopener">${ICON.link}Open the Google Sheet</a>` : ''}`;
  },
};

// A dropdown in the app's style (the browser's own list looked out of place): a button, and when open a list
function menu(id, label, options, current, wide = false) {
  const open = ui.open === id;
  return `<div class="menu${wide ? ' wide' : ''}">
    <button class="menu-btn" data-act="menu" data-menu="${id}" aria-haspopup="listbox" aria-expanded="${open}">${esc(label)}${ICON.down}</button>
    ${open ? `<div class="menu-list" role="listbox">${options.map(([v, text]) =>
      `<button role="option" data-act="pick" data-menu="${id}" data-v="${esc(v)}" aria-selected="${v === current}">${esc(text)}</button>`).join('')}</div>` : ''}
  </div>`;
}

function mealsGrid() {
  const q = lc(ui.q.trim());
  let list = data.recipes.filter((r) =>
    (ui.type === 'All' || r.type === ui.type) &&
    (!ui.cuisine || r.cuisine === ui.cuisine) &&
    (!ui.tier || r.tier === ui.tier) &&
    (!ui.category || r.category === ui.category) &&
    (!q || lc(r.name).includes(q) || r.ingredients.some((i) => lc(i).includes(q))));
  if (!list.length) return `<p class="empty-state">${data.recipes.length ? 'No meals match.' : 'No recipes yet.'}</p>`;
  const byName = (a, b) => a.name.localeCompare(b.name);
  const rank = (r) => { const i = TYPES.indexOf(r.type); return i < 0 ? TYPES.length : i; };
  const sorts = {
    az: byName,
    za: (a, b) => byName(b, a),
    type: (a, b) => rank(a) - rank(b) || byName(a, b),
    cuisine: (a, b) => (a.cuisine || '~').localeCompare(b.cuisine || '~') || byName(a, b),
    category: (a, b) => (a.category || '~').localeCompare(b.category || '~') || byName(a, b),
    tier: (a, b) => tierRank(a.tier) - tierRank(b.tier) || (a.tier || '').localeCompare(b.tier || '') || byName(a, b),
    newest: (a, b) => data.recipes.indexOf(b) - data.recipes.indexOf(a),   // the sheet's newest rows are at the bottom
  };
  list.sort(sorts[ui.sort] || byName);
  return `<div class="grid">${list.map(card).join('')}</div>`;
}

function blankForm() {
  return { original: '', name: '', type: '', cuisine: '', category: '', tier: '', link: '', notes: '', ingredients: [], status: 'Active', photo: '', newPhoto: '', query: '', newIng: '' };
}

function recipeForm() {
  const f = ui.form;
  const photoSrc = f.newPhoto ? 'data:image/jpeg;base64,' + f.newPhoto : f.removePhoto ? '' : photoUrls[f.photo];
  const cs = cuisines();
  if (f.cuisine && !cs.includes(f.cuisine)) cs.push(f.cuisine);
  const gs = groups();
  if (f.category && !gs.includes(f.category)) gs.push(f.category);
  return `
    <div class="between" style="align-items:center">
      <div class="row">${f.original ? `<a class="icon-btn back" href="#recipe/${enc(f.original)}" aria-label="Back">${ICON.back}</a>` : ''}<h1>${f.original ? 'Edit recipe' : 'New recipe'}</h1></div>
      <button class="btn" data-act="save">Save</button>
    </div>
    <label class="photo-slot ${photoSrc ? 'has' : ''}">${photoSrc ? `<img src="${photoSrc}" alt="">` : 'Add photo'}
      <input type="file" accept="image/*" data-change="photo" aria-label="${photoSrc ? 'Change photo' : 'Add photo'}"></label>
    ${photoSrc ? '<button class="btn secondary" data-act="removePhoto" style="align-self:flex-start">Remove photo</button>' : ''}
    <label class="stack"><span class="label">Name</span><input id="f-name" class="input" value="${esc(f.name)}" data-input="form" data-field="name" autocomplete="off"></label>
    <label class="stack"><span class="label">Link (Instagram reel or web page)</span><input id="f-link" class="input" type="url" value="${esc(f.link)}" data-input="form" data-field="link" placeholder="https://www.instagram.com/reel/…"></label>
    <div class="stack"><div class="label">Type</div>
      <div class="scroller"><div class="seg">${TYPES.map((t) => `<button data-act="formType" data-v="${t}" aria-pressed="${f.type === t}">${t}</button>`).join('')}</div></div></div>
    ${tiers().length ? `<div class="stack"><div class="label">Tier</div>
      <div class="scroller"><div class="seg">${tiers().map((t) => `<button data-act="formTier" data-v="${esc(t)}" aria-pressed="${f.tier === t}">${esc(t)}</button>`).join('')}</div></div></div>` : ''}
    <div class="stack"><span class="label">Cuisine</span>
      ${menu('formCuisine', f.cuisine || 'None', [['', 'None'], ...cs.map((c) => [c, c]), ['__new', 'New cuisine…']], f.cuisine, true)}</div>
    <div class="stack"><span class="label">Category</span>
      ${menu('formCategory', f.category || 'None', [['', 'None'], ...gs.map((c) => [c, c]), ['__new', 'New category…']], f.category, true)}</div>
    <div class="stack"><label class="label" for="f-ing">Ingredients</label>
      ${f.ingredients.length ? `<div class="chips wrap">${f.ingredients.map((i) => `<span class="tag">${esc(i)}<button data-act="unIng" data-name="${esc(i)}" aria-label="Remove ${esc(i)}">${ICON.x(14)}</button></span>`).join('')}</div>` : ''}
      <div class="typeahead"><input id="f-ing" value="${esc(f.query)}" data-input="ingQuery" placeholder="Type an ingredient" autocomplete="off"><div id="ing-opts">${ingOptions()}</div></div>
    </div>
    <label class="stack"><span class="label">Notes</span><textarea id="f-notes" class="textarea" data-input="form" data-field="notes">${esc(f.notes)}</textarea></label>
    ${f.original ? '<button class="btn danger block" data-act="delete">Delete recipe</button>' : ''}`;
}

function ingOptions() {
  const f = ui.form;
  const q = lc(f.query.trim());
  if (f.newIng) {
    return `<div class="cats"><div class="small" style="margin-bottom:8px">Which aisle is "${esc(f.newIng)}" in?</div>
      <div class="chips wrap">${aisles().map((c) => `<button class="chip" data-act="newIngCat" data-v="${esc(c)}">${esc(c)}</button>`).join('')}</div></div>`;
  }
  if (!q) return '';
  const chosen = new Set(f.ingredients.map(lc));
  const hits = data.ingredients.filter((i) => lc(i.name).includes(q) && !chosen.has(lc(i.name)))
    .sort((a, b) => lc(b.name).startsWith(q) - lc(a.name).startsWith(q) || a.name.localeCompare(b.name)).slice(0, 6);
  const exact = data.ingredients.some((i) => lc(i.name) === q);
  return hits.map((i) => `<button class="opt" data-act="addIng" data-name="${esc(i.name)}"><span>${esc(i.name)}</span><span class="small">${esc(i.category)}</span></button>`).join('') +
    (exact ? '' : `<button class="opt new" data-act="newIng">${ICON.plus('currentColor', 16)}New ingredient "${esc(f.query.trim())}"</button>`);
}

// ---- actions ----

const ACTIONS = {
  type: (el) => { ui.type = el.dataset.v; render(); },
  reset: () => { Object.assign(ui, { type: 'All', cuisine: '', category: '', tier: '', q: '', open: '' }); render(); },
  toggleWeek: (el) => {
    const n = el.dataset.name;
    const recipes = inWeek(n) ? data.week.recipes.filter((x) => x !== n) : [...data.week.recipes, n];
    act({ op: 'setWeek', recipes, weekly: data.week.weekly });
  },
  weekly: () => act({ op: 'setWeek', recipes: data.week.recipes, weekly: !data.week.weekly }),
  resetWeek: () => {
    if (!confirm('Reset? This clears the week and the shopping list.')) return;
    act({ op: 'setWeek', recipes: [], weekly: data.week.weekly });
    act({ op: 'setShop', extras: [], ticked: [] });
  },
  tick: (el) => {
    const n = el.dataset.name;
    const t = new Set(data.shop.ticked);
    t.has(n) ? t.delete(n) : t.add(n);
    act({ op: 'setShop', extras: data.shop.extras, ticked: [...t] });
  },
  unextra: (el) => act({ op: 'setShop', extras: data.shop.extras.filter((x) => x !== el.dataset.name), ticked: data.shop.ticked.filter((x) => x !== el.dataset.name) }),
  browse: (el) => {
    const n = el.dataset.name;
    if (data.shop.extras.includes(n)) return ACTIONS.unextra(el);
    if (el.getAttribute('aria-pressed') === 'true') return toast(`${n} is already on the list from a meal`);
    act({ op: 'setShop', extras: [...data.shop.extras, n], ticked: data.shop.ticked.filter((x) => x !== n) });
  },
  staples: () => { ui.staples = !ui.staples; ui.stapleNew = ''; render(); },
  unstaple: (el) => act({ op: 'setStaple', name: el.dataset.name, on: false }),
  stapleCat: (el) => {
    const name = ui.stapleNew;
    ui.stapleNew = '';
    act({ op: 'addIngredient', name, category: el.dataset.v });
    act({ op: 'setStaple', name, on: true });
  },
  need: (el) => act({ op: 'setShop', extras: [...data.shop.extras, el.dataset.name], ticked: data.shop.ticked }),
  checkOpen: () => { ui.checkOpen = !ui.checkOpen; render(); },
  copy: async () => {
    const s = shopList();
    const text = s.sections.map((sec) => sec.name + '\n' + sec.items.filter((i) => !i.done).map((i) => '- ' + i.name + (i.qty ? ' ' + i.qty : '')).join('\n'))
      .filter((t) => t.includes('\n- ')).join('\n\n');
    try {
      await navigator.clipboard.writeText(text);
      toast('Copied');
    } catch {
      toast("Couldn't copy");
    }
  },
  formType: (el) => { ui.form.type = ui.form.type === el.dataset.v ? '' : el.dataset.v; render(); },
  formTier: (el) => { ui.form.tier = ui.form.tier === el.dataset.v ? '' : el.dataset.v; render(); },
  removePhoto: () => { ui.form.newPhoto = ''; ui.form.removePhoto = true; render(); },
  addIng: (el) => { ui.form.ingredients.push(el.dataset.name); ui.form.query = ''; render(); document.getElementById('f-ing')?.focus(); },
  unIng: (el) => { ui.form.ingredients = ui.form.ingredients.filter((i) => i !== el.dataset.name); render(); },
  newIng: () => { ui.form.newIng = ui.form.query.trim().replace(/,/g, ''); ui.form.newIng = ui.form.newIng[0].toUpperCase() + ui.form.newIng.slice(1); render(); },
  newIngCat: (el) => {
    const name = ui.form.newIng;
    act({ op: 'addIngredient', name, category: el.dataset.v });
    ui.form.ingredients.push(name);
    ui.form.newIng = '';
    ui.form.query = '';
    render();
  },
  save: () => {
    const f = ui.form;
    const name = f.name.trim().replace(/\s+/g, ' ');
    if (!name) return toast('Give it a name first');
    if (name !== f.original && recipeByName(name)) return toast(`"${name}" already exists`);
    const recipe = { name, type: f.type, cuisine: f.cuisine, category: f.category || '', tier: f.tier || '', ingredients: f.ingredients, notes: f.notes.trim(), link: cleanLink(f.link), status: f.status };
    act({ op: 'saveRecipe', original: f.original, recipe });
    if (f.removePhoto && !f.newPhoto && f.photo) act({ op: 'removePhoto', recipe: name });
    if (f.newPhoto) {
      const id = 'p' + Date.now().toString(36);
      cachePhoto(id, f.newPhoto).then(() => render());
      act({ op: 'setPhoto', id, recipe: name, data: f.newPhoto });
    }
    ui.form = null;
    location.hash = '#recipe/' + enc(name);
    toast('Saved');
  },
  delete: () => {
    if (!confirm(`Delete "${ui.form.original}"? This removes it from the sheet.`)) return;
    act({ op: 'deleteRecipe', name: ui.form.original });
    ui.form = null;
    location.hash = '#meals';
  },
  syncNow: () => { ui.error = ''; sync(); },
  menu: (el) => { ui.open = ui.open === el.dataset.menu ? '' : el.dataset.menu; render(); },
  pick: (el) => {
    const v = el.dataset.v;
    ui.open = '';
    if (el.dataset.menu === 'cuisine') ui.cuisine = v;
    if (el.dataset.menu === 'tier') ui.tier = v;
    if (el.dataset.menu === 'category') ui.category = v;
    if (el.dataset.menu === 'formCategory') {
      if (v !== '__new') ui.form.category = v;
      else {
        const c = (prompt('New category') || '').trim();
        if (c) ui.form.category = c[0].toUpperCase() + c.slice(1);
      }
    }
    if (el.dataset.menu === 'aisle') ui.aisle = v;
    if (el.dataset.menu === 'sort') { ui.sort = v; store.set('sort', v); }
    if (el.dataset.menu === 'formCuisine') {
      if (v !== '__new') ui.form.cuisine = v;
      else {
        const c = (prompt('New cuisine') || '').trim();
        if (c) ui.form.cuisine = c[0].toUpperCase() + c.slice(1);
      }
    }
    render();
  },
  zoom: (el) => {
    const url = photoUrls[el.dataset.photoId];
    if (!url) return;
    const z = document.getElementById('zoom');
    z.querySelector('img').src = url;
    z.hidden = false;
  },
  unzoom: () => { document.getElementById('zoom').hidden = true; },
};

const INPUTS = {
  search: (el) => { ui.q = el.value; document.getElementById('grid').innerHTML = mealsGrid(); showPhotos(); },
  form: (el) => { ui.form[el.dataset.field] = el.value; },
  ingQuery: (el) => { ui.form.query = el.value; ui.form.newIng = ''; document.getElementById('ing-opts').innerHTML = ingOptions(); },
};

const CHANGES = {
  photo: async (el) => {
    const file = el.files[0];
    if (!file) return;
    try {
      ui.form.newPhoto = await resizePhoto(file);
      ui.form.removePhoto = false;
    } catch {
      toast("Couldn't read that photo");
    }
    render();
  },
};

const SUBMITS = {
  extra: (form) => {
    const input = form.querySelector('input');
    const raw = input.value.trim();
    if (!raw) return;
    const known = data.ingredients.find((i) => lc(i.name) === lc(raw));
    const name = known ? known.name : raw[0].toUpperCase() + raw.slice(1);
    if (!data.shop.extras.includes(name)) act({ op: 'setShop', extras: [...data.shop.extras, name], ticked: data.shop.ticked.filter((x) => x !== name) });
    document.getElementById('extra')?.focus();
  },
  staple: (form) => {
    const raw = form.querySelector('input').value.trim().replace(/,/g, '');
    if (!raw) return;
    const known = data.ingredients.find((i) => lc(i.name) === lc(raw));
    if (!known) { ui.stapleNew = raw[0].toUpperCase() + raw.slice(1); return render(); }   // new: ask which aisle first
    ui.stapleNew = '';
    act({ op: 'setStaple', name: known.name, on: true });
    document.getElementById('staple')?.focus();
  },
  settings: (form) => {
    config = { key: form.key.value.trim() };
    store.set('config', config);
    ui.error = '';
    location.hash = '#meals';
    sync();
  },
};

document.addEventListener('click', (e) => {
  if (ui.open && !e.target.closest('.menu')) {
    ui.open = '';
    render();
  }
  const el = e.target.closest('[data-act]');
  if (el) ACTIONS[el.dataset.act]?.(el, e);
});
document.addEventListener('input', (e) => INPUTS[e.target.dataset.input]?.(e.target));
document.addEventListener('change', (e) => CHANGES[e.target.dataset.change]?.(e.target));
document.addEventListener('submit', (e) => {
  e.preventDefault();
  SUBMITS[e.target.dataset.submit]?.(e.target);
});

// ---- helpers ----

let toastTimer;
function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
}

function listText(names) {
  return names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ');
}

function joinAnd(xs) {
  return xs.length > 1 ? xs.slice(0, -1).join(', ') + ' and ' + xs[xs.length - 1] : xs[0] || '';
}

function cleanLink(link) {
  const m = String(link || '').match(/https?:\/\/\S+/);
  if (!m) return '';
  try {
    const url = new URL(m[0]);
    if (/instagram\.com$/.test(url.hostname)) url.search = ''; // drop share tracking (?igsh=…)
    return url.href;
  } catch {
    return '';
  }
}

// On Android, an intent link opens the Instagram app directly (falls back to the web).
function openUrl(link) {
  const url = new URL(link);
  if (!/instagram\.com$/.test(url.hostname) || !/Android/i.test(navigator.userAgent)) return link;
  return `intent://${url.host}${url.pathname}#Intent;scheme=https;package=com.instagram.android;S.browser_fallback_url=${enc(link)};end`;
}

// ---- start ----

function start() {
  // One-off setup link: …/#setup?key=<key> (after #, so the key never reaches a server)
  if (location.hash.startsWith('#setup?')) {
    const s = new URLSearchParams(location.hash.slice(7));
    if (s.get('key')) {
      config = { key: s.get('key') };
      store.set('config', config);
    }
    history.replaceState(null, '', location.pathname + '#meals');
  }
  const params = new URLSearchParams(location.search);
  // Shared from another app (e.g. Instagram > Share > Meals): start a new recipe with the link
  const shared = [params.get('url'), params.get('text'), params.get('title')].filter(Boolean).join(' ');
  if (shared && cleanLink(shared)) {
    ui.form = { ...blankForm(), link: cleanLink(shared) };
    history.replaceState(null, '', location.pathname + '#add');
  } else if (params.toString()) {
    history.replaceState(null, '', location.pathname + location.hash);
  }

  rebuild();
  render();
  loadPhotos();
  sync();

  // the list screens remember where they were scrolled to, so closing a recipe lands back in the same place
  const scrolls = {};
  let shown = route().name;
  window.addEventListener('hashchange', () => {
    if (['meals', 'week', 'shop'].includes(shown)) scrolls[shown] = window.scrollY;
    shown = route().name;
    ACTIONS.unzoom();
    render();
    window.scrollTo(0, scrolls[shown] || 0);
  });
  document.addEventListener('keydown', (e) => {
    // Enter in the ingredient box takes the exact match, else the top suggestion, else offers a new ingredient
    if (e.key === 'Enter' && e.target.id === 'f-ing') {
      e.preventDefault();
      const q = lc(ui.form.query.trim());
      if (!q || ui.form.newIng) return;
      const exact = data.ingredients.find((i) => lc(i.name) === q);
      if (exact && !ui.form.ingredients.some((i) => lc(i) === q)) return ACTIONS.addIng({ dataset: { name: exact.name } });
      if (exact) { ui.form.query = ''; return render(); }   // already in the list
      const top = document.querySelector('#ing-opts [data-act=addIng]');
      return top ? ACTIONS.addIng(top) : ACTIONS.newIng();
    }
    if (e.key !== 'Escape') return;
    ACTIONS.unzoom();
    if (ui.open) { ui.open = ''; render(); }
  });
  // the wrapped site's moving background, on a computer only (on a phone it would cost battery for little)
  if (matchMedia('(hover: hover) and (pointer: fine) and (min-width: 900px)').matches) {
    const s = document.createElement('script');
    s.src = 'backdrop.js';
    document.body.append(s);
  }
  window.addEventListener('online', () => sync());
  window.addEventListener('offline', () => renderBanner());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
}

start();
