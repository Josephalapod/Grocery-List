const APP_VERSION = 'v1.9.0';

const CATEGORIES = [
  { id: 'produce', name: 'Produce', color: '#3B9E3F', defaults: ['Bananas', 'Apples', 'Spinach', 'Tomatoes', 'Onions'] },
  { id: 'dairy', name: 'Dairy & Eggs', color: '#2979C9', defaults: ['Milk', 'Eggs', 'Butter', 'Shredded Cheese'] },
  { id: 'meat', name: 'Meat & Seafood', color: '#D43D2F', defaults: ['Chicken Breast', 'Ground Beef'] },
  { id: 'bakery', name: 'Bakery & Bread', color: '#E8960C', defaults: ['Sliced Bread', 'Tortillas'] },
  { id: 'pantry', name: 'Pantry & Dry Goods', color: '#7B3FA0', defaults: ['Rice', 'Pasta', 'Olive Oil', 'Canned Tomatoes'] },
  { id: 'frozen', name: 'Frozen', color: '#0097A7', defaults: ['Frozen Veggies', 'Ice Cream'] },
  { id: 'beverages', name: 'Beverages', color: '#E67B09', defaults: ['Coffee', 'Orange Juice'] },
  { id: 'snacks', name: 'Snacks', color: '#C62757', defaults: ['Chips', 'Granola Bars'] },
  { id: 'household', name: 'Household & Other', color: '#546E7A', defaults: ['Paper Towels', 'Dish Soap'] },
];

let state = loadState();
let collapsed = {};

// --- Settings (persisted in localStorage) ---
let settings = loadSettings();

// Apply dark mode ASAP to avoid a flash of light theme
if (settings.darkMode) document.body.classList.add('dark');

function loadSettings() {
  let s = null;
  try {
    const saved = localStorage.getItem('grocerySettings');
    if (saved) s = JSON.parse(saved);
  } catch(e) {}
  s = s || {};
  // Fill in any keys added in later versions
  if (s.sinkChecked === undefined) s.sinkChecked = false;
  if (s.darkMode === undefined) s.darkMode = false;
  if (s.categoryOrder === undefined) s.categoryOrder = null;
  if (!s.categoryOverrides || typeof s.categoryOverrides !== 'object') s.categoryOverrides = {};  // normKey → category id
  if (!s.nameOverrides || typeof s.nameOverrides !== 'object') s.nameOverrides = {};          // normKey → display name
  if (!Array.isArray(s.staples)) s.staples = [];
  if (!s.purchaseOverrides || typeof s.purchaseOverrides !== 'object') s.purchaseOverrides = {};
  if (!s.parseFixes || typeof s.parseFixes !== 'object') s.parseFixes = {};                       // parsed name → corrected name
  if (s.reviewRecipes === undefined) s.reviewRecipes = true;   // normKey → what to buy                                               // normKeys auto-checked from recipes
  return s;
}

function saveSettings() {
  const json = JSON.stringify(settings);
  try { localStorage.setItem('grocerySettings', json); } catch(e) {}
  if (typeof idbSet === 'function') idbSet('grocerySettings', json);
  notifyCloud();
}

// Multiply a quantity string by a factor: "1 ½ cup" × 2 → "3 cup", "4" × 0.5 → "2"
function scaleQty(qty, factor) {
  if (!qty || !factor || factor === 1) return qty || '';
  const p = parseQty(qty);
  if (!p || !p.amount) return qty;
  const unit = normalizeUnit(p.unit);
  const amt = p.amount * factor;
  return unit ? `${formatAmount(amt)} ${unit}` : formatAmount(amt);
}

// Effective multiplier for a recipe (user's chosen scale, default 1)
function recipeFactor(recipe) {
  const f = parseFloat(recipe.scale);
  return (f > 0 && isFinite(f)) ? f : 1;
}

// Returns categories in the user's custom order (falls back to default order)
function orderedCategories() {
  if (!settings.categoryOrder || !Array.isArray(settings.categoryOrder)) return CATEGORIES.slice();
  const byId = {};
  CATEGORIES.forEach(c => { byId[c.id] = c; });
  const ordered = [];
  settings.categoryOrder.forEach(id => { if (byId[id]) { ordered.push(byId[id]); delete byId[id]; } });
  // Append any categories not in the saved order (e.g. if categories were added later)
  CATEGORIES.forEach(c => { if (byId[c.id]) ordered.push(c); });
  return ordered;
}

function moveCategory(catId, direction) {
  const order = orderedCategories().map(c => c.id);
  const idx = order.indexOf(catId);
  if (idx === -1) return;
  const newIdx = idx + direction;
  if (newIdx < 0 || newIdx >= order.length) return;
  [order[idx], order[newIdx]] = [order[newIdx], order[idx]];
  settings.categoryOrder = order;
  saveSettings();
  render();
}

// --- Durable storage layer (IndexedDB + localStorage mirror) ---
// IndexedDB survives "clear cached files" and is much harder to lose than localStorage.
// We write to both so reads are instant (localStorage) but data is durable (IndexedDB).
let idb = null;

function openIDB() {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open('groceryAppDB', 1);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains('kv')) {
          db.createObjectStore('kv');
        }
      };
      req.onsuccess = (e) => { idb = e.target.result; resolve(idb); };
      req.onerror = () => resolve(null);
    } catch(e) { resolve(null); }
  });
}

function idbSet(key, value) {
  if (!idb) return;
  try {
    const tx = idb.transaction('kv', 'readwrite');
    tx.objectStore('kv').put(value, key);
  } catch(e) {}
}

function idbGet(key) {
  return new Promise((resolve) => {
    if (!idb) { resolve(null); return; }
    try {
      const tx = idb.transaction('kv', 'readonly');
      const req = tx.objectStore('kv').get(key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => resolve(null);
    } catch(e) { resolve(null); }
  });
}

// Durable write: mirror to both localStorage (fast) and IndexedDB (durable)
function durableSet(key, jsonString) {
  try { localStorage.setItem(key, jsonString); } catch(e) {}
  idbSet(key, jsonString);
}

function loadState() {
  try {
    const saved = localStorage.getItem('groceryList');
    if (saved) return JSON.parse(saved);
  } catch(e) {}
  return initState();
}

function initState() {
  const s = {};
  CATEGORIES.forEach(cat => {
    s[cat.id] = cat.defaults.map(name => ({ name, qty: '', checked: false, id: uid() }));
  });
  return s;
}

function saveState() {
  durableSet('groceryList', JSON.stringify(state));
  notifyCloud();
}

function uid() {
  return Math.random().toString(36).substr(2, 9);
}

// --- Recipes ---
let recipes = loadRecipes();
let recipesCollapsed = false;

function loadRecipes() {
  try {
    const saved = localStorage.getItem('groceryRecipes');
    if (saved) return JSON.parse(saved);
  } catch(e) {}
  return [];
}

function saveRecipes() {
  durableSet('groceryRecipes', JSON.stringify(recipes));
  notifyCloud();
}

function getDomain(url) {
  try {
    const u = new URL(url);
    return u.hostname.replace('www.', '');
  } catch(e) {
    return url;
  }
}

// ============================================================
// RECIPE IMPORT — fetch, parse, review
// ============================================================
// Every saved ingredient keeps the original line from the site (`raw`), plus any
// corrections made on the review screen (`fix`). Parser improvements re-run on `raw`,
// then the corrections are re-applied, so fixes to the parser reach old recipes too.

function normalizeRecipeUrl(u) {
  u = String(u || '').trim();
  if (!u) return '';
  return /^https?:\/\//i.test(u) ? u : 'https://' + u;
}

// Parse one original line into an ingredient, applying the user's corrections
function ingredientFromRaw(raw, fix) {
  raw = String(raw || '').replace(/\s+/g, ' ').trim();
  const p = parseIngredientString(raw);
  let name = p.name || '';
  let qty = p.qty ? formatQtyString(p.qty) : '';
  // Name corrections the user made on earlier recipes ("c. ketchup" → "ketchup")
  const learned = settings.parseFixes && settings.parseFixes[name.toLowerCase()];
  if (learned) name = learned;
  let skip = !name || name.length < 2 || shouldExcludeIngredient(name) || isJustUnit(name);
  let category = name ? categorizeIngredient(name, qty) : 'pantry';
  // "1 tbsp chopped parsley" is fresh even though it's measured by the spoon
  if (category === 'pantry' && /^(parsley|cilantro|basil|mint|dill|chives?|rosemary|thyme|sage|oregano|tarragon)$/i.test(name)
      && /\b(fresh|chopped|minced|torn|leaves|sprigs?|finely)\b/i.test(raw) && !/\bdried\b/i.test(raw)) {
    category = 'produce';
  }
  const ing = { raw, name, qty, category, skip };
  if (fix && typeof fix === 'object' && Object.keys(fix).length) {
    if (typeof fix.name === 'string' && fix.name) ing.name = fix.name;
    if (typeof fix.qty === 'string') ing.qty = fix.qty;
    if (fix.category) ing.category = fix.category;
    if (typeof fix.skip === 'boolean') ing.skip = fix.skip;
    ing.fix = fix;
  }
  return ing;
}

function linesToIngredients(lines) {
  return (lines || [])
    .map(l => decodeEntities(String(l || '')).replace(/^[\s•\-*▢☐□✓·]+/, '').trim())
    .filter(l => l.length > 1 && !/^(for the|for )[^,]*:$/i.test(l) && !/:$/.test(l))
    .map(l => ingredientFromRaw(l));
}

// Find a recipe in a page's HTML: JSON-LD first, then common recipe-plugin markup
function recipeFromHtml(html) {
  if (!html || typeof html !== 'string') return null;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  let data = null;
  doc.querySelectorAll('script[type="application/ld+json"]').forEach(el => {
    if (data) return;
    const txt = el.textContent || '';
    let parsed = null;
    try { parsed = JSON.parse(txt); }
    catch (e) { try { parsed = JSON.parse(txt.replace(/[\u0000-\u001F]+/g, ' ')); } catch (e2) {} }
    if (!parsed) return;
    const found = findRecipeInJsonLd(parsed);
    if (found && found.ingredients && found.ingredients.length) data = found;
  });
  if (!data) data = extractFromHtml(doc);
  if (!data || !data.ingredients || !data.ingredients.length) return null;
  if (!data.title) {
    const og = doc.querySelector('meta[property="og:title"]');
    data.title = (og && og.getAttribute('content')) || (doc.querySelector('title') || {}).textContent || '';
  }
  data.title = decodeEntities(String(data.title || '')).replace(/\s+/g, ' ').trim();
  return data;
}

// Returns { title, ingredients: [original lines], servings } or null
async function fetchRecipeFromUrl(url, onStatus) {
  const say = (m) => { try { onStatus && onStatus(m); } catch (e) {} };
  const timed = (ms) => (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? AbortSignal.timeout(ms) : undefined;

  // 1. Your own recipe proxy (Cloudflare Worker) — most reliable when set up
  if (window.RECIPE_PROXY) {
    try {
      say('Fetching recipe…');
      const r = await fetch(`${window.RECIPE_PROXY.replace(/\/$/, '')}/?url=${encodeURIComponent(url)}`, { signal: timed(25000) });
      if (r.ok) {
        const j = await r.json();
        if (j.recipe && Array.isArray(j.recipe.ingredients) && j.recipe.ingredients.length) {
          return { title: j.recipe.title || '', ingredients: j.recipe.ingredients, servings: parseServings(j.recipe.servings) };
        }
        if (j.html) { const res = recipeFromHtml(j.html); if (res) return res; }
        if (j.markdown) { const res = extractFromMarkdown(j.markdown); if (res && res.ingredients.length) return res; }
      }
    } catch (e) { /* fall through to public proxies */ }
  }

  // 2. Public proxies — keep going until one actually yields a recipe
  const proxies = [
    { url: u => `https://r.jina.ai/${u}`, type: 'html', headers: { 'X-Return-Format': 'html' } },
    { url: u => `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(u)}`, type: 'html' },
    { url: u => `https://corsproxy.io/?url=${encodeURIComponent(u)}`, type: 'html' },
    { url: u => `https://api.allorigins.win/raw?url=${encodeURIComponent(u)}`, type: 'html' },
    { url: u => `https://api.allorigins.win/get?url=${encodeURIComponent(u)}`, type: 'json' },
    { url: u => `https://r.jina.ai/${u}`, type: 'md', headers: { 'X-Return-Format': 'markdown' } },
  ];
  for (let i = 0; i < proxies.length; i++) {
    const p = proxies[i];
    say(i === 0 ? 'Fetching recipe…' : `Trying another way (${i + 1} of ${proxies.length})…`);
    try {
      const resp = await fetch(p.url(url), { signal: timed(15000), headers: p.headers || {} });
      if (!resp.ok) continue;
      let text = await resp.text();
      if (p.type === 'json') { try { text = JSON.parse(text).contents || ''; } catch (e) { continue; } }
      if (p.type === 'md') {
        const res = extractFromMarkdown(text);
        if (res && res.ingredients && res.ingredients.length) return res;
        continue;
      }
      if (text && text.length > 500) {
        const res = recipeFromHtml(text);
        if (res) return res;
      }
    } catch (e) { /* next */ }
  }
  return null;
}

function addRecipeDirect({ title, url, servings, ings }) {
  recipes.push({
    title: title || 'Untitled Recipe',
    url: url || '',
    id: uid(),
    active: true,
    ingredients: ings.map(storedIngredient),
    servings: servings || null,
    scale: 1,
  });
  saveRecipes();
  rebuildGroceryList();
  renderRecipes();
  render();
}

// What gets saved for one ingredient
function storedIngredient(i) {
  const o = { name: i.name || '', qty: i.qty || '', category: i.category || 'pantry' };
  if (i.raw) o.raw = i.raw;
  if (i.skip) o.skip = true;
  if (i.fix && Object.keys(i.fix).length) o.fix = i.fix;
  return o;
}

async function startAddRecipe(rawUrl) {
  const url = normalizeRecipeUrl(rawUrl);
  if (!url) return;
  const existing = recipes.find(r => r.url === url);
  if (existing) { showToast('Already saved — opening it'); openRecipeEditor(existing); return; }
  const reviewOn = settings.reviewRecipes !== false;
  const token = {};
  if (reviewOn) openReview({ mode: 'new', state: 'loading', url, title: '', servings: null, ings: [], status: 'Fetching recipe…', token });
  else showToast('Fetching recipe…');

  const res = await fetchRecipeFromUrl(url, (m) => { if (review && review.token === token) { review.status = m; renderReview(); } });

  if (reviewOn && (!review || review.token !== token)) return;   // cancelled while loading
  if (!res) {
    if (reviewOn) { review.state = 'failed'; renderReview(); }
    else openReview({ mode: 'new', state: 'failed', url, title: '', servings: null, ings: [], token });
    return;
  }
  const ings = linesToIngredients(res.ingredients);
  if (reviewOn) {
    Object.assign(review, { state: 'ready', title: res.title || '', servings: res.servings || null, ings });
    renderReview();
  } else {
    addRecipeDirect({ title: res.title, url, servings: res.servings, ings });
    showToast(`Added "${res.title || 'recipe'}" — ${ings.filter(i => !i.skip).length} ingredients`);
  }
}

function openRecipeEditor(recipe) {
  const ings = (recipe.ingredients || []).map(i =>
    i.raw ? ingredientFromRaw(i.raw, i.fix) : { name: i.name, qty: i.qty, category: i.category, skip: !!i.skip });
  openReview({ mode: 'edit', recipeId: recipe.id, state: 'ready', url: recipe.url, title: recipe.title, servings: recipe.servings || null, ings });
}

// ---------- review sheet ----------
var review = null;

function openReview(r) {
  review = r;
  renderReview();
  document.getElementById('reviewOverlay').classList.add('open');
  document.getElementById('reviewSheet').classList.add('open');
}
function closeReview() {
  review = null;
  document.getElementById('reviewOverlay').classList.remove('open');
  document.getElementById('reviewSheet').classList.remove('open');
}

function escHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function renderReview() {
  const body = document.getElementById('reviewBody');
  if (!body || !review) return;
  const r = review;
  const domain = r.url ? getDomain(r.url) : '';
  let html = '';

  if (r.state === 'loading') {
    html = `
      <div class="rv-head"><div class="rv-title">Getting recipe…</div></div>
      <p class="rv-sub">${escHtml(domain)}</p>
      <div class="rv-loading"><div class="rv-spinner"></div><span>${escHtml(r.status || 'Fetching recipe…')}</span></div>
      <div class="sheet-btns"><button class="btn-cancel" data-act="cancel">Cancel</button></div>`;
  } else if (r.state === 'failed' || r.state === 'paste') {
    const failed = r.state === 'failed';
    html = `
      <div class="rv-head"><div class="rv-title">${failed ? 'Couldn’t read this site' : 'Paste ingredients'}</div></div>
      ${failed ? `<p class="rv-sub">${escHtml(domain)} blocked every way the app tried to fetch it. Open the recipe, copy its ingredient list, and paste it here — one ingredient per line.</p>` : '<p class="rv-sub">Copy the ingredient list from any recipe and paste it here, one ingredient per line.</p>'}
      <label class="sheet-label">Recipe name</label>
      <input class="sheet-input" data-f="title" value="${escHtml(r.title)}" placeholder="e.g. Chicken Fajitas">
      <label class="sheet-label">Ingredients</label>
      <textarea class="rv-paste" data-f="paste" placeholder="1 lb chicken breast&#10;2 tbsp olive oil&#10;1 red bell pepper, sliced">${escHtml(r.pasteText || '')}</textarea>
      <div class="sheet-btns">
        <button class="btn-cancel" data-act="cancel">Cancel</button>
        ${failed && r.url ? '<button class="btn-cancel" data-act="retry">Try again</button>' : ''}
        <button class="sheet-save" data-act="parse">Read ingredients</button>
      </div>`;
  } else {
    const included = r.ings.filter(i => !i.skip && i.name).length;
    const catOpts = (sel) => CATEGORIES.map(c => `<option value="${c.id}"${c.id === sel ? ' selected' : ''}>${escHtml(c.name)}</option>`).join('');
    html = `
      <div class="rv-head">
        <div class="rv-title">${r.mode === 'edit' ? 'Edit recipe' : 'Review recipe'}</div>
        ${domain ? `<span class="rv-domain">${escHtml(domain)}</span>` : ''}
      </div>
      <div class="rv-meta">
        <input class="sheet-input rv-title-in" data-f="title" value="${escHtml(r.title)}" placeholder="Recipe name">
        <input class="sheet-input rv-serv-in" data-f="servings" inputmode="numeric" value="${r.servings ? escHtml(r.servings) : ''}" placeholder="Serves">
      </div>
      <p class="rv-sub">${included} of ${r.ings.length} ingredients will go on the list. Tap a name, amount, or aisle to fix it — the app remembers name and aisle fixes for future recipes.</p>
      <div class="rv-list">
        ${r.ings.map((i, idx) => `
          <div class="rv-row${i.skip ? ' skipped' : ''}" data-i="${idx}">
            <input type="checkbox" class="rv-check" data-i="${idx}" ${i.skip ? '' : 'checked'} aria-label="Include">
            <div class="rv-main">
              <div class="rv-line1">
                <input class="rv-name" data-i="${idx}" value="${escHtml(i.name)}" placeholder="ingredient">
                <input class="rv-qty" data-i="${idx}" value="${escHtml(i.qty)}" placeholder="qty">
              </div>
              <div class="rv-line2">
                <select class="rv-cat" data-i="${idx}">${catOpts(i.category)}</select>
                ${i.raw ? `<span class="rv-raw" title="Original line">${escHtml(i.raw)}</span>` : ''}
              </div>
            </div>
          </div>`).join('')}
      </div>
      <button class="rv-link" data-act="addrow">+ Add ingredient</button>
      ${r.mode === 'edit' && /^https?:/.test(r.url || '') ? '<button class="rv-link" data-act="refetch">↻ Re-fetch from site</button>' : ''}
      <div class="sheet-btns">
        <button class="btn-cancel" data-act="cancel">Cancel</button>
        <button class="sheet-save" data-act="save">${r.mode === 'edit' ? 'Save changes' : `Add ${included} ingredient${included === 1 ? '' : 's'}`}</button>
      </div>`;
  }
  body.innerHTML = html;
}

// One delegated handler for everything inside the review sheet
function setupReviewHandlers() {
  const body = document.getElementById('reviewBody');
  if (!body || body.dataset.wired) return;
  body.dataset.wired = '1';

  body.addEventListener('input', (e) => {
    if (!review) return;
    const t = e.target, i = t.dataset.i !== undefined ? +t.dataset.i : null;
    if (t.dataset.f === 'title') review.title = t.value;
    else if (t.dataset.f === 'servings') review.servings = parseInt(t.value, 10) || null;
    else if (t.dataset.f === 'paste') review.pasteText = t.value;
    else if (i !== null && review.ings[i]) {
      const ing = review.ings[i];
      ing.fix = ing.fix || {};
      if (t.classList.contains('rv-name')) { ing.name = t.value; ing.fix.name = t.value.trim(); }
      if (t.classList.contains('rv-qty')) { ing.qty = t.value; ing.fix.qty = t.value.trim(); }
    }
  });

  body.addEventListener('change', (e) => {
    if (!review) return;
    const t = e.target, i = t.dataset.i !== undefined ? +t.dataset.i : null;
    if (i === null || !review.ings[i]) return;
    const ing = review.ings[i];
    ing.fix = ing.fix || {};
    if (t.classList.contains('rv-check')) {
      ing.skip = !t.checked; ing.fix.skip = ing.skip;
      t.closest('.rv-row').classList.toggle('skipped', ing.skip);
      const btn = body.querySelector('[data-act="save"]');
      const n = review.ings.filter(x => !x.skip && x.name).length;
      if (btn && review.mode !== 'edit') btn.textContent = `Add ${n} ingredient${n === 1 ? '' : 's'}`;
      const sub = body.querySelector('.rv-sub');
      if (sub) sub.firstChild.textContent = sub.firstChild.textContent.replace(/^\d+ of \d+/, `${n} of ${review.ings.length}`);
    }
    if (t.classList.contains('rv-cat')) { ing.category = t.value; ing.fix.category = t.value; }
  });

  body.addEventListener('click', async (e) => {
    const act = e.target.closest('[data-act]');
    if (!act || !review) return;
    const a = act.dataset.act;
    if (a === 'cancel') { closeReview(); return; }
    if (a === 'retry') { const u = review.url; closeReview(); startAddRecipe(u); return; }
    if (a === 'parse') {
      const lines = (review.pasteText || '').split(/\r?\n/);
      const ings = linesToIngredients(lines);
      if (!ings.length) { showToast('Paste at least one ingredient'); return; }
      review.ings = ings; review.state = 'ready';
      if (!review.title) review.title = review.url ? getDomain(review.url) : '';
      renderReview(); return;
    }
    if (a === 'addrow') {
      review.ings.push({ name: '', qty: '', category: 'produce', skip: false });
      renderReview();
      const names = body.querySelectorAll('.rv-name');
      if (names.length) names[names.length - 1].focus();
      return;
    }
    if (a === 'refetch') {
      const r = review, url = r.url;
      r.state = 'loading'; r.status = 'Fetching recipe…'; renderReview();
      const res = await fetchRecipeFromUrl(url, (m) => { if (review === r) { r.status = m; renderReview(); } });
      if (review !== r) return;
      if (!res) { r.state = 'ready'; renderReview(); showToast('Couldn’t reach the site — nothing changed'); return; }
      // Keep corrections for lines that are still the same
      const oldFixes = {};
      r.ings.forEach(i => { if (i.raw && i.fix) oldFixes[i.raw] = i.fix; });
      r.ings = linesToIngredients(res.ingredients).map(i => oldFixes[i.raw] ? ingredientFromRaw(i.raw, oldFixes[i.raw]) : i);
      if (res.servings && !r.servings) r.servings = res.servings;
      r.state = 'ready'; renderReview(); showToast('Updated from site — review and save');
      return;
    }
    if (a === 'save') saveReview();
  });
}

function saveReview() {
  const r = review;
  if (!r) return;
  const ings = r.ings.filter(i => (i.name || '').trim() || i.raw);
  if (!ings.some(i => !i.skip && (i.name || '').trim())) { showToast('Include at least one ingredient'); return; }

  // Remember corrections for future recipes
  let settingsChanged = false;
  ings.forEach(i => {
    if (!i.fix) return;
    if (i.raw && i.fix.name) {
      const parsed = (parseIngredientString(i.raw).name || '').toLowerCase();
      if (parsed && parsed !== i.fix.name.toLowerCase()) { settings.parseFixes = settings.parseFixes || {}; settings.parseFixes[parsed] = i.fix.name; settingsChanged = true; }
    }
    if (i.fix.category && i.name) {
      const key = normalizeIngredientName(i.name);
      if (key && settings.categoryOverrides[key] !== i.fix.category) { settings.categoryOverrides[key] = i.fix.category; settingsChanged = true; }
    }
  });
  // Drop empty fix objects
  ings.forEach(i => {
    if (!i.fix) return;
    Object.keys(i.fix).forEach(k => { if (i.fix[k] === '' && k !== 'qty') delete i.fix[k]; });
    if (!Object.keys(i.fix).length) delete i.fix;
  });
  if (settingsChanged) saveSettings();

  const title = (r.title || '').trim() || 'Untitled Recipe';
  if (r.mode === 'edit') {
    const rec = recipes.find(x => x.id === r.recipeId);
    if (rec) {
      rec.title = title;
      rec.servings = r.servings || null;
      rec.ingredients = ings.map(storedIngredient);
      saveRecipes(); rebuildGroceryList(); renderRecipes(); render();
      showToast('Recipe updated');
    }
  } else {
    addRecipeDirect({ title, url: r.url, servings: r.servings, ings });
    showToast(`Added "${title}"`);
  }
  closeReview();
}

// ---------- shared from another app (Android share menu) ----------
function handleShareLaunch() {
  const q = new URLSearchParams(location.search);
  if (!q.has('share')) return;
  const text = [q.get('url'), q.get('text'), q.get('title')].filter(Boolean).join(' ');
  history.replaceState(null, '', location.pathname);
  const m = text.match(/https?:\/\/[^\s"'<>]+/i);
  if (!m) { showToast('Nothing to add — share a recipe page link'); return; }
  recipesCollapsed = false;
  renderRecipes();
  startAddRecipe(m[0].replace(/[),.]+$/, ''));
}

function setRecipeScale(recipe, factor) {
  recipe.scale = Math.round(factor * 100) / 100;
  saveRecipes();
  if (recipe.active) rebuildGroceryList();
  renderRecipes();
  render();
}

function renderRecipes() {
  const container = document.getElementById('recipesSection');
  container.innerHTML = '';

  const section = document.createElement('div');
  section.className = 'recipes-section';

  // Header
  const header = document.createElement('div');
  header.className = 'recipes-header' + (recipesCollapsed ? ' collapsed' : '');
  header.innerHTML = `
    <h2>📖 Recipes</h2>
    <span class="cat-chevron">▾</span>
  `;
  header.onclick = () => {
    recipesCollapsed = !recipesCollapsed;
    renderRecipes();
  };
  section.appendChild(header);

  if (!recipesCollapsed) {
    const body = document.createElement('div');
    body.className = 'recipes-body';

    // Recipe cards
    if (recipes.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'recipe-empty';
      empty.textContent = 'No recipes yet — add one below!';
      body.appendChild(empty);
    }

    recipes.forEach((recipe, idx) => {
      const card = document.createElement('div');
      card.className = 'recipe-card';

      // Toggle button (add/remove ingredients)
      const toggle = document.createElement('button');
      toggle.className = 'recipe-toggle' + (recipe.active ? ' active' : '');
      toggle.innerHTML = recipe.active ? '✓' : '+';
      toggle.style.color = recipe.active ? '#fff' : '#ABABAB';
      toggle.onclick = (e) => {
        e.stopPropagation();
        recipe.active = !recipe.active;
        saveRecipes();
        rebuildGroceryList();
        renderRecipes();
        render();
      };
      card.appendChild(toggle);

      const info = document.createElement('div');
      info.className = 'recipe-info';
      info.style.cursor = 'pointer';

      const title = document.createElement('div');
      title.className = 'recipe-title';
      title.textContent = recipe.title;
      info.appendChild(title);

      const url = document.createElement('div');
      url.className = 'recipe-url';
      url.textContent = getDomain(recipe.url);
      info.appendChild(url);

      info.onclick = () => {
        window.open(recipe.url, '_blank');
      };

      // Servings / scale control
      const scaleRow = document.createElement('div');
      scaleRow.className = 'recipe-scale';
      scaleRow.onclick = (e) => e.stopPropagation();
      const factor = recipeFactor(recipe);
      const base = recipe.servings;
      const minus = document.createElement('button'); minus.textContent = '−';
      const plus = document.createElement('button'); plus.textContent = '+';
      const val = document.createElement('span'); val.className = 'scale-val';
      if (base) {
        const target = Math.max(1, Math.round(base * factor));
        val.textContent = `Serves ${target}`;
        minus.onclick = () => setRecipeScale(recipe, Math.max(1, target - 1) / base);
        plus.onclick = () => setRecipeScale(recipe, (target + 1) / base);
      } else {
        val.textContent = `Scale ${factor % 1 === 0 ? factor : factor.toFixed(1)}×`;
        minus.onclick = () => setRecipeScale(recipe, Math.max(0.5, factor - 0.5));
        plus.onclick = () => setRecipeScale(recipe, factor + 0.5);
      }
      scaleRow.appendChild(minus); scaleRow.appendChild(val); scaleRow.appendChild(plus);
      if (factor !== 1) {
        const reset = document.createElement('button');
        reset.textContent = '↺'; reset.title = 'Reset';
        reset.onclick = () => setRecipeScale(recipe, 1);
        scaleRow.appendChild(reset);
      }
      info.appendChild(scaleRow);

      card.appendChild(info);

      const edit = document.createElement('button');
      edit.className = 'recipe-edit';
      edit.textContent = '✎';
      edit.title = 'Edit ingredients';
      edit.onclick = (e) => { e.stopPropagation(); openRecipeEditor(recipe); };
      card.appendChild(edit);

      const del = document.createElement('button');
      del.className = 'recipe-delete';
      del.textContent = '×';
      del.onclick = (e) => {
        e.stopPropagation();
        const wasActive = recipe.active;
        recipes.splice(idx, 1);
        saveRecipes();
        if (wasActive) {
          rebuildGroceryList();
          render();
        }
        renderRecipes();
      };
      card.appendChild(del);

      body.appendChild(card);
    });

    // Add recipe form
    const form = document.createElement('div');
    form.className = 'recipe-add-form';

    const row1 = document.createElement('div');
    row1.className = 'recipe-add-row';
    const urlInput = document.createElement('input');
    urlInput.className = 'recipe-add-input';
    urlInput.type = 'url';
    urlInput.placeholder = 'Paste recipe URL...';
    urlInput.setAttribute('enterkeyhint', 'done');
    row1.appendChild(urlInput);

    const addBtn = document.createElement('button');
    addBtn.className = 'recipe-add-btn';
    addBtn.textContent = 'Add';
    row1.appendChild(addBtn);
    form.appendChild(row1);

    const links = document.createElement('div');
    links.className = 'recipe-add-links';
    const pasteLink = document.createElement('div');
    pasteLink.className = 'bulk-add-toggle';
    pasteLink.textContent = '✎ Paste ingredients instead';
    const bulkToggle = document.createElement('div');
    bulkToggle.className = 'bulk-add-toggle';
    bulkToggle.textContent = '+ Bulk add';
    links.appendChild(pasteLink);
    links.appendChild(bulkToggle);
    form.appendChild(links);

    // Bulk add container (hidden by default)
    const bulkContainer = document.createElement('div');
    bulkContainer.style.display = 'none';
    const bulkTextarea = document.createElement('textarea');
    bulkTextarea.className = 'bulk-textarea';
    bulkTextarea.placeholder = 'Paste one URL per line...\n\nhttps://example.com/recipe-1\nhttps://example.com/recipe-2';
    bulkContainer.appendChild(bulkTextarea);
    const bulkRow = document.createElement('div');
    bulkRow.className = 'recipe-add-row';
    bulkRow.style.marginTop = '8px';
    const bulkBtn = document.createElement('button');
    bulkBtn.className = 'recipe-add-btn';
    bulkBtn.style.width = '100%';
    bulkBtn.textContent = 'Add All Recipes';
    bulkRow.appendChild(bulkBtn);
    bulkContainer.appendChild(bulkRow);
    const bulkStatusEl = document.createElement('div');
    bulkStatusEl.className = 'recipe-status';
    bulkStatusEl.style.display = 'none';
    bulkContainer.appendChild(bulkStatusEl);
    form.appendChild(bulkContainer);

    bulkToggle.onclick = () => {
      const isOpen = bulkContainer.style.display !== 'none';
      bulkContainer.style.display = isOpen ? 'none' : 'block';
      bulkToggle.textContent = isOpen ? '+ Bulk add' : '− Hide bulk add';
    };
    pasteLink.onclick = () => openReview({ mode: 'new', state: 'paste', url: normalizeRecipeUrl(urlInput.value || ''), title: '', servings: null, ings: [] });

    bulkBtn.onclick = async () => {
      const urls = bulkTextarea.value.split('\n').map(l => l.trim()).filter(l => l.length > 5).map(normalizeRecipeUrl);
      if (!urls.length) return;
      bulkBtn.classList.add('loading'); bulkBtn.textContent = '...';
      const failed = []; let added = 0, skipped = 0;
      bulkStatusEl.className = 'recipe-status'; bulkStatusEl.style.display = 'block';
      for (let i = 0; i < urls.length; i++) {
        bulkStatusEl.textContent = `Fetching ${i + 1} of ${urls.length}...`;
        if (recipes.some(r => r.url === urls[i])) { skipped++; continue; }
        const res = await fetchRecipeFromUrl(urls[i]);
        if (res) { addRecipeDirect({ title: res.title, url: urls[i], servings: res.servings, ings: linesToIngredients(res.ingredients) }); added++; }
        else failed.push(urls[i]);
        if (i < urls.length - 1) await new Promise(r => setTimeout(r, 800));
      }
      bulkBtn.classList.remove('loading'); bulkBtn.textContent = 'Add All Recipes';
      bulkTextarea.value = failed.join('\n');
      let msg = `Added ${added}`;
      if (skipped) msg += `, ${skipped} already saved`;
      if (failed.length) msg += `. ${failed.length} couldn't be read and are left in the box — add those one at a time to paste their ingredients.`;
      bulkStatusEl.textContent = msg;
      bulkStatusEl.className = 'recipe-status' + (failed.length ? ' error' : '');
    };

    const go = () => { const u = urlInput.value.trim(); if (!u) return; urlInput.value = ''; startAddRecipe(u); };
    urlInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
    addBtn.onclick = go;

    body.appendChild(form);
    section.appendChild(body);
  }

  container.appendChild(section);
}

// --- Recipe extraction helpers (no AI needed) ---

// Recursively find Recipe object in JSON-LD data
// Pull a servings number out of recipeYield: 4, "4", "4 servings", ["6", "6 servings"], "Serves 4-6"
function parseServings(y) {
  if (y == null) return null;
  if (Array.isArray(y)) { for (const v of y) { const n = parseServings(v); if (n) return n; } return null; }
  if (typeof y === 'number') return y > 0 && y < 200 ? y : null;
  const m = String(y).match(/(\d+)(?:\s*(?:-|–|to)\s*(\d+))?/);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  return n > 0 && n < 200 ? n : null;
}

function findRecipeInJsonLd(data) {
  if (!data) return null;
  if (Array.isArray(data)) {
    for (const item of data) {
      const r = findRecipeInJsonLd(item);
      if (r) return r;
    }
    return null;
  }
  if (typeof data !== 'object') return null;

  const type = data['@type'];
  const isRecipe = type === 'Recipe' ||
    (Array.isArray(type) && type.includes('Recipe')) ||
    (typeof type === 'string' && type.toLowerCase() === 'recipe');

  if (isRecipe && data.recipeIngredient) {
    // recipeIngredient can be array of strings or array of objects
    let ingredients = data.recipeIngredient;
    if (Array.isArray(ingredients)) {
      ingredients = ingredients.map(ing => {
        if (typeof ing === 'string') return ing;
        if (ing && typeof ing === 'object') return ing.text || ing.name || '';
        return '';
      }).filter(Boolean);
    }
    return {
      title: (typeof data.name === 'string' ? data.name : '') || '',
      ingredients: ingredients,
      servings: parseServings(data.recipeYield)
    };
  }

  // Check @graph first (most common nesting)
  if (data['@graph']) {
    const r = findRecipeInJsonLd(data['@graph']);
    if (r) return r;
  }

  // Check nested values
  for (const val of Object.values(data)) {
    if (val && typeof val === 'object') {
      const r = findRecipeInJsonLd(val);
      if (r) return r;
    }
  }
  return null;
}

// Extract recipe from Jina Reader markdown output
function extractFromMarkdown(md) {
  if (!md) return null;

  let title = '';
  const titleMatch = md.match(/^#\s+(.+)$/m);
  if (titleMatch) title = titleMatch[1].trim();

  // Find the Ingredients section, capture until the next heading
  const ingSectionMatch = md.match(/#{2,4}\s*Ingredients\s*\n([\s\S]*?)(?=\n#{1,4}\s|$)/i);
  if (!ingSectionMatch) return null;

  const ingredientBlock = ingSectionMatch[1];
  const ingredients = [];
  const lines = ingredientBlock.split('\n');
  for (let line of lines) {
    line = line.trim();
    const itemMatch = line.match(/^[-*]\s+(.+)$/);
    if (itemMatch) {
      let text = itemMatch[1].trim();
      text = text.replace(/\s{2,}/g, ' ');  // collapse multiple spaces
      text = text.replace(/\*\*/g, '');       // strip bold markers
      text = text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');  // strip markdown links
      if (text.length > 1 && text.length < 200 && !text.match(/^(for the|for )\b/i)) {
        ingredients.push(text);
      }
    }
  }

  return ingredients.length > 0 ? { title, ingredients } : null;
}

// Fallback: extract from common HTML recipe markup
function extractFromHtml(doc) {
  // Try common recipe plugins (WPRM, Tasty, etc.)
  const selectors = [
    '.wprm-recipe-ingredient',
    '.tasty-recipe-ingredients li',
    '.tasty-recipes-ingredients li',
    '.recipe-ingredients li',
    '.ingredient-list li',
    '.ingredients-list li',
    '.ingredients li',
    '[itemprop="recipeIngredient"]',
    '[itemprop="ingredients"]',
    '.recipe__ingredient',
    '.o-Ingredients__a-Ingredient',
    '.mv-create-ingredients li',
    '.recipe-card-ingredients li',
    '.wpurp-recipe-ingredient',
    '.ingredient',
    'li.ingredient',
    '.recipe-ingred_txt',
    '.structured-ingredients__list-item',
  ];

  let ingredients = [];
  for (const sel of selectors) {
    const els = doc.querySelectorAll(sel);
    if (els.length > 0) {
      els.forEach(el => {
        const text = el.textContent.trim();
        if (text && text.length > 1 && text.length < 200) {
          ingredients.push(text);
        }
      });
      if (ingredients.length > 0) break;
    }
  }

  // Get title
  let title = '';
  const titleSels = [
    '.wprm-recipe-name',
    '.tasty-recipe-title',
    '.recipe-title',
    '[itemprop="name"]',
    'h1', 'h2'
  ];
  for (const sel of titleSels) {
    const el = doc.querySelector(sel);
    if (el && el.textContent.trim().length > 2) {
      title = el.textContent.trim();
      break;
    }
  }

  return ingredients.length > 0 ? { title, ingredients } : null;
}

// Parse a raw ingredient string like "2 tablespoons olive oil" into { name, qty }
// Decode HTML entities that leak through from recipe JSON-LD/HTML ("&nbsp;", "&amp;", "&#189;" ...)
function decodeEntities(str) {
  if (!str || str.indexOf('&') === -1 && str.indexOf('\u00a0') === -1) return str || '';
  const map = { '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&apos;': "'",
                '&frac12;': '½', '&frac14;': '¼', '&frac34;': '¾', '&#189;': '½', '&#188;': '¼', '&#190;': '¾',
                '&#8531;': '⅓', '&#8532;': '⅔', '&#8539;': '⅛', '&#8540;': '⅜', '&#8541;': '⅝', '&#8542;': '⅞',
                '&deg;': '°', '&ndash;': '-', '&mdash;': '-', '&#8211;': '-', '&#8212;': '-' };
  str = str.replace(/&[a-z]+;|&#\d+;/gi, m => map[m.toLowerCase()] !== undefined ? map[m.toLowerCase()] : m);
  // Any remaining numeric entities
  str = str.replace(/&#(\d+);/g, (m, code) => String.fromCharCode(parseInt(code, 10)));
  return str.replace(/\u00a0/g, ' ');
}

function parseIngredientString(raw) {
  raw = decodeEntities(raw).trim()
    .replace(/▢\s*/g, '')  // WPRM checkbox chars
    .replace(/\s+/g, ' ');

  if (!raw) return { name: '', qty: '' };

  // Unicode fractions → ascii
  const unicodeFracs = { '½': '1/2', '¼': '1/4', '¾': '3/4', '⅓': '1/3', '⅔': '2/3', '⅛': '1/8', '⅜': '3/8', '⅝': '5/8', '⅞': '7/8' };
  for (const [sym, frac] of Object.entries(unicodeFracs)) {
    raw = raw.replace(new RegExp(sym, 'g'), frac);
  }

  // Normalize dashes in numbers: "1-1/2" → "1 1/2"
  raw = raw.replace(/(\d)-(\d)/, '$1 $2');

  // Strip "Optional:", "Optional toppings:", "Optional ingredients:", "For the topping:", etc.
  raw = raw.replace(/^(?:optional|for the|for)\s*(?:toppings?|ingredients?|garnish(?:es)?|topping|serving|the sauce|the salad|the dressing)?[:\s]*/i, '').trim();

  // Strip "(optional)" anywhere
  raw = raw.replace(/\(optional\)/gi, '').trim();

  // Per-item size right after the count: "4 (6- to 8-oz.) chicken breasts", "2 (14.5 oz) cans tomatoes"
  const perItem = raw.match(/^(\d+)\s*\(\s*([\d.\/]+)\s*-?\s*(?:to\s*([\d.\/]+)\s*-?\s*)?(ounces?|oz|pounds?|lbs?|lb|grams?|g)\.?(?:\s*each)?\s*\)\s*(.+)$/i);
  if (perItem) {
    const rest = perItem[5];
    const containerWord = rest.match(/^(cans?|jars?|packages?|bags?|boxes|box|containers?|bottles?|cartons?)\s+(?:of\s+)?(.+)$/i);
    if (containerWord) return { name: cleanIngName(containerWord[2]), qty: `${perItem[1]} ${normalizeUnit(containerWord[1])}` };
    const size = parseQty(`${perItem[3] || perItem[2]} ${perItem[4]}`);
    const u = normalizeUnit(size && size.unit);
    if (size && size.amount && getUnitGroup(u) === 'weight') {
      const totalOz = parseInt(perItem[1], 10) * size.amount * UNIT_GROUPS.weight.units[u];
      const qty = totalOz >= 16 ? `${formatAmount(totalOz / 16)} lb` : `${formatAmount(totalOz)} oz`;
      return { name: cleanIngName(rest), qty };
    }
  }

  // Before stripping parens, try to extract a useful weight/measure from them
  // e.g. "2 chicken breasts (1 1/2 to 2 pounds total)" → prefer "2 lb"
  // e.g. "sun-dried tomatoes (2 1/2 ounces)" → "2 1/2 oz"
  let parenWeight = '';
  const parenWeightMatch = raw.match(/\(([^)]*?(\d[\d\s/.]*)\s*(pounds?|lbs?|lb|ounces?|oz|grams?|g|kg)[^)]*)\)/i);
  if (parenWeightMatch) {
    // Extract the LAST number before the unit (handles "1 1/2 to 2 pounds" → 2)
    const inner = parenWeightMatch[1];
    const rangeInParen = inner.match(/([\d\s/.]+)\s+to\s+([\d\s/.]+)\s*(pounds?|lbs?|lb|ounces?|oz|grams?|g|kg)/i);
    if (rangeInParen) {
      parenWeight = `${rangeInParen[2].trim()} ${normalizeUnit(rangeInParen[3])}`;
    } else {
      const singleInParen = inner.match(/([\d\s/.]+)\s*(pounds?|lbs?|lb|ounces?|oz|grams?|g|kg)/i);
      if (singleInParen) {
        parenWeight = `${singleInParen[1].trim()} ${normalizeUnit(singleInParen[2])}`;
      }
    }
  }

  // Remove ALL parentheses and their contents
  raw = raw.replace(/\s*\(.*?\)\s*/g, ' ').replace(/\s*\)\s*/g, ' ').replace(/\s*\(\s*/g, ' ').trim();

  // If we found a weight in parens and the main part is just "N item(s)", use the weight
  if (parenWeight) {
    const countOnly = raw.match(/^(\d+)\s+(.+)$/);
    if (countOnly) {
      const name = cleanIngName(countOnly[2]);
      // Only use paren weight if the main qty has no unit of its own
      const mainHasUnit = extractUnit(countOnly[2]);
      if (!mainHasUnit && name) {
        return { name, qty: parenWeight };
      }
    }
  }

  // Handle "Juice and zest of 2 limes" → name: "limes", qty: "2"
  const juiceZestMatch = raw.match(/^(?:juice|zest|juice and zest|zest and juice)\s+of\s+([\d\s/.]+)\s+(.+)$/i);
  if (juiceZestMatch) {
    return { name: cleanIngName(juiceZestMatch[2]), qty: juiceZestMatch[1].trim() };
  }

  // Handle "N to M items" pattern: "6 to 8 ears of corn" → name: "corn", qty: "6-8"
  const rangeMatch = raw.match(/^([\d/.]+(?:\s+\d+\/\d+)?)\s*(?:to|-|–)\s*([\d/.]+(?:\s+\d+\/\d+)?)\s+(.+)$/i);
  if (rangeMatch && !/^\d+\s+\d+\/\d+$/.test(rangeMatch[1] + ' ' + rangeMatch[2])) {
    // Use the upper amount so you never come up short, and keep any unit that follows
    const rest = rangeMatch[3].replace(/^ears?\s+of\s+/i, '');   // "ears of corn" → "corn"
    if (extractUnit(rest)) return parseIngredientString(`${rangeMatch[2]} ${rest}`);
    return { name: cleanIngName(rest), qty: `${rangeMatch[1]}-${rangeMatch[2]}` };
  }

  // "14.5 ounce can beef broth" / "28-oz. can crushed tomatoes" → one can
  const sizedContainer = raw.match(/^(?:(\d+)\s+)?[\d.]+\s*-?\s*(?:ounces?|oz\.?|grams?|g|ml|lbs?|pounds?)\s+(cans?|jars?|packages?|pkgs?\.?|bags?|boxes|box|containers?|bottles?|cartons?)\s+(?:of\s+)?(.+)$/i);
  if (sizedContainer) {
    const n = sizedContainer[1] ? parseInt(sizedContainer[1], 10) : 1;
    return { name: cleanIngName(sizedContainer[3]), qty: `${n} ${normalizeUnit(sizedContainer[2].replace(/\.$/, ''))}` };
  }

  // Number pattern: handles "2", "1/2", "1 1/2", ".5"
  const numPat = '(?:\\d+\\s+\\d+\\/\\d+|\\d+\\/\\d+|\\d+\\.?\\d*)';

  // Unit words
  const unitWords = [
    'cups?', 'tablespoons?', 'teaspoons?', 'tbsp', 'tbs', 'tb', 'tsp', 'ts',
    'ounces?', 'oz', 'pounds?', 'lbs?', 'lb',
    'grams?', 'g', 'kg', 'kilograms?',
    'milliliters?', 'ml', 'liters?', 'l',
    'pints?', 'pt', 'quarts?', 'qt', 'gallons?', 'gal',
    'fl\\.?\\s*oz', 'fluid\\s+ounces?',
    'cloves?', 'cans?', 'bunch(?:es)?',
    'pinch(?:es)?', 'dash(?:es)?',
    'sprigs?', 'slices?', 'pieces?', 'heads?', 'stalks?', 'sticks?',
    'packages?', 'pkg', 'bags?', 'containers?', 'bottles?', 'jars?', 'boxes?',
    'ears?', 'envelopes?', 'loa(?:f|ves)',
    'c',  // "c." = cup (Delish, Food Network, etc.) — keep last so longer units win
  ].join('|');

  // Pattern 1: number + unit + name  (e.g. "2 tablespoons olive oil")
  const p1 = new RegExp(`^(${numPat})\\s+(${unitWords})\\.?\\s+(.+)$`, 'i');
  const m1 = raw.match(p1);
  if (m1) {
    const qty = m1[1].trim();
    const unit = normalizeUnit(m1[2].trim());
    let name = cleanIngName(m1[3]);
    return { name, qty: `${qty} ${unit}` };
  }

  // Pattern 2: number + name (no unit, e.g. "3 eggs", "1/2 medium red pepper")
  const p2 = new RegExp(`^(${numPat})\\s+(.+)$`);
  const m2 = raw.match(p2);
  if (m2) {
    const qty = m2[1].trim();
    let name = m2[2];
    // Check if the next word is a unit we missed
    const unitCheck = new RegExp(`^(${unitWords})\\.?\\s+(.+)$`, 'i');
    const uc = name.match(unitCheck);
    if (uc) {
      const unit = normalizeUnit(uc[1].trim());
      name = cleanIngName(uc[2]);
      return { name, qty: `${qty} ${unit}` };
    }
    name = cleanIngName(name);
    return { name, qty };
  }

  // Pattern 3: no number at all
  return { name: cleanIngName(raw), qty: '' };
}

// Clean an ingredient name: strip prep words, size words, notes, simplify cuts
function cleanIngName(n) {
  // Remove parentheses first
  n = n.replace(/\s*\(.*?\)\s*/g, ' ').replace(/[()]/g, '').trim();

  // Collapse "X or Y" ingredient alternatives to just the first option.
  // e.g. "chicken breasts or thighs" → "chicken breasts", "butter or olive oil" → "butter".
  // For "red or orange bell pepper" this yields "red" but the synonym table maps all
  // bell-pepper variants together downstream, so the final result is still correct.
  const orAny = n.match(/^(.+?)\s+or\s+(.+)$/i);
  if (orAny) {
    // "red bell or orange bell peppers" → "red bell peppers" (the alternatives share a trailing noun)
    const bt = orAny[1].trim().split(/\s+/), at = orAny[2].trim().split(/\s+/);
    const k = at.indexOf(bt[bt.length - 1]);
    if (bt.length > 1 && k > 0 && at.length - k - 1 >= 1 && at.length - k - 1 <= 2) {
      n = bt.join(' ') + ' ' + at.slice(k + 1).join(' ');
    }
  }
  const orM = n.match(/^(\S+)\s+or\s+(\S+)\s+(.+)$/i);
  const ADJ = /^(corn|flour|wheat|whole.?wheat|white|brown|red|green|yellow|orange|purple|black|sweet|russet|yukon|baby|fresh|dried|frozen|canned|lean|boneless|skinless|large|small|medium|mild|hot|spicy|smoked|plain|greek|regular|light|dark|golden|kosher|sea|table|unsalted|salted|salt|full.?fat|low.?fat|nonfat|skim|whole|2%|1%|extra.?firm|firm|soft|crunchy|creamy|chunky|smooth|thin|thick|jumbo|extra.?large)$/i;
  if (orM && ADJ.test(orM[1])) {
    // "Corn or flour tortillas" → "Corn tortillas";  "red or orange bell pepper" → "red bell pepper"
    n = `${orM[1]} ${orM[3]}`;
  } else {
    // "chicken breasts or thighs" → "chicken breasts";  "butter or olive oil" → "butter"
    n = n.replace(/\s+or\s+.*$/i, '').trim();
  }

  // Only remove text after a comma if that text is a prep instruction,
  // NOT if it continues the ingredient name (e.g. "boneless, skinless chicken breasts").
  // Prep clauses start with participles/phrases like "diced", "cut into", "to taste", etc.
  const prepClause = /,\s*(cut |diced|chopped|sliced|minced|crushed|grated|shredded|melted|softened|divided|separated|drained|rinsed|trimmed|peeled|seeded|deveined|pitted|cored|cubed|julienned|beaten|whisked|sifted|packed|to taste|for |plus |or |at room|room temp|thawed|warmed|cooled|halved|quartered|crumbled|torn|pressed|squeezed|patted|rinsed|well |finely|coarsely|roughly|thinly|thickly|optional|as needed|if |about |juiced|zested|at room).*$/i;
  n = n.replace(prepClause, '').trim();
  // "pepper slices plus 1/4 cup of juice and additional peppers for serving" → "pepper slices"
  n = n.replace(/\s+(?:plus|and additional|additional)\s.*$/i, '').trim();
  // "black pepper more for later", "salt more to taste" → drop the note
  n = n.replace(/\s+(?:and |plus )?more\b.*$/i, '').trim();

  // Normalize commas between descriptor words: "boneless, skinless" → "boneless skinless"
  n = n.replace(/,/g, ' ').replace(/\s+/g, ' ').trim();

  // Strip leading PREP / SIZE / STATE descriptors (repeated to catch stacked modifiers).
  // Product-defining words are intentionally KEPT because they change what you buy:
  //   colors (red, green, yellow), low-sodium, unsweetened/sweetened, unsalted/salted,
  //   smoked, light/dark (brown sugar), frozen, canned, dried, whole, plain, sweet (potato), hot (sauce)
  const stripWords = /^(fresh|freshly|minced|chopped|diced|sliced|crushed|grated|shredded|large|small|medium|med|thin|thick|finely|coarsely|roughly|thinly|thickly|boneless|skinless|bone-in|skin-on|organic|raw|cooked|extra-virgin|extra virgin|all-purpose|all purpose|flat-leaf|flat leaf|ripe|firm|soft|warm|cold|packed|loosely|tightly|peeled|trimmed|seeded|deveined|pitted|cored|cubed|julienned|melted|softened|room temperature|divided|separated|beaten|whisked|sifted|drained|rinsed|soaked|crispy|crisp|tender|lean|thick-cut|thin-cut|head of|heads of|broken|crumbled|squeezed|freshly squeezed|nacho-flavored|flavored|prepared|leftover|good-quality|good quality|high-quality|quality|store-bought|homemade)\s+/i;

  // "ground" is a prep word for spices ("ground cumin" → "cumin") but part of the product
  // name for meat ("ground beef" stays "ground beef")
  n = n.replace(/^ground\s+(?!(?:beef|turkey|pork|chicken|lamb|sausage|meat|bison|veal|venison)\b)/i, '');

  let prev = '';
  while (prev !== n) {
    prev = n;
    n = n.replace(stripWords, '').trim();
    n = n.replace(/^ground\s+(?!(?:beef|turkey|pork|chicken|lamb|sausage|meat|bison|veal|venison)\b)/i, '');
  }

  // Trailing prep words with no comma: "Lettuce finely chopped" → "Lettuce", "onion diced" → "onion"
  const trailingPrep = /\s+(?:(?:very |finely |coarsely |roughly |thinly |thickly )?(?:chopped|diced|minced|sliced|grated|shredded|crushed|cubed|julienned|torn|beaten|whisked|melted|softened|divided|separated|drained|rinsed|peeled|trimmed|seeded|deveined|pitted|cored|halved|quartered|crumbled|mashed|pressed|squeezed|thawed|warmed|cooled|toasted|juiced|zested|dried|ground|for serving|for garnish|for topping|to taste|as needed|optional|plus more))+$/i;
  let prevT = '';
  while (prevT !== n) { prevT = n; n = n.replace(trailingPrep, '').trim(); }

  // Simplify meat cuts: "chicken breast halves" → "chicken breast"
  n = n.replace(/\s+halves$/i, '');
  n = n.replace(/\s+half$/i, '');
  n = n.replace(/\s+filets?$/i, '');
  n = n.replace(/\s+fillets?$/i, '');
  n = n.replace(/\s+cutlets?$/i, '');

  // "ears of corn" → "corn"
  n = n.replace(/^ears?\s+of\s+/i, '');
  n = n.replace(/^to\s+\d+\s+/i, '');
  n = n.replace(/^ears?\s+of\s+/i, '');
  n = n.replace(/^of\s+/i, '');

  n = n.replace(/\s+/g, ' ').trim();
  if (/^pepper$/i.test(n)) n = 'black pepper';
  // Normalize casing so "Tomatoes" and "tomatoes" look (and merge) the same
  const PROPER = /^(italian|mexican|french|greek|thai|spanish|cajun|dijon|asian|chinese|japanese|korean|indian|english|swiss|cuban|jamaican|mediterranean|tuscan|texas|old bay|worcestershire|sriracha|tabasco|kalamata|yukon|granny smith|honeycrisp|vidalia|roma|persian|thai)\b/i;
  if (/^[A-Z]/.test(n) && n.slice(1) === n.slice(1).toLowerCase() && !PROPER.test(n)) n = n.toLowerCase();
  // Also re-capitalize a proper adjective that arrived lowercase ("italian seasoning" → "Italian seasoning")
  n = n.replace(/^(italian|mexican|french|greek|thai|spanish|cajun|dijon|tuscan)\b/, (m) => m[0].toUpperCase() + m.slice(1));
  if (n.length < 2) return '';
  return n;
}

// Items to exclude from the grocery list entirely
// Returns true if the "name" is actually just a measurement unit word (junk from bad parsing)
function isJustUnit(name) {
  const n = name.toLowerCase().trim().replace(/s$/, '');  // singularize
  const units = [
    'teaspoon', 'tablespoon', 'tbsp', 'tsp', 'cup', 'ounce', 'oz', 'pound', 'lb',
    'gram', 'g', 'kg', 'kilogram', 'milliliter', 'ml', 'liter', 'l',
    'pint', 'quart', 'gallon', 'clove', 'can', 'bunch', 'pinch', 'dash',
    'sprig', 'slice', 'piece', 'head', 'stalk', 'stick', 'package', 'bag',
    'container', 'bottle', 'jar', 'box', 'ear', 'envelope', 'fl oz', 'fluid ounce',
  ];
  return units.includes(n);
}

function shouldExcludeIngredient(name) {
  const n = name.toLowerCase().trim();
  const excludes = [
    /^water$/,
    /^warm water$/,
    /^hot water$/,
    /^cold water$/,
    /^ice water$/,
    /^boiling water$/,
    /^tap water$/,
    /^cooking spray$/,
    /^non-?stick spray$/,
    /^nonstick spray$/,
    /^(kosher |sea |table |fine )?salt (and|&) (freshly )?(ground )?(black )?pepper( to taste)?$/,
    /^boneless$/,              // junk leftover from bad parse
    /^skinless$/,
    /^boneless skinless$/,
    /^to taste$/,
    /^$/,
  ];
  return excludes.some(re => re.test(n));
}

// Categorize an ingredient name locally (no AI)
function categorizeIngredient(name, qty) {
  const n = name.toLowerCase().trim();
  const q = (qty || '').toLowerCase();

  // Anything measured in cans or jars is a shelf-stable pantry item
  // ("1 can diced tomatoes", "1 jar roasted red peppers", "1 can coconut milk")
  if (/\b(cans?|jars?)\b/.test(q)) {
    return 'pantry';
  }
  // Frozen anything → frozen aisle (checked before produce so "frozen peas" doesn't land in produce)
  if (/\bfrozen\b/.test(n)) {
    return 'frozen';
  }
  // Shelf-stable "milks" are pantry, not dairy
  if (/\b(coconut|evaporated|condensed)\s+milk\b/.test(n) || /\bcoconut\s+cream\b/.test(n)) {
    return 'pantry';
  }

  // HIGH PRIORITY pantry overrides — these collide with produce/meat keywords otherwise.
  // "black pepper", "ground black pepper", "white pepper", or just "pepper" → pantry (spice), not produce.
  if (/\b(black|white|ground|cracked|whole)\s+pepper(corns?)?\b/.test(n) || /\bpeppercorns?\b/.test(n) || /^(?:freshly\s+)?(?:ground\s+)?pepper$/.test(n)
      || /\b(cayenne|aleppo|szechuan|sichuan)\b/.test(n) || /\b(pinch|pinches|dash|dashes)\b/.test(q)) {
    return 'pantry';
  }
  // Jarred / preserved produce lives on the shelf
  if (/\b(sun.?dried|oil.?packed|jarred|pickled|marinated|roasted red pepper)/.test(n) || (/\b(olives?|capers|pepperoncini|giardiniera|artichoke hearts?)\b/.test(n) && !/\bolive oil\b/.test(n))) {
    return 'pantry';
  }
  // "X powder/flakes/seasoning/salt/extract" where X is a produce/spice word → pantry
  if (/\b(powder|powdered|flakes?|granules?|granulated|seasoning|extract)\b/.test(n) &&
      /\b(onion|garlic|celery|chili|chile|chipotle|ginger|tomato|mushroom|herb|paprika|mustard|curry|chive|pepper)\b/.test(n)) {
    return 'pantry';
  }
  // Any phrase containing "dried" + a herb/spice (any word order) → pantry
  if (/\bdried\b/.test(n) &&
      /\b(oregano|basil|thyme|rosemary|sage|parsley|cilantro|dill|mint|tarragon|marjoram|bay|chili|chile|pepper|mustard|ginger|herbs?|cumin|coriander)\b/.test(n)) {
    return 'pantry';
  }
  // Broth / stock / bouillon → pantry even though they contain meat words
  if (/\b(broth|stock|bouillon|consomm)\b/.test(n)) {
    return 'pantry';
  }
  // Bread products beat produce words inside them ("corn tortillas", "potato rolls")
  if (/\b(tortillas?|buns?|rolls?|bread|pita|naan|bagels?|baguette|croissants?|flatbread|ciabatta|sourdough|brioche|hoagies?)\b/.test(n) && !/\b(crumbs?|breadcrumbs?|panko)\b/.test(n)) {
    return 'bakery';
  }
  // Tomato products in a can/tube/bottle → pantry
  if (/\btomato (paste|sauce|puree|purée)\b|\bketchup\b|\bsalsa\b/.test(n)) {
    return 'pantry';
  }
  // Herbs measured by the teaspoon/tablespoon are the dried jar, not a fresh bunch → pantry
  if (/\b(oregano|basil|thyme|rosemary|sage|parsley|cilantro|dill|mint|tarragon|marjoram|chives?|bay lea(?:f|ves)|herbs?)\b/.test(n)
      && /^\s*[\d\s/.¼½¾⅓⅔⅛⅜⅝⅞]*\s*(tsp|teaspoons?|tbsp|tablespoons?)\b/.test(q)) {
    return 'pantry';
  }
  // Condiments, oils, vinegars, sauces, seasonings → pantry, even with a produce word inside
  if (/\b(vinegar|oil|sauce|syrup|ketchup|mustard|mayo|mayonnaise|dressing|seasoning|marinade|relish|jam|jelly|preserves|pesto|hummus|tahini|curry paste)\b/.test(n)
      && !/\boil.?packed\b/.test(n) && !/\bcream\b/.test(n)) {
    return 'pantry';
  }
  // Bottled/canned juices → beverages ("pineapple juice", "orange juice", "apple juice").
  // Lemon/lime juice stays produce since you buy the fruit.
  if (/\bjuice\b/.test(n) && !/\b(lemon|lime|citrus)\b/.test(n)) {
    return 'beverages';
  }
  // Roasts and other beef/pork cuts that don't contain an explicit meat keyword
  if (/\b(chuck|brisket|sirloin|tenderloin|round|rump|flank|skirt|ribeye|rib-eye|loin)\b.*\broast\b/.test(n) ||
      /\b(roast)\b.*\b(beef|pork|chuck|round)\b/.test(n) ||
      /\bchuck\b/.test(n)) {
    return 'meat';
  }

  const rules = [
    // Meat & Seafood
    [/\b(chicken|beef|pork|steak|lamb|turkey|duck|bacon|sausage|ham|prosciutto|salami|pepperoni|veal|brisket|ribs?|salmon|tuna|shrimp|prawns?|crab|lobster|fish|cod|tilapia|halibut|scallops?|mussels?|clams?|oysters?|anchovies?|sardines?|calamari|squid|mahi|swordfish|trout|sea bass|ground meat|meatballs?|hot dogs?)\b/, 'meat'],
    // Dairy & Eggs
    [/\b(milk|cream|cheese|butter|yogurt|sour cream|cream cheese|cheddar|mozzarella|parmesan|parmigiano|ricotta|feta|gouda|brie|gruyere|provolone|swiss|goat cheese|cottage cheese|eggs?|half.and.half|whipping cream|heavy cream|buttermilk|ghee|crème|mascarpone)\b/, 'dairy'],
    // Produce
    [/\b(lettuce|spinach|kale|arugula|cabbage|broccoli|cauliflower|carrot|celery|onion|garlic|ginger|tomato|pepper|bell pepper|jalapeño|jalapeno|chili|chile|potato|sweet potato|yam|corn|peas?|beans?|zucchini|squash|cucumber|avocado|mushroom|eggplant|artichoke|asparagus|beet|radish|turnip|leek|shallot|scallion|green onion|spring onion|lemon|lime|orange|apple|banana|(?:straw|blue|rasp|black|cran|goose|elder|boysen)?berr(?:y|ies)|grape|mango|pineapple|peach|pear|plum|melon|watermelon|coconut|cranberr(?:y|ies)|cherry|cherries|fig|kiwi|papaya|pomegranate|grapefruit|herb|basil|cilantro|parsley|mint|dill|rosemary|thyme|sage|oregano|chives?|tarragon|bay lea|lemongrass|fennel|endive|chard|bok choy|sprouts?|watercress|rhubarb|plantain|jicama|tomatillo)\b/, 'produce'],
    // Bakery
    [/\b(bread|tortillas?|pita|naan|baguettes?|croissants?|rolls?|buns?|bagels?|muffins?|english muffins?|flatbreads?|ciabatta|sourdough|wraps?|croutons?|hoagies?|sub rolls?|brioche|focaccia|dinner rolls?)\b/, 'bakery'],
    // Frozen
    [/\b(frozen|ice cream|popsicle|freezer|frost)\b/, 'frozen'],
    // Beverages
    [/\b(coffee|tea|juice|soda|water|wine|beer|ale|lager|spirits?|vodka|rum|whiskey|bourbon|tequila|gin|brandy|champagne|prosecco|cider|kombucha|smoothie|lemonade|drink)\b/, 'beverages'],
    // Snacks
    [/\b(chips?|crackers?|nuts?|almond|walnut|pecan|cashew|peanut|pistachio|macadamia|hazelnut|granola|trail mix|popcorn|pretzel|cookie|candy|chocolate bar|jerky|dried fruit|fruit snack|rice cake|seed|sunflower|pumpkin seed)\b/, 'snacks'],
    // Household
    [/\b(paper towel|toilet paper|napkin|dish soap|detergent|sponge|trash bag|foil|plastic wrap|parchment|wax paper|ziplock|sandwich bag|bleach|cleaner|disinfectant|hand soap)\b/, 'household'],
    // Pantry (default catch-all but with specific matches first)
    [/\b(oil|olive oil|vegetable oil|canola oil|sesame oil|coconut oil|vinegar|balsamic|soy sauce|tamari|fish sauce|worcestershire|hot sauce|sriracha|ketchup|mustard|mayo|mayonnaise|salsa|tomato paste|tomato sauce|marinara|pasta sauce|bbq sauce|teriyaki|hoisin|oyster sauce|mirin|rice vinegar|flour|sugar|brown sugar|powdered sugar|confectioner|honey|maple syrup|agave|molasses|corn syrup|cornstarch|baking soda|baking powder|yeast|vanilla|extract|salt|pepper|paprika|cumin|cinnamon|nutmeg|turmeric|cayenne|chili powder|garlic powder|onion powder|italian seasoning|oregano dried|basil dried|bay leaves|red pepper flakes|curry|garam masala|coriander|allspice|cloves|cardamom|saffron|sesame|poppy|celery seed|dill weed|everything bagel|taco seasoning|ranch seasoning|old bay|pasta|spaghetti|penne|fettuccine|linguine|macaroni|rice|quinoa|couscous|lentil|chickpea|black bean|kidney bean|pinto bean|white bean|canned tomato|diced tomato|crushed tomato|tomato|broth|stock|chicken broth|beef broth|vegetable broth|bouillon|coconut milk|evaporated milk|condensed milk|peanut butter|almond butter|jam|jelly|preserves|syrup|oat|oatmeal|cereal|granola|cracker|bread crumb|panko|tortilla chip|taco shell|noodle|ramen|udon|soba|rice noodle|wonton|dumpling|phyllo|puff pastry|pie crust|gelatin|cocoa|chocolate|chocolate chip|marshmallow|sprinkle|food coloring|anchovy paste|capers|olives?|pickle|relish|dried cranberr|raisin|dried apricot|date|prune|chia|flax|hemp|protein powder|nutritional yeast)\b/, 'pantry'],
  ];

  // Also test a crudely singularized copy so plurals match ("onions", "tomatoes", "berries")
  const singular = n
    .replace(/\b(\w+?)ies\b/g, '$1y')
    .replace(/\b(\w+?)(oes|ches|shes|xes|sses)\b/g, (m, stem, end) => stem + end.slice(0, -2))
    .replace(/\b(\w{3,}?)s\b/g, '$1');

  for (const [regex, cat] of rules) {
    if (regex.test(n) || regex.test(singular)) return cat;
  }

  return 'pantry';  // default
}

// Normalize an ingredient name to a base form for matching
function normalizeIngredientName(name) {
  let n = name.toLowerCase().trim();

  // Remove common preparation/form modifiers (multiple passes)
  const modifiers = [
    'fresh ', 'freshly ', 'dried ', 'ground ', 'minced ', 'chopped ', 'diced ',
    'sliced ', 'crushed ', 'grated ', 'shredded ', 'whole ', 'large ', 'small ',
    'medium ', 'fine ', 'finely ', 'coarsely ', 'roughly ', 'thinly ',
    'boneless ', 'skinless ', 'bone-in ', 'skin-on ',
    'organic ', 'raw ', 'cooked ', 'roasted ', 'toasted ',
    'unsalted ', 'salted ', 'sweetened ', 'unsweetened ',
    'extra-virgin ', 'extra virgin ', 'light ', 'dark ',
    'low-sodium ', 'low sodium ', 'reduced-sodium ', 'reduced sodium ',
    'all-purpose ', 'all purpose ',
    'broken ', 'crumbled ', 'squeezed ', 'freshly squeezed ',
    'nacho-flavored ', 'flavored ', 'plain ', 'sweet ',
    'ripe ', 'firm ', 'soft ', 'warm ', 'hot ', 'cold ',
    'packed ', 'loosely ', 'tightly ', 'dry ',
  ];
  for (let i = 0; i < 3; i++) {
    modifiers.forEach(mod => { n = n.replace(new RegExp('^' + mod.replace('-', '\\-'), 'i'), ''); });
  }
  n = n.trim();

  // Strip trailing descriptors in parens
  n = n.replace(/\s*\(.*?\)\s*/g, ' ').replace(/[()]/g, '').trim();

  // Remove notes after comma
  n = n.replace(/,\s*.*$/, '').trim();

  // Handle "juice of N lime" → "lime juice"
  n = n.replace(/^juice\s+of\s+\d+\s+/i, '');
  n = n.replace(/^juice\s+and\s+zest\s+of\s+\d+\s+/i, '');
  n = n.replace(/^zest\s+and\s+juice\s+of\s+\d+\s+/i, '');
  n = n.replace(/^zest\s+of\s+\d+\s+/i, '');

  // Simplify meat
  n = n.replace(/\s+halves$/i, '');
  n = n.replace(/\s+half$/i, '');
  n = n.replace(/\s+filets?$/i, '');
  n = n.replace(/\s+fillets?$/i, '');
  n = n.replace(/\s+cutlets?$/i, '');

  // Strip leftover patterns
  n = n.replace(/^to\s+\d+\s+/i, '');
  n = n.replace(/^ears?\s+of\s+/i, '');
  n = n.replace(/^of\s+/i, '');

  // Normalize common ingredient synonyms/variants
  const synonyms = [
    [['garlic cloves', 'garlic clove', 'cloves garlic', 'clove garlic', 'cloves of garlic', 'clove of garlic', 'garlic'], 'garlic'],
    [['green onions', 'green onion', 'scallions', 'scallion', 'spring onions', 'spring onion'], 'green onion'],
    [['bell pepper', 'bell peppers', 'green bell pepper', 'green bell peppers', 'red bell pepper', 'red bell peppers', 'orange bell pepper', 'orange bell peppers', 'yellow bell pepper', 'yellow bell peppers', 'red bell or orange bell peppers', 'red or orange bell peppers', 'green pepper', 'red pepper', 'sweet red pepper', 'sweet green pepper'], 'bell pepper'],
    [['black pepper', 'pepper', 'black peppercorns', 'peppercorns'], 'black pepper'],
    [['kosher salt', 'sea salt', 'table salt', 'fine salt', 'flaky salt', 'seasoned salt'], 'salt'],
    [['olive oil', 'evoo'], 'olive oil'],
    [['vegetable oil', 'canola oil', 'neutral oil'], 'vegetable oil'],
    [['soy sauce', 'tamari', 'shoyu', 'sodium soy sauce'], 'soy sauce'],
    [['lemon juice', 'juice of lemon', 'juice of a lemon', 'lemons juiced', 'lemon', 'lemons'], 'lemon juice'],
    [['lime juice', 'juice of lime', 'juice of a lime', 'limes juiced', 'lime', 'limes', 'freshly squeezed lime juice', 'juice of 1 lime', 'juice and zest of 2 limes', 'juice of 2 limes'], 'lime juice'],
    [['lime zest', 'zest of lime', 'zest of a lime', 'zest of 1 lime', 'zest of 2 limes'], 'lime zest'],
    [['parmesan cheese', 'parmigiano reggiano', 'parmigiano', 'parmesan'], 'parmesan'],
    [['heavy cream', 'heavy whipping cream', 'whipping cream'], 'heavy cream'],
    [['cilantro', 'fresh cilantro', 'coriander leaves'], 'cilantro'],
    [['parsley', 'fresh parsley', 'flat-leaf parsley', 'flat leaf parsley', 'italian parsley'], 'parsley'],
    [['ginger', 'fresh ginger', 'ginger root', 'gingerroot'], 'ginger'],
    [['jalapeno', 'jalapeño', 'jalapeno pepper', 'jalapeño pepper'], 'jalapeño'],
    [['red pepper flakes', 'crushed red pepper', 'red chili flakes', 'chili flakes'], 'red pepper flakes'],
    [['chicken breast', 'chicken breasts', 'chicken', 'chicken breast halves'], 'chicken breast'],
    [['chicken thigh', 'chicken thighs'], 'chicken thigh'],
    [['salmon fillet', 'salmon fillets', 'salmon'], 'salmon'],
    [['ground beef', 'beef', 'lean ground beef'], 'ground beef'],
    [['taco seasoning', 'taco seasoning mix', 'envelope taco seasoning', 'envelope reduced-sodium taco seasoning', 'envelope reduced sodium taco seasoning', 'packet taco seasoning', 'reduced-sodium taco seasoning', 'reduced sodium taco seasoning'], 'taco seasoning'],
    [['tortilla chips', 'nacho-flavored tortilla chips', 'corn tortilla chips'], 'tortilla chips'],
    [['corn', 'corn kernels', 'ears of corn', 'ear of corn', 'sweet corn', 'corn on the cob'], 'corn'],
    [['tomatoes', 'tomato', 'diced tomatoes'], 'tomatoes'],
    [['onion', 'onions', 'yellow onion', 'yellow onions', 'white onion', 'white onions', 'red onion', 'red onions'], 'onion'],
    [['flour tortillas', 'flour tortilla', 'tortillas', 'tortilla'], 'tortillas'],
    [['fettuccine pasta', 'fettuccine', 'fettucine', 'fettucine pasta'], 'fettuccine'],
  ];

  for (const [variants, canonical] of synonyms) {
    for (const v of variants) {
      if (n === v) { n = canonical; break; }
    }
  }

  // Remove trailing 's' for simple plurals (but not for words ending in 'ss' like 'glass')
  if (n.endsWith('s') && !n.endsWith('ss') && n.length > 3) {
    n = n.slice(0, -1);
  }

  return n.replace(/\s+/g, ' ').trim();
}

// Find the matching key in a merged dict, or return null
function findMergeKey(mergedCat, normalizedName) {
  for (const key of Object.keys(mergedCat)) {
    if (key === normalizedName) return key;
  }
  return null;
}

// Rebuild the grocery list from all active recipes, merging quantities for shared items
function rebuildGroceryList() {
  const globalMerged = {};

  recipes.forEach(recipe => {
    if (!recipe.active || !recipe.ingredients) return;
    const factor = recipeFactor(recipe);
    recipe.ingredients.forEach(ing => {
      if (!ing || ing.skip) return;
      const normKey = normalizeIngredientName(ing.name);
      if (!normKey) return;
      const qty = scaleQty(ing.qty || '', factor);

      if (globalMerged[normKey]) {
        globalMerged[normKey].parts.push(qty);
        globalMerged[normKey].categories.add(ing.category || 'pantry');
        if (ing.name.length < globalMerged[normKey].name.length) {
          globalMerged[normKey].name = ing.name;
        }
        if (!globalMerged[normKey].recipeIds.has(recipe.id)) {
          globalMerged[normKey].recipeIds.add(recipe.id);
          globalMerged[normKey].recipes.push({ title: recipe.title, url: recipe.url, id: recipe.id });
        }
      } else {
        globalMerged[normKey] = {
          name: ing.name,
          parts: [qty],
          categories: new Set([ing.category || 'pantry']),
          recipeIds: new Set([recipe.id]),
          recipes: [{ title: recipe.title, url: recipe.url, id: recipe.id }]
        };
      }
    });
  });

  const byCat = {};
  CATEGORIES.forEach(cat => { byCat[cat.id] = {}; });
  const validCats = CATEGORIES.map(c => c.id);

  for (const [normKey, data] of Object.entries(globalMerged)) {
    const catPriority = ['produce', 'meat', 'dairy', 'bakery', 'pantry', 'frozen', 'beverages', 'snacks', 'household'];
    let bestCat = 'pantry';
    for (const cp of catPriority) {
      if (data.categories.has(cp)) { bestCat = cp; break; }
    }
    // User taught the app where this item belongs
    const override = settings.categoryOverrides[normKey];
    if (override && validCats.includes(override)) bestCat = override;

    const combinedQty = smartMergeQuantities(data.parts, normKey);
    const displayName = settings.nameOverrides[normKey] || data.name;

    byCat[bestCat][normKey] = {
      name: displayName,
      qty: combinedQty,
      usedBy: data.recipes,
      normKey
    };
  }

  // Index existing recipe items across ALL categories so a moved item keeps its checked state
  const oldByNorm = {};
  CATEGORIES.forEach(cat => {
    (state[cat.id] || []).forEach(item => {
      if (item.source === 'recipe') oldByNorm[item.normKey || normalizeIngredientName(item.name)] = item;
    });
  });

  CATEGORIES.forEach(cat => {
    const oldItems = state[cat.id] || [];
    const newItems = [];

    Object.values(byCat[cat.id] || {}).forEach(m => {
      const existing = oldByNorm[m.normKey];
      const isStaple = settings.staples.includes(m.normKey);
      newItems.push({
        name: m.name,
        qty: m.qty,
        // Staples you always have get added pre-checked
        checked: existing ? existing.checked : isStaple,
        id: existing ? existing.id : uid(),
        source: 'recipe',
        usedBy: m.usedBy,
        normKey: m.normKey
      });
    });

    oldItems.forEach(item => {
      if (item.source !== 'recipe') {
        newItems.push(item);
      }
    });

    state[cat.id] = newItems;
  });

  saveState();
}

// Average weights for common unitless ingredients (in oz)
const AVG_WEIGHTS = {
  'chicken breast': 8,
  'chicken thigh': 5,
  'salmon': 6,
  'chicken': 8,
  'egg': 2,
  'lemon': 3,
  'lemon juice': 1.5,  // ~1.5 oz juice per lemon
  'lime': 2,
  'lime juice': 1,     // ~1 oz juice per lime
  'onion': 6,
  'red onion': 6,
  'potato': 6,
  'sweet potato': 6,
  'bell pepper': 6,
  'tomato': 5,
  'avocado': 6,
  'banana': 4,
  'apple': 6,
  'zucchini': 6,
  'carrot': 3,
  'mango': 10,
  'corn': 5,       // per ear
  'ground beef': 8,
  'beef': 8,
};

// Smart merge that converts unitless counts to weight when mixed with weight units
function smartMergeQuantities(parts, normKey) {
  // Clean all parts first
  const cleaned = parts.map(p => cleanQtyString(p)).filter(p => p);
  if (cleaned.length === 0) return '';
  if (cleaned.length === 1) return formatQtyString(cleaned[0]);

  // Parse all parts
  const parsed = cleaned.map(parseQty).filter(Boolean);
  parsed.forEach(p => { p.normUnit = normalizeUnit(p.unit); });

  // Check what types of units we have
  const hasWeight = parsed.some(p => getUnitGroup(p.normUnit) === 'weight');
  const hasVolume = parsed.some(p => getUnitGroup(p.normUnit) === 'volume');
  const hasUnitless = parsed.some(p => !p.normUnit && p.amount > 0);

  // If mixed weight + unitless and we have an average weight, convert everything to weight
  if (hasWeight && hasUnitless && AVG_WEIGHTS[normKey]) {
    const avgOz = AVG_WEIGHTS[normKey];
    const allAsWeight = parsed.map(p => {
      if (!p.normUnit && p.amount > 0) {
        return `${p.amount * avgOz} oz`;
      }
      return p.normUnit ? `${p.amount} ${p.unit}` : '';
    }).filter(Boolean);
    return mergeQuantities(allAsWeight);
  }

  // If only unitless counts, just sum them
  if (!hasWeight && !hasVolume && hasUnitless) {
    const total = parsed.reduce((sum, p) => sum + (p.normUnit ? 0 : p.amount), 0);
    // Check if there are also unit-ed parts
    const unitParts = parsed.filter(p => p.normUnit);
    if (unitParts.length > 0) {
      return mergeQuantities(cleaned);
    }
    return total > 0 ? formatAmount(total) : '';
  }

  return mergeQuantities(cleaned);
}

// Unit conversion tables (everything converts to a base unit per group)
const UNIT_GROUPS = {
  volume: {
    base: 'tsp',  // base unit in teaspoons
    units: {
      'tsp': 1,
      'tbsp': 3,
      'fl oz': 6,
      'cup': 48,
      'pint': 96,
      'quart': 192,
      'gallon': 768,
      'ml': 0.202884,
      'l': 202.884,
    }
  },
  weight: {
    base: 'oz',
    units: {
      'oz': 1,
      'lb': 16,
      'g': 0.035274,
      'kg': 35.274,
    }
  }
};

// Find which group a unit belongs to
function getUnitGroup(unit) {
  for (const [groupName, group] of Object.entries(UNIT_GROUPS)) {
    if (group.units[unit] !== undefined) return groupName;
  }
  return null;
}

// Convert amount from one unit to another within the same group
function convertUnit(amount, fromUnit, toUnit) {
  const group = Object.values(UNIT_GROUPS).find(g => g.units[fromUnit] !== undefined);
  if (!group || group.units[toUnit] === undefined) return null;
  const baseAmount = amount * group.units[fromUnit];
  return baseAmount / group.units[toUnit];
}

// Pick the best display unit for a given amount in base units
// Optimized for shopping (store-friendly amounts), not measuring
function bestDisplayUnit(baseAmount, groupName) {
  const group = UNIT_GROUPS[groupName];
  if (!group) return null;

  if (groupName === 'volume') {
    // >= 4 tbsp (¼ cup) → show in cups — easier to shop for
    if (baseAmount >= 12) return 'cup';    // 12 tsp = 4 tbsp = ¼ cup
    if (baseAmount >= 3) return 'tbsp';     // >= 1 tbsp
    return 'tsp';
  }

  if (groupName === 'weight') {
    // >= 8oz (½ lb) → show in lb
    if (baseAmount >= 8) return 'lb';
    return 'oz';
  }

  return null;
}

// Format a number nicely — use common fractions for cooking
function formatAmount(num) {
  if (num === 0) return '0';

  const whole = Math.floor(num);
  const frac = num - whole;

  // Common cooking fractions
  const fractions = [
    [0, ''], [1/8, '⅛'], [1/4, '¼'], [1/3, '⅓'], [3/8, '⅜'],
    [1/2, '½'], [5/8, '⅝'], [2/3, '⅔'], [3/4, '¾'], [7/8, '⅞'], [1, '']
  ];

  // Find closest fraction (within 0.05 tolerance)
  let bestFrac = '';
  let bestDiff = 1;
  for (const [val, sym] of fractions) {
    const diff = Math.abs(frac - val);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestFrac = sym;
    }
  }

  // If fraction rounds to 1, bump whole number
  if (bestFrac === '' && frac > 0.9) {
    return String(whole + 1);
  }

  if (whole === 0 && bestFrac) return bestFrac;
  if (bestFrac) return `${whole} ${bestFrac}`;
  if (whole > 0) return String(whole);

  // Fallback for weird numbers
  return parseFloat(num.toFixed(2)).toString();
}

// ============================================================
// PURCHASE QUANTITIES — convert "¾ cup ketchup" into "1 bottle"
// ============================================================
// Each entry: [regex on normalized name, pack]
//   pack.label  — what one package is called
//   pack.vol    — package size in teaspoons (for volume-measured needs)
//   pack.wt     — package size in ounces   (for weight-measured needs)
//   pack.count  — items per package        (for unitless counts)
//   pack.unit   — the count's unit, when it isn't bare ("clove")
//   pack.fixed  — always 1 package regardless of amount
const PACK_SIZES = [
  // ---- Dairy ----
  [/\b(heavy|whipping) cream\b/,            { label: 'pint',      vol: 96 }],
  [/\bhalf.and.half\b/,                     { label: 'pint',      vol: 96 }],
  [/\bsour cream\b/,                        { label: 'container', vol: 96 }],
  [/\bcream cheese\b/,                      { label: 'block',     wt: 8, vol: 48 }],
  [/\bcottage cheese|ricotta|mascarpone\b/, { label: 'container', wt: 15, vol: 90 }],
  [/\b(greek )?yogurt\b/,                   { label: 'container', vol: 96, wt: 32 }],
  [/\bbuttermilk\b/,                        { label: 'quart',     vol: 192 }],
  [/\bcoconut milk\b/,                      { label: 'can',       vol: 84, wt: 14 }],
  [/^(?!.*\b(coconut|evaporated|condensed|almond|oat|soy)\b).*\bmilk\b/, { label: 'half gallon', vol: 384 }],
  [/\bbutter\b/,                            { label: 'lb',        vol: 96, wt: 16, count: 4, unit: 'stick' }],
  [/\beggs?\b/,                             { label: 'dozen',     count: 12 }],
  [/\b(parmesan|parmigiano|pecorino|romano)\b/, { label: 'wedge', vol: 48, wt: 8 }],
  [/\b(feta|goat cheese|blue cheese|gorgonzola)\b/, { label: 'container', vol: 48, wt: 6 }],
  [/\b(shredded|grated)?\s*(cheddar|mozzarella|monterey jack|pepper jack|colby|swiss|gouda|provolone|gruyere|cheese)\b/, { label: 'bag', vol: 96, wt: 8 }],

  // ---- Produce ----
  [/^garlic$|\bgarlic cloves?\b/,           { label: 'head',      count: 10, unit: 'clove', vol: 10 }],   // ~1 tsp minced per clove
  [/\bgreen onions?\b|\bscallions?\b/,      { label: 'bunch',     count: 6 }],
  [/\bonions?\b/,                           { label: '',          vol: 48, count: 1 }],   // ~1 cup chopped per onion
  [/^(?!.*\b(pesto|seasoning|paste|sauce|oil|dried)\b).*\b(cilantro|parsley|basil|mint|dill|chives?|rosemary|thyme|sage|oregano|tarragon)\b/, { label: 'bunch', fixed: true, spiceBelow: 12 }],  // under ¼ cup → dried jar
  [/\bginger\b/,                            { label: 'piece',     fixed: true }],
  [/\b(spinach|arugula|kale|spring mix|salad greens|lettuce)\b/, { label: 'bag', vol: 240, wt: 5 }],
  [/\bstrawberr/,                            { label: 'lb',        vol: 144, wt: 16 }],
  [/\b(blueberr|raspberr|blackberr)/,        { label: 'pint',      vol: 96, wt: 6 }],
  [/\b(cherry|grape) tomato/,                { label: 'pint',      vol: 96, wt: 10 }],
  [/\bmushrooms?\b/,                        { label: 'package',   vol: 144, wt: 8 }],
  [/\bcelery\b/,                            { label: 'bunch',     count: 8, unit: 'stalk', vol: 240 }],
  [/\bcarrots?\b/,                          { label: 'bag',       count: 8, vol: 240, wt: 16 }],
  [/\blemon/,                                { label: 'lemon',     vol: 9, count: 1 }],   // 1 lemon ≈ 3 tbsp juice
  [/\blime/,                                 { label: 'lime',      vol: 6, count: 1 }],   // 1 lime ≈ 2 tbsp juice
  [/^corn$|\bcorn (on the cob|kernels?)$|\bears? of corn\b|\bsweet corn$/, { label: 'ear', count: 1, vol: 36 }],
  [/\bbroccoli|cauliflower\b/,              { label: 'head',      vol: 240, count: 1 }],

  // ---- Meat ----
  [/\bbacon\b/,                             { label: 'package',   count: 12, unit: 'slice', wt: 12 }],
  [/\b(sausage|bratwurst|italian sausage)\b/, { label: 'package', count: 5, unit: 'link', wt: 16 }],

  // ---- Bakery ----
  [/\b(tortillas?|pita|naan)\b/,            { label: 'package',   count: 8 }],
  [/\b(buns?|rolls?|bagels?)\b/,            { label: 'package',   count: 8 }],
  [/\bbread\b/,                             { label: 'loaf',      count: 20, unit: 'slice' }],

  // ---- Pantry with real sizes ----
  [/\b(chicken|beef|vegetable|bone) (broth|stock)\b/, { label: 'carton', vol: 192 }],
  [/\bflour\b/,                             { label: 'bag',       vol: 960, wt: 80 }],
  [/\b(brown|granulated|white|powdered|confectioner)?\s*sugar\b/, { label: 'bag', vol: 480, wt: 32 }],
  [/\brice\b/,                              { label: 'bag',       vol: 480, wt: 32 }],
  [/\b(pasta|spaghetti|penne|fettuccine|linguine|rigatoni|macaroni|noodles?|tortellini|orzo)\b/, { label: 'box', wt: 16, vol: 384 }],
  [/\b(rolled |old.fashioned |quick )?oats\b/, { label: 'container', vol: 720, wt: 42 }],
  [/\bpanko|bread ?crumbs\b/,               { label: 'container', vol: 192, wt: 8 }],
  [/\b(tomato|marinara|pasta|pizza) sauce\b/, { label: 'jar',     vol: 144, wt: 24 }],
  [/\bcoconut milk\b/,                      { label: 'can',       vol: 84, wt: 14 }],
  [/\bpeanut butter|almond butter\b/,       { label: 'jar',       vol: 144, wt: 16 }],
  [/\b(chocolate chips?)\b/,                { label: 'bag',       vol: 96, wt: 12 }],
  [/\b(walnuts?|pecans?|almonds?|cashews?|pine nuts?|peanuts?|pistachios?)\b/, { label: 'bag', vol: 96, wt: 8 }],
  [/\b(raisins?|dried cranberr(?:y|ies)|dried fruit)\b/, { label: 'bag', vol: 96, wt: 8 }],
  [/\btortilla chips\b/,                    { label: 'bag',       fixed: true }],
  [/\bsun.?dried tomato/,                    { label: 'jar',       vol: 48, wt: 8 }],
  [/\b(roasted red pepper|artichoke heart|pepperoncini|giardiniera|capers|pickles?)\b|\bolives?\b(?!\s*oil)/, { label: 'jar', vol: 96, wt: 12 }],
];

// Anything in these categories measured by volume (cups/tbsp/tsp) is bought as one container
const ONE_CONTAINER_CATS = ['pantry', 'beverages', 'household', 'snacks'];

function pluralLabel(label, n) {
  if (!label || n === 1) return label;
  if (/(lb|oz|dozen)$/.test(label)) return label;
  if (/(ch|sh|x|s)$/.test(label)) return label + 'es';
  return label + 's';
}

// Returns { buy, need } — buy is what to grab, need is the recipe amount (or '' when no conversion happened)
function purchaseQty(item, catId) {
  const need = item.qty || '';
  if (item.source !== 'recipe') return { buy: need, need: '' };

  const key = itemNormKey(item);
  const override = settings.purchaseOverrides && settings.purchaseOverrides[key];
  if (override) return { buy: override, need };
  // No amount at all ("scallions, for garnish") → one package if we know what it comes in
  if (!need) {
    for (const [re, pack] of PACK_SIZES) if (re.test(key) && pack.label) return { buy: `1 ${pack.label}`, need: '' };
    return { buy: '1', need: '' };   // "tomatoes, chopped" for serving → just buy one
  }

  const p = parseQty(need);
  if (!p) return { buy: need, need: '' };
  const unit = normalizeUnit(p.unit);
  // Already a store container ("1 can", "2 jars", "1 package") — that's what you buy
  if (/^(can|jar|package|bag|box|container|bottle|carton|loaf|bunch|head)s?$/.test(unit)) return { buy: need, need: '' };
  const group = getUnitGroup(unit);   // 'volume' | 'weight' | null
  const amt = p.amount;
  const tsp = group === 'volume' ? amt * UNIT_GROUPS.volume.units[unit] : null;
  const oz  = group === 'weight' ? amt * UNIT_GROUPS.weight.units[unit] : null;

  for (const [re, pack] of PACK_SIZES) {
    if (!re.test(key)) continue;
    if (pack.spiceBelow && catId !== 'produce' && tsp != null && tsp < pack.spiceBelow) return { buy: '1', need };
    let count = null;
    if (pack.fixed) count = 1;
    else if (tsp != null && pack.vol) count = tsp / pack.vol;
    else if (oz != null && pack.wt) count = oz / pack.wt;
    else if (!unit && pack.count) count = amt / pack.count;
    else if (unit && pack.unit && unit === pack.unit && pack.count) count = amt / pack.count;
    if (count == null) count = 1;   // matched but the recipe unit doesn't map — assume one package
    const n = Math.max(1, Math.ceil(count - 0.05));
    const label = pluralLabel(pack.label, n);
    // Skip the fine print when it would just repeat the number ("1 lime" / needs 1)
    const redundant = !unit && Math.abs(amt - n) < 0.01;
    return { buy: label ? `${n} ${label}` : String(n), need: redundant ? '' : need };
  }

  if (/^(pinch|dash)(es)?$/.test(unit)) return { buy: '1', need };
  // Shelf-stable items measured by the spoon or cup → one jar/bottle/bag
  if (ONE_CONTAINER_CATS.includes(catId) && (group === 'volume' || (group === 'weight' && oz < 12))) {
    return { buy: '1', need };
  }

  // Half a pepper, ¾ of an onion... you still buy a whole one
  if (!unit && amt > 0 && amt % 1 !== 0) return { buy: String(Math.ceil(amt)), need };
  // Already a purchasable amount (counts, weights, cans)
  return { buy: need, need: '' };
}

// Smart quantity merger with unit conversion
function mergeQuantities(parts) {
  const valid = parts.filter(p => p.trim());
  if (valid.length === 0) return '';
  if (valid.length === 1) return formatQtyString(valid[0]);

  const parsed = valid.map(parseQty).filter(Boolean);
  if (parsed.length === 0) return valid.join(' + ');

  // Normalize all units first
  parsed.forEach(p => { p.normUnit = normalizeUnit(p.unit); });

  // Group by unit group (volume, weight, or ungrouped)
  const volumeParts = [];
  const weightParts = [];
  const otherByUnit = {};
  const unparsed = [];

  parsed.forEach(p => {
    const group = getUnitGroup(p.normUnit);
    if (group === 'volume') {
      volumeParts.push(p);
    } else if (group === 'weight') {
      weightParts.push(p);
    } else if (p.normUnit) {
      if (!otherByUnit[p.normUnit]) otherByUnit[p.normUnit] = { amount: 0, unit: p.normUnit };
      otherByUnit[p.normUnit].amount += p.amount;
    } else if (p.amount) {
      if (!otherByUnit['_none']) otherByUnit['_none'] = { amount: 0, unit: '' };
      otherByUnit['_none'].amount += p.amount;
    } else {
      unparsed.push(p.raw);
    }
  });

  const results = [];

  // Merge volume units
  if (volumeParts.length > 0) {
    let totalTsp = 0;
    volumeParts.forEach(p => {
      totalTsp += p.amount * UNIT_GROUPS.volume.units[p.normUnit];
    });
    const displayUnit = bestDisplayUnit(totalTsp, 'volume');
    const displayAmount = totalTsp / UNIT_GROUPS.volume.units[displayUnit];
    results.push(`${formatAmount(displayAmount)} ${displayUnit}`);
  }

  // Merge weight units
  if (weightParts.length > 0) {
    let totalOz = 0;
    weightParts.forEach(p => {
      totalOz += p.amount * UNIT_GROUPS.weight.units[p.normUnit];
    });
    const displayUnit = bestDisplayUnit(totalOz, 'weight');
    const displayAmount = totalOz / UNIT_GROUPS.weight.units[displayUnit];
    results.push(`${formatAmount(displayAmount)} ${displayUnit}`);
  }

  // Other units — sum all unitless counts together
  let unitlessTotal = 0;
  const namedUnits = {};

  Object.entries(otherByUnit).forEach(([key, g]) => {
    if (key === '_none') {
      unitlessTotal += g.amount;
    } else {
      if (!namedUnits[g.unit]) namedUnits[g.unit] = 0;
      namedUnits[g.unit] += g.amount;
    }
  });

  // If we have both named units and unitless, try to combine
  // If there's already a volume or weight result, fold unitless into that or drop it
  if (results.length > 0 && unitlessTotal > 0) {
    // Already have a unit-based result; unitless counts are likely redundant
    // Only add if no other result exists
  } else if (unitlessTotal > 0) {
    const namedKeys = Object.keys(namedUnits);
    if (namedKeys.length > 0) {
      // Prefer the named unit over bare count
      namedKeys.forEach(u => {
        results.push(`${formatAmount(namedUnits[u])} ${u}`);
      });
    } else {
      results.push(formatAmount(unitlessTotal));
    }
  }

  // Add any named non-volume/non-weight units that aren't already covered
  if (unitlessTotal === 0) {
    Object.values(namedUnits).forEach((amt, i) => {
      const u = Object.keys(namedUnits)[i];
      results.push(`${formatAmount(amt)} ${u}`);
    });
  }

  // Return just the first result if multiple — prefer unit-based over unitless
  if (results.length === 0) return '';
  return results[0];
}

// Format a single qty string with normalized units
function formatQtyString(str) {
  str = cleanQtyString(str);
  const p = parseQty(str);
  if (!p) return str;
  const norm = normalizeUnit(p.unit);
  if (!norm) {
    if (p.amount === 0) return '';
    return formatAmount(p.amount);
  }
  return `${formatAmount(p.amount)} ${norm}`;
}

// Clean a qty string: strip prep words, descriptors, notes
function cleanQtyString(str) {
  if (!str) return '';
  str = str.trim();

  // Ranges ("6-8", "2 to 3", "1½–2") → use the upper bound so you never come up short
  str = str.replace(/^([\d\s/.¼½¾⅓⅔⅛⅜⅝⅞]+?)\s*(?:-|–|to)\s*([\d\s/.¼½¾⅓⅔⅛⅜⅝⅞]+)/i, '$2');

  // Handle "4 (6 oz each)" → "24 oz"
  const eachMatch = str.match(/^(\d+)\s*\(\s*([\d.]+)\s*(oz|lb|g|kg)\s*each\s*\)/i);
  if (eachMatch) {
    const count = parseInt(eachMatch[1]);
    const perUnit = parseFloat(eachMatch[2]);
    const unit = eachMatch[3];
    return `${count * perUnit} ${unit}`;
  }

  // Handle "4 (6-ounce) fillets" → "24 oz"
  const parenSizeMatch = str.match(/^(\d+)\s*\(\s*([\d.]+)[- ]*(ounce|oz|pound|lb)\s*\)\s*/i);
  if (parenSizeMatch) {
    const count = parseInt(parenSizeMatch[1]);
    const perUnit = parseFloat(parenSizeMatch[2]);
    const unit = normalizeUnit(parenSizeMatch[3]);
    return `${count * perUnit} ${unit}`;
  }

  // Remove parenthetical notes: "(about 2 lbs)" → keep the amount if useful
  const aboutMatch = str.match(/\(\s*about\s+([\d./]+\s*(?:lb|lbs|oz|g|kg|cup|cups))\s*\)/i);
  if (aboutMatch) {
    // Use the parenthetical amount instead
    str = aboutMatch[1];
    return str;
  }

  // Strip all parenthetical content
  str = str.replace(/\s*\(.*?\)\s*/g, ' ').trim();

  // Remove prep/descriptor words after the unit
  // Match: number + unit + junk  OR  number + junk
  const prepJunk = /[,;]\s*.*$/;  // everything after comma/semicolon
  str = str.replace(prepJunk, '').trim();

  // Strip trailing descriptor words that aren't units
  const trailingJunk = /\s+(to taste|divided|or more|or less|or to taste|plus more|as needed|for garnish|for serving|for topping|optional|approximately|about|roughly|packed|heaping|rounded|scant|generous|level|sifted|melted|softened|at room temperature|room temperature|cold|warm|hot|chilled|frozen|thawed|drained|rinsed|trimmed|peeled|minced|chopped|diced|sliced|thinly sliced|cubed|crushed|grated|shredded|julienned|cut into.*|torn|broken|crumbled|uncooked|cooked|fresh|dried|ground|large|medium|small|thin|thick|ripe|firm|boneless|skinless|each|total|approximately)$/i;

  let prev = '';
  while (prev !== str) {
    prev = str;
    str = str.replace(trailingJunk, '').trim();
  }

  return str;
}

function parseQty(str) {
  str = cleanQtyString(str);
  if (!str) return null;

  // Handle unicode fractions: ½, ¼, ¾, ⅓, ⅔, ⅛, ⅜, ⅝, ⅞
  const unicodeFracs = { '½': 0.5, '¼': 0.25, '¾': 0.75, '⅓': 0.333, '⅔': 0.667, '⅛': 0.125, '⅜': 0.375, '⅝': 0.625, '⅞': 0.875 };
  for (const [sym, val] of Object.entries(unicodeFracs)) {
    const uniMatch = str.match(new RegExp(`^(\\d+)?\\s*${sym}\\s*(.*)$`));
    if (uniMatch) {
      const whole = uniMatch[1] ? parseInt(uniMatch[1]) : 0;
      let unit = (uniMatch[2] || '').trim();
      // Only keep the unit if it's a real unit word
      unit = extractUnit(unit);
      return { amount: whole + val, unit, raw: str };
    }
  }

  // Handle fractions like "1/2", "1 1/2"
  const fracMatch = str.match(/^(\d+)?\s*(\d+)\/(\d+)\s*(.*)?$/);
  if (fracMatch) {
    const whole = fracMatch[1] ? parseInt(fracMatch[1]) : 0;
    const num = parseInt(fracMatch[2]);
    const den = parseInt(fracMatch[3]);
    let unit = (fracMatch[4] || '').trim();
    unit = extractUnit(unit);
    return { amount: whole + num / den, unit, raw: str };
  }

  // Handle decimal or whole numbers
  const numMatch = str.match(/^([\d.]+)\s*(.*)?$/);
  if (numMatch) {
    const amount = parseFloat(numMatch[1]);
    let unit = (numMatch[2] || '').trim();
    unit = extractUnit(unit);
    return { amount, unit, raw: str };
  }

  return { amount: 0, unit: '', raw: str };
}

// Extract only a valid unit from the beginning of a string, ignore the rest
function extractUnit(str) {
  if (!str) return '';
  str = str.trim().toLowerCase();

  const unitPatterns = [
    'tablespoons?', 'teaspoons?', 'tbsp', 'tbs', 'tb', 'tsp', 'ts',
    'cups?', 'fl\\.?\\s*oz', 'fluid\\s+ounces?',
    'pints?', 'pt', 'quarts?', 'qt', 'gallons?', 'gal',
    'ounces?', 'oz', 'pounds?', 'lbs?', 'lb',
    'grams?', 'g', 'kg', 'kilograms?',
    'milliliters?', 'ml', 'liters?', 'l',
    'cloves?', 'cans?', 'bunch(?:es)?',
    'pinch(?:es)?', 'dash(?:es)?',
    'sprigs?', 'slices?', 'pieces?', 'heads?', 'stalks?', 'sticks?',
    'packages?', 'pkg', 'bags?', 'containers?', 'bottles?', 'jars?', 'boxes?',
    'ears?', 'envelopes?', 'loa(?:f|ves)',
    'c',
  ];

  const pattern = new RegExp(`^(${unitPatterns.join('|')})\\.?(?:\\s|$)`, 'i');
  const match = str.match(pattern);
  if (match) return match[1];
  return '';  // No valid unit found — return empty, not the junk text
}

function normalizeUnit(unit) {
  if (!unit) return '';
  unit = unit.toLowerCase().trim().replace(/\.$/, '');
  const aliases = {
    'tbsp': 'tbsp', 'tablespoon': 'tbsp', 'tablespoons': 'tbsp', 'tbs': 'tbsp', 'tb': 'tbsp',
    'tsp': 'tsp', 'teaspoon': 'tsp', 'teaspoons': 'tsp', 'ts': 'tsp',
    'cup': 'cup', 'cups': 'cup', 'c': 'cup',
    'fl oz': 'fl oz', 'fluid ounce': 'fl oz', 'fluid ounces': 'fl oz',
    'pint': 'pint', 'pints': 'pint', 'pt': 'pint',
    'quart': 'quart', 'quarts': 'quart', 'qt': 'quart',
    'gallon': 'gallon', 'gallons': 'gallon', 'gal': 'gallon',
    'oz': 'oz', 'ounce': 'oz', 'ounces': 'oz',
    'lb': 'lb', 'lbs': 'lb', 'pound': 'lb', 'pounds': 'lb',
    'g': 'g', 'gram': 'g', 'grams': 'g',
    'kg': 'kg', 'kilogram': 'kg', 'kilograms': 'kg',
    'ml': 'ml', 'milliliter': 'ml', 'milliliters': 'ml',
    'l': 'l', 'liter': 'l', 'liters': 'l',
    'clove': 'clove', 'cloves': 'clove',
    'can': 'can', 'cans': 'can',
    'bunch': 'bunch', 'bunches': 'bunch',
    'pinch': 'pinch', 'pinches': 'pinch',
    'dash': 'dash', 'dashes': 'dash',
    'sprig': 'sprig', 'sprigs': 'sprig',
    'slice': 'slice', 'slices': 'slice',
    'piece': 'piece', 'pieces': 'piece',
    'head': 'head', 'heads': 'head',
    'stalk': 'stalk', 'stalks': 'stalk',
    'ear': 'ear', 'ears': 'ear',
    'envelope': 'envelope', 'envelopes': 'envelope',
    'package': 'package', 'packages': 'package', 'pkg': 'package',
  };
  return aliases[unit] || unit;
}

// Build a single item row (checkbox, name, qty, delete, recipe tags) for a given category
function buildItemRow(item, cat, container) {
  const row = document.createElement('div');
  row.className = 'item-row' + (item.checked ? ' checked' : '');

  // Qty box — the purchase quantity; the recipe amount goes in the fine print
  const pq = purchaseQty(item, cat.id);
  const qtyInput = document.createElement('input');
  qtyInput.className = 'item-qty';
  qtyInput.type = 'text';
  qtyInput.inputMode = 'text';
  qtyInput.placeholder = 'qty';
  qtyInput.value = pq.buy;
  qtyInput.setAttribute('aria-label', `Quantity of ${item.name}`);
  qtyInput.title = pq.need ? `Recipe needs ${pq.need}` : '';
  row.appendChild(qtyInput);

  // Name + fine print
  const body = document.createElement('div');
  body.className = 'item-body';
  const nameSpan = document.createElement('span');
  nameSpan.className = 'item-name';
  nameSpan.textContent = item.name;
  nameSpan.title = 'Tap to rename, move, or mark as staple';
  nameSpan.onclick = (e) => { e.stopPropagation(); openItemSheet(item, cat); };
  body.appendChild(nameSpan);

  const used = item.usedBy || [];
  if (pq.need || used.length) {
    const sub = document.createElement('div');
    sub.className = 'item-sub';
    if (pq.need) {
      const needEl = document.createElement('span');
      needEl.className = 'item-need';
      needEl.textContent = `needs ${pq.need}`;
      sub.appendChild(needEl);
    }
    if (used.length) {
      const tagsWrap = document.createElement('div');
      tagsWrap.className = 'recipe-tags-wrap';
      used.forEach(r => {
        const tag = document.createElement('a');
        tag.className = 'recipe-tag';
        tag.href = r.url;
        tag.target = '_blank';
        tag.rel = 'noopener';
        tag.textContent = r.title;
        tag.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); window.open(r.url, '_blank'); });
        tagsWrap.appendChild(tag);
      });
      if (used.length === 1) {
        sub.appendChild(tagsWrap);
      } else {
        // Several recipes: show a count; tap to see them
        const summary = document.createElement('button');
        summary.className = 'recipe-summary';
        summary.type = 'button';
        summary.textContent = `${used.length} recipes`;
        summary.setAttribute('aria-expanded', 'false');
        summary.onclick = (e) => {
          e.stopPropagation();
          const open = !tagsWrap.classList.contains('open');
          tagsWrap.classList.toggle('open', open);
          summary.setAttribute('aria-expanded', String(open));
        };
        tagsWrap.classList.add('collapsible');
        sub.appendChild(summary);
        body.appendChild(sub);
        body.appendChild(tagsWrap);
      }
    }
    if (!sub.parentNode) body.appendChild(sub);
  }
  row.appendChild(body);

  // Delete button
  const delBtn = document.createElement('button');
  delBtn.className = 'item-delete';
  delBtn.setAttribute('aria-label', `Delete ${item.name}`);
  delBtn.innerHTML = '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="6" y1="6" x2="18" y2="18"></line><line x1="18" y1="6" x2="6" y2="18"></line></svg>';
  row.appendChild(delBtn);

  // Checkbox (right side, category color)
  const label = document.createElement('label');
  label.className = 'checkbox-wrap';
  label.style.setProperty('--cat-color', cat.color);
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.checked = item.checked;
  cb.setAttribute('aria-label', `${item.name} in cart`);
  const checkmark = document.createElement('div');
  checkmark.className = 'checkmark';
  checkmark.innerHTML = '<svg viewBox="0 0 16 16"><polyline points="3.5 8 6.5 11.5 12.5 4.5"/></svg>';
  label.appendChild(cb);
  label.appendChild(checkmark);
  row.appendChild(label);

  cb.onchange = (e) => {
    // A sync update may have replaced the item since this row was drawn — use the live copy
    let live = item;
    if (item.id) {
      for (const c of CATEGORIES) { const f = (state[c.id] || []).find(i => i.id === item.id); if (f) { live = f; break; } }
    }
    live.checked = e.target.checked;
    saveState();
    // Let the check animation show before the row moves to the other tab
    const moves = currentView === 'cart' || settings.sinkChecked;
    if (moves) { row.classList.add('leaving'); setTimeout(render, 220); }
    else if (live !== item) render();
    else { row.classList.toggle('checked', live.checked); updateProgress(); }
  };
  qtyInput.onchange = (e) => {
    const v = e.target.value.trim();
    if (item.source === 'recipe') {
      // Recipe items are regenerated on every rebuild, so remember the edit as a purchase override
      const key = itemNormKey(item);
      if (!settings.purchaseOverrides) settings.purchaseOverrides = {};
      if (v) settings.purchaseOverrides[key] = v; else delete settings.purchaseOverrides[key];
      saveSettings();
      render();
    } else {
      item.qty = v;
      saveState();
    }
  };
  delBtn.onclick = () => {
    const arr = state[cat.id] || [];
    let i = arr.indexOf(item);
    if (i === -1 && item.id) i = arr.findIndex(x => x.id === item.id);
    if (i !== -1) arr.splice(i, 1);
    saveState();
    render();
  };

  container.appendChild(row);
}

let firstRenderDone = false;
// Open/close a section in place — no list rebuild, so nothing flashes
function toggleSection(id, header, container) {
  collapsed[id] = !collapsed[id];
  header.classList.toggle('collapsed', !!collapsed[id]);
  container.classList.toggle('hidden', !!collapsed[id]);
}

function render() {
  const app = document.getElementById('app');
  app.innerHTML = '';
  app.classList.toggle('list-intro', !firstRenderDone);
  if (!firstRenderDone) { firstRenderDone = true; setTimeout(() => app.classList.remove('list-intro'), 700); }

  const cats = orderedCategories();
  const cartView = currentView === 'cart';
  let shownSections = 0;

  cats.forEach((cat, catPos) => {
    const allItems = state[cat.id] || [];
    // List tab: everything (or only unchecked when "Hide checked" is on). In cart tab: only checked.
    let items = allItems;
    if (cartView) items = allItems.filter(i => i.checked);
    else if (settings.sinkChecked) items = allItems.filter(i => !i.checked);
    if (cartView && items.length === 0) return;
    shownSections++;
    const checkedCount = allItems.filter(i => i.checked).length;
    const isCollapsed = collapsed[(cartView ? 'cart:' : '') + cat.id];

    const section = document.createElement('div');
    section.className = 'category';

    // Header — a soft tinted bar in the category's color
    const header = document.createElement('div');
    header.className = 'cat-header' + (isCollapsed ? ' collapsed' : '');
    header.style.setProperty('--cat', cat.color);

    // Reorder buttons
    const reorder = document.createElement('div');
    reorder.className = 'cat-reorder';
    const upBtn = document.createElement('button');
    upBtn.className = 'cat-move';
    upBtn.innerHTML = '▲';
    upBtn.disabled = catPos === 0;
    upBtn.onclick = (e) => { e.stopPropagation(); moveCategory(cat.id, -1); };
    const downBtn = document.createElement('button');
    downBtn.className = 'cat-move';
    downBtn.innerHTML = '▼';
    downBtn.disabled = catPos === cats.length - 1;
    downBtn.onclick = (e) => { e.stopPropagation(); moveCategory(cat.id, 1); };
    reorder.appendChild(upBtn);
    reorder.appendChild(downBtn);

    const headerLeft = document.createElement('div');
    headerLeft.style.cssText = 'display:flex;align-items:center;flex:1;';
    headerLeft.appendChild(reorder);
    const h2 = document.createElement('h2');
    h2.textContent = cat.name;
    headerLeft.appendChild(h2);

    const meta = document.createElement('div');
    meta.className = 'cat-meta';
    meta.innerHTML = `
      <span class="cat-count">${cartView ? items.length : (allItems.length > 0 ? checkedCount + '/' + allItems.length : '')}</span>
      <svg class="cat-chevron" aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>
    `;

    header.appendChild(headerLeft);
    header.appendChild(meta);

    section.appendChild(header);

    // Items container
    const container = document.createElement('div');
    container.className = 'cat-items' + (isCollapsed ? ' hidden' : '');
    header.onclick = () => toggleSection((cartView ? 'cart:' : '') + cat.id, header, container);

    items.forEach((item) => {
      buildItemRow(item, cat, container);
    });

    if (cartView) {
      section.appendChild(container);
      app.appendChild(section);
      return;
    }

    // Add item row
    const addRow = document.createElement('div');
    addRow.className = 'add-row';

    const addIcon = document.createElement('div');
    addIcon.className = 'add-icon';
    addIcon.textContent = '+';
    addRow.appendChild(addIcon);

    const addInput = document.createElement('input');
    addInput.className = 'add-input';
    addInput.type = 'text';
    addInput.placeholder = 'Add item...';
    addInput.setAttribute('enterkeyhint', 'next');
    addRow.appendChild(addInput);

    const addQty = document.createElement('input');
    addQty.className = 'add-qty';
    addQty.type = 'text';
    addQty.inputMode = 'text';
    addQty.placeholder = 'qty';
    addQty.setAttribute('enterkeyhint', 'done');
    addRow.appendChild(addQty);

    function submitAdd() {
      if (addInput.value.trim()) {
        state[cat.id].push({ name: addInput.value.trim(), qty: addQty.value.trim(), checked: false, id: uid(), source: 'manual' });
        saveState();
        render();
        setTimeout(() => {
          const cats = document.querySelectorAll('.category');
          const catIdx = CATEGORIES.findIndex(c => c.id === cat.id);
          if (cats[catIdx]) {
            const inp = cats[catIdx].querySelector('.add-input');
            if (inp) inp.focus();
          }
        }, 50);
      }
    }

    addInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        addQty.focus();
      }
    });

    addQty.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitAdd();
      }
    });

    container.appendChild(addRow);
    section.appendChild(container);
    app.appendChild(section);
  });

  if (cartView && shownSections === 0) {
    const empty = document.createElement('div');
    empty.className = 'view-empty';
    empty.textContent = 'Nothing in your cart yet. Check items off on the List tab and they show up here.';
    app.appendChild(empty);
  }

  updateProgress();
}

function updateProgress() {
  let total = 0, checked = 0;
  CATEGORIES.forEach(cat => {
    const items = state[cat.id] || [];
    const named = items.filter(i => i.name.trim());
    total += named.length;
    checked += named.filter(i => i.checked).length;
  });

  const pct = total > 0 ? (checked / total * 100) : 0;
  document.getElementById('progressFill').style.width = pct + '%';
  const activeRecipes = recipes.filter(r => r.active).length;
  const recipeNote = activeRecipes ? ` · ${activeRecipes} recipe${activeRecipes > 1 ? 's' : ''}` : '';
  document.getElementById('progressText').textContent =
    total === 0 ? 'No items yet' :
    checked === total ? `All done! ${total} items` + recipeNote :
    `${checked} of ${total} in cart` + recipeNote;
  const badge = document.getElementById('cartBadge');
  if (badge) badge.textContent = checked ? ` · ${checked}` : '';
}

function uncheckAll() {
  CATEGORIES.forEach(cat => {
    (state[cat.id] || []).forEach(item => item.checked = false);
  });
  saveState();
  render();
}

let allCollapsed = false;
function toggleCollapseAll() {
  allCollapsed = !allCollapsed;
  CATEGORIES.forEach(cat => {
    collapsed[cat.id] = allCollapsed;
    collapsed['cart:' + cat.id] = allCollapsed;
  });
  recipesCollapsed = allCollapsed;
  render();
  renderRecipes();
}

// --- Views (bottom tabs) ---
const VIEW_TITLES = { list: 'Groceries', recipes: 'Recipes', cart: 'In cart', settings: 'Settings' };
let currentView = 'list';
try { const v = sessionStorage.getItem('groceryView'); if (VIEW_TITLES[v]) currentView = v; } catch (e) {}

function setView(view) {
  if (!VIEW_TITLES[view]) view = 'list';
  const changed = view !== currentView;
  currentView = view;
  try { sessionStorage.setItem('groceryView', view); } catch (e) {}
  document.body.dataset.view = view;
  document.getElementById('viewTitle').textContent = VIEW_TITLES[view];
  document.querySelectorAll('.tabbar .tab').forEach(t => {
    const on = t.dataset.view === view;
    t.classList.toggle('active', on);
    if (on) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current');
  });
  if (view === 'recipes') { recipesCollapsed = false; renderRecipes(); }
  if (view === 'settings') updateSettingsUI();
  if (view === 'list' || view === 'cart') render();
  if (changed) window.scrollTo(0, 0);
}

// Kept for older callers: opens/closes the Settings tab
function toggleSettings() {
  setView(currentView === 'settings' ? 'list' : 'settings');
}

function applyTheme() {
  document.body.classList.toggle('dark', !!settings.darkMode);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', settings.darkMode ? '#141518' : '#FFFFFF');
}

function updateSettingsUI() {
  const rv = document.getElementById('reviewRecipesToggle');
  if (rv) rv.classList.toggle('on', settings.reviewRecipes !== false);
  document.getElementById('sinkCheckedToggle').classList.toggle('on', settings.sinkChecked);
  document.getElementById('darkModeToggle').classList.toggle('on', settings.darkMode);
}

function toggleReviewRecipes() {
  settings.reviewRecipes = settings.reviewRecipes === false;
  saveSettings();
  updateSettingsUI();
}

function toggleSinkChecked() {
  settings.sinkChecked = !settings.sinkChecked;
  saveSettings();
  updateSettingsUI();
  render();
}

function toggleDarkMode() {
  settings.darkMode = !settings.darkMode;
  saveSettings();
  applyTheme();
  updateSettingsUI();
}

function checkForUpdates() {
  const statusEl = document.getElementById('updateCheckStatus');
  statusEl.textContent = 'Checking…';
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.getRegistration().then((reg) => {
      if (!reg) { statusEl.textContent = 'N/A'; return; }
      reg.update().then(() => {
        setTimeout(() => {
          if (reg.waiting || reg.installing) {
            statusEl.textContent = 'Update found!';
            if (reg.waiting) showUpdateBanner(reg);
          } else {
            statusEl.textContent = 'Up to date';
            setTimeout(() => { statusEl.textContent = ''; }, 2500);
          }
        }, 1200);
      }).catch(() => { statusEl.textContent = 'Error'; });
    });
  } else {
    statusEl.textContent = 'N/A';
  }
}


// --- Item editor sheet (rename / move category / staple) ---
let sheetItem = null, sheetCat = null, sheetSelectedCat = null, sheetStaple = false;

function itemNormKey(item) {
  return item.normKey || normalizeIngredientName(item.name);
}

function openItemSheet(item, cat) {
  sheetItem = item; sheetCat = cat; sheetSelectedCat = cat.id;
  sheetStaple = settings.staples.includes(itemNormKey(item));
  document.getElementById('sheetName').value = item.name;

  const cats = document.getElementById('sheetCats');
  cats.innerHTML = '';
  CATEGORIES.forEach(c => {
    const b = document.createElement('button');
    b.className = 'sheet-cat' + (c.id === sheetSelectedCat ? ' selected' : '');
    b.style.setProperty('--cat-color', c.color);
    b.textContent = c.name;
    b.onclick = () => {
      sheetSelectedCat = c.id;
      cats.querySelectorAll('.sheet-cat').forEach(x => x.classList.remove('selected'));
      b.classList.add('selected');
    };
    cats.appendChild(b);
  });

  document.getElementById('sheetStapleToggle').classList.toggle('on', sheetStaple);
  document.getElementById('itemSheetOverlay').classList.add('open');
  document.getElementById('itemSheet').classList.add('open');
}

function closeItemSheet() {
  document.getElementById('itemSheetOverlay').classList.remove('open');
  document.getElementById('itemSheet').classList.remove('open');
  sheetItem = null;
}

function toggleSheetStaple() {
  sheetStaple = !sheetStaple;
  document.getElementById('sheetStapleToggle').classList.toggle('on', sheetStaple);
}

function saveItemSheet() {
  if (!sheetItem) return;
  const item = sheetItem, fromCat = sheetCat;
  const key = itemNormKey(item);
  const newName = document.getElementById('sheetName').value.trim();

  // Rename — recipe items get a remembered override (they're regenerated on every rebuild)
  if (newName && newName !== item.name) {
    item.name = newName;
    if (item.source === 'recipe') settings.nameOverrides[key] = newName;
  }

  // Staple — remembered by normalized name
  const idx = settings.staples.indexOf(key);
  if (sheetStaple && idx === -1) settings.staples.push(key);
  if (!sheetStaple && idx !== -1) settings.staples.splice(idx, 1);

  // Move category — remembered so future recipes put it in the right place
  if (sheetSelectedCat && sheetSelectedCat !== fromCat.id) {
    const arr = state[fromCat.id];
    const i = arr.indexOf(item);
    if (i !== -1) arr.splice(i, 1);
    (state[sheetSelectedCat] = state[sheetSelectedCat] || []).push(item);
    settings.categoryOverrides[key] = sheetSelectedCat;
  }

  saveSettings();
  saveState();
  closeItemSheet();
  // Recipe items rebuild so overrides apply to merged quantities/tags too
  if (item.source === 'recipe') rebuildGroceryList();
  render();
}

// --- Share / copy list as text ---
function buildListText() {
  const lines = [];
  orderedCategories().forEach(cat => {
    const items = (state[cat.id] || []).filter(i => !i.checked);
    if (!items.length) return;
    lines.push(cat.name.toUpperCase());
    items.forEach(i => { const b = purchaseQty(i, cat.id).buy; lines.push(`- ${i.name}${b ? ' (' + b + ')' : ''}`); });
    lines.push('');
  });
  return lines.join('\n').trim();
}

async function shareList() {
  const text = buildListText();
  if (!text) { showToast('Nothing left to buy!'); return; }
  try {
    if (navigator.share) {
      await navigator.share({ title: 'Grocery List', text });
      return;
    }
  } catch(e) { if (e && e.name === 'AbortError') return; }
  try {
    await navigator.clipboard.writeText(text);
    showToast('List copied to clipboard');
  } catch(e) {
    // Last resort: a temporary textarea
    const ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); showToast('List copied to clipboard'); } catch(e2) { showToast('Could not copy'); }
    document.body.removeChild(ta);
  }
}

let toastTimer = null;
function showToast(msg) {
  let t = document.getElementById('toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; t.className = 'toast'; document.body.appendChild(t); }
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
}

function showClearModal() {
  document.getElementById('clearModal').classList.add('active');
}

function hideClearModal() {
  document.getElementById('clearModal').classList.remove('active');
}

function clearAll() {
  CATEGORIES.forEach(cat => { state[cat.id] = []; });
  // Deactivate all recipes but keep them saved
  recipes.forEach(r => { r.active = false; });
  saveState();
  saveRecipes();
  hideClearModal();
  render();
  renderRecipes();
}

function adjustColor(hex, amount) {
  let r = parseInt(hex.slice(1,3), 16) + amount;
  let g = parseInt(hex.slice(3,5), 16) + amount;
  let b = parseInt(hex.slice(5,7), 16) + amount;
  r = Math.max(0, Math.min(255, r));
  g = Math.max(0, Math.min(255, g));
  b = Math.max(0, Math.min(255, b));
  return '#' + [r,g,b].map(c => c.toString(16).padStart(2,'0')).join('');
}

function escHtml(s) {
  const d = document.createElement('div');
  d.textContent = s;
  return d.innerHTML;
}

// Close modal on overlay tap
document.getElementById('clearModal').addEventListener('click', (e) => {
  if (e.target === e.currentTarget) hideClearModal();
});

// One-time migration: re-parse stored recipe ingredients through the new parser
function migrateRecipes() {
  const PARSER_VERSION = 14;  // bump this number when parser improves
  try {
    const currentVersion = parseInt(localStorage.getItem('parserVersion') || '0');
    if (currentVersion >= PARSER_VERSION) return;

    let changed = false;
    recipes.forEach(recipe => {
      if (!recipe.ingredients) return;
      recipe.ingredients = recipe.ingredients
        .map(ing => {
          // New-style ingredient: re-run the current parser on the original line, then re-apply fixes
          if (ing.raw) return storedIngredient(ingredientFromRaw(ing.raw, ing.fix));
          let name = ing.name || '';
          let qty = ing.qty || '';

          // Strip Optional prefixes that survived previous migrations
          name = name.replace(/^(?:optional|for the|for)\s*(?:toppings?|ingredients?|garnish(?:es)?|topping|serving|the sauce|the salad|the dressing)?[:\s]*/i, '').trim();

          // If name contains "Juice of/and zest of N item", re-parse it
          const juiceMatch = name.match(/^(?:juice|zest|juice and zest|zest and juice)\s+of\s+(\d+)\s+(.+)$/i);
          if (juiceMatch) {
            qty = juiceMatch[1];
            name = juiceMatch[2];
          }

          // If qty is empty but name starts with a number, try to re-parse the whole thing
          if (!qty && name.match(/^\d/)) {
            const reparsed = parseIngredientString(name);
            name = reparsed.name;
            qty = reparsed.qty;
          }

          // Decode stray HTML entities ("&nbsp;") saved by older parsers
          name = decodeEntities(name).replace(/\s+/g, ' ').trim();

          // If the name starts with a unit that an older parser missed ("c. ketchup" with qty "3/4"),
          // re-parse qty + name together so the unit moves into the quantity
          if (qty && !extractUnit(qty.replace(/^[\d\s/.\-¼½¾⅓⅔⅛⅜⅝⅞]+/, '')) && extractUnit(name)) {
            const reparsed = parseIngredientString(`${qty} ${name}`);
            if (reparsed.name) { name = reparsed.name; qty = reparsed.qty; }
          }

          // Run through cleanIngName
          name = cleanIngName(name);

          // Re-format qty
          qty = qty ? formatQtyString(qty) : '';

          // Re-categorize
          const category = name ? categorizeIngredient(name, qty) : (ing.category || 'pantry');

          return { name, qty, category };
        })
        .filter(ing => ing.raw || (ing.name && ing.name.length >= 2 && !shouldExcludeIngredient(ing.name) && !isJustUnit(ing.name)));
      changed = true;
    });

    if (changed) {
      saveRecipes();
      if (recipes.some(r => r.active)) {
        rebuildGroceryList();
      }
    }

    localStorage.setItem('parserVersion', String(PARSER_VERSION));
  } catch(e) {
    console.error('Migration error:', e);
  }
}


// ============================================================
// CLOUD SYNC — shared helpers (the Firebase connection lives in sync.js)
// ============================================================
// The cloud copy is one document: { items: {id: item}, recipes: {id: recipe}, settings: {...} }.
// Changes are sent as field-level diffs, so two people checking different items at the
// same time never overwrite each other.

var appReadyResolve;
const appReady = new Promise(r => { appReadyResolve = r; });
window.appReady = appReady;

// Settings that stay per-device and are never synced
const LOCAL_ONLY_SETTINGS = ['darkMode', 'sinkChecked', 'reviewRecipes'];

var applyingRemote = false;  // var: save functions can run before this line executes
function notifyCloud() {
  if (applyingRemote) return;
  if (window.cloudSync && typeof window.cloudSync.schedulePush === 'function') window.cloudSync.schedulePush();
}

function isPlainObject(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
function clean(v) { return v === undefined ? null : JSON.parse(JSON.stringify(v)); }
// JSON with sorted keys, so {a,b} and {b,a} compare equal (Firestore returns map keys sorted)
function stableStr(v) {
  if (Array.isArray(v)) return '[' + v.map(stableStr).join(',') + ']';
  if (isPlainObject(v)) return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stableStr(v[k])).join(',') + '}';
  return JSON.stringify(v === undefined ? null : v);
}

// Local app data → cloud shape
function cloudFromLocal() {
  const items = {};
  CATEGORIES.forEach(cat => {
    (state[cat.id] || []).forEach((item, pos) => {
      if (!item || !item.id) return;
      items[item.id] = clean({ ...item, cat: cat.id, pos });
    });
  });
  const recs = {};
  recipes.forEach((r, pos) => {
    if (!r) return;
    if (!r.id) r.id = uid();
    recs[r.id] = clean({ ...r, pos });
  });
  const st = {};
  Object.keys(settings).forEach(k => {
    if (LOCAL_ONLY_SETTINGS.includes(k)) return;
    if (k === 'staples') { st.staples = {}; (settings.staples || []).forEach(x => { if (x) st.staples[x] = true; }); return; }
    st[k] = clean(settings[k]);
  });
  return { items, recipes: recs, settings: st };
}

// Cloud shape → local app data (keeps this device's local-only settings)
function localFromCloud(c) {
  c = c || {};
  const newState = {};
  CATEGORIES.forEach(cat => { newState[cat.id] = []; });
  const items = Object.entries(c.items || {})
    .filter(([id, it]) => isPlainObject(it) && typeof it.name === 'string' && it.cat)
    .map(([id, it]) => ({ ...it, id }));
  items.sort((a, b) => (a.pos ?? 0) - (b.pos ?? 0));
  items.forEach(it => {
    const cat = newState[it.cat] ? it.cat : 'pantry';
    const { pos, cat: _c, ...rest } = it;
    newState[cat].push(rest);
  });

  const newRecipes = Object.entries(c.recipes || {})
    .filter(([id, r]) => isPlainObject(r) && typeof r.title === 'string' && Array.isArray(r.ingredients))
    .map(([id, r]) => ({ ...r, id }))
    .sort((a, b) => (a.pos ?? 0) - (b.pos ?? 0))
    .map(({ pos, ...rest }) => rest);

  const cs = isPlainObject(c.settings) ? c.settings : {};
  const newSettings = { ...cs };
  newSettings.staples = Object.keys(cs.staples || {}).filter(k => cs.staples[k]);
  LOCAL_ONLY_SETTINGS.forEach(k => { newSettings[k] = settings[k]; });
  return { state: newState, recipes: newRecipes, settings: newSettings };
}

// Field-level diff: returns [[pathSegments, value]] where value === DELETE means remove.
// Recurses into plain objects up to 3 levels (e.g. items → id → checked).
const DELETE = { __delete__: true };
window.SYNC_DELETE = DELETE;
function diffCloud(base, cur, path = [], depth = 0) {
  const out = [];
  base = base || {};
  const keys = new Set([...Object.keys(base), ...Object.keys(cur || {})]);
  keys.forEach(k => {
    const b = base[k], c = cur ? cur[k] : undefined;
    const p = path.concat(k);
    if (c === undefined) { if (b !== undefined) out.push([p, DELETE]); return; }
    if (depth < 2 && isPlainObject(b) && isPlainObject(c)) { out.push(...diffCloud(b, c, p, depth + 1)); return; }
    if (stableStr(b) !== stableStr(c)) out.push([p, c]);
  });
  return out;
}

// Apply a diff onto a cloud object. A change inside something the other side deleted is dropped.
function applyCloudDiff(obj, diffs) {
  const out = clean(obj || {});
  diffs.forEach(([p, v]) => {
    let t = out;
    for (let i = 0; i < p.length - 1; i++) {
      if (!isPlainObject(t[p[i]])) {
        if (i >= 1) return;          // parent item/recipe was deleted elsewhere — skip
        t[p[i]] = {};
      }
      t = t[p[i]];
    }
    const last = p[p.length - 1];
    if (v === DELETE) delete t[last]; else t[last] = clean(v);
  });
  return out;
}

// Replace local data with data from the cloud, without echoing it back
var pendingRemoteRender = false;
function applyRemoteData(cloudObj) {
  const next = localFromCloud(cloudObj);
  const changed =
    stableStr(next.state) !== stableStr(state) ||
    stableStr(next.recipes) !== stableStr(recipes) ||
    stableStr(next.settings) !== stableStr(settings);
  if (!changed) return false;
  applyingRemote = true;
  try {
    state = next.state; recipes = next.recipes; settings = next.settings;
    saveState(); saveRecipes(); saveSettings();
  } finally { applyingRemote = false; }
  // Don't yank the screen out from under someone who is typing
  const ae = document.activeElement;
  if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA')) {
    pendingRemoteRender = true;
  } else {
    render(); renderRecipes();
  }
  return true;
}
document.addEventListener('focusout', () => {
  if (!pendingRemoteRender) return;
  setTimeout(() => {
    const ae = document.activeElement;
    if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA')) return;
    pendingRemoteRender = false;
    render(); renderRecipes();
  }, 150);
});

function closeSyncSheet() {
  const o = document.getElementById('syncOverlay'), sh = document.getElementById('syncSheet');
  if (o) o.classList.remove('open'); if (sh) sh.classList.remove('open');
}

// Placeholder until sync.js loads (or if it can't, e.g. first launch offline)
function openSyncSheet() {
  showToast(window.FIREBASE_CONFIG ? 'Sync is still loading — try again in a moment' : 'Sync isn’t set up yet');
}

// Startup — recover from IndexedDB if localStorage was cleared, then render
async function startup() {
  await openIDB();

  // Apply dark mode immediately to avoid a flash
  applyTheme();

  // Ask the browser to make storage persistent (never auto-evict our data)
  try {
    if (navigator.storage && navigator.storage.persist) {
      const already = await navigator.storage.persisted();
      if (!already) await navigator.storage.persist();
    }
  } catch(e) {}

  // Recovery: if localStorage is empty but IndexedDB has data, restore it
  try {
    const lsRecipes = localStorage.getItem('groceryRecipes');
    const lsState = localStorage.getItem('groceryList');

    if (!lsRecipes || lsRecipes === '[]') {
      const idbRecipes = await idbGet('groceryRecipes');
      if (idbRecipes) {
        const parsed = JSON.parse(idbRecipes);
        if (Array.isArray(parsed) && parsed.length > 0) {
          recipes = parsed;
          localStorage.setItem('groceryRecipes', idbRecipes);
        }
      }
    }

    if (!lsState) {
      const idbState = await idbGet('groceryList');
      if (idbState) {
        state = JSON.parse(idbState);
        localStorage.setItem('groceryList', idbState);
      }
    }

    if (!localStorage.getItem('grocerySettings')) {
      const idbSettings = await idbGet('grocerySettings');
      if (idbSettings) {
        localStorage.setItem('grocerySettings', idbSettings);
        settings = loadSettings();
        applyTheme();
      }
    }
  } catch(e) {}

  // Ensure current data is mirrored to IndexedDB
  idbSet('groceryRecipes', JSON.stringify(recipes));
  idbSet('groceryList', JSON.stringify(state));
  idbSet('grocerySettings', JSON.stringify(settings));

  migrateRecipes();

  // Display app version
  const versionEl = document.getElementById('appVersion');
  if (versionEl) versionEl.textContent = APP_VERSION;

  // Always rebuild if there are active recipes, to populate usedBy links
  if (recipes.some(r => r.active)) {
    rebuildGroceryList();
  }

  renderRecipes();
  setView(currentView);   // renders the list too
  setupReviewHandlers();
  appReadyResolve();
  handleShareLaunch();
}

startup();

// Register service worker for PWA + handle update notifications
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').then((reg) => {
    // Check for updates periodically
    setInterval(() => reg.update(), 60 * 1000);

    // When a new service worker is waiting, show the update banner
    function notifyUpdate() {
      if (reg.waiting) showUpdateBanner(reg);
    }
    if (reg.waiting) notifyUpdate();
    reg.addEventListener('updatefound', () => {
      const newWorker = reg.installing;
      if (newWorker) {
        newWorker.addEventListener('statechange', () => {
          if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
            showUpdateBanner(reg);
          }
        });
      }
    });
  }).catch(() => {});

  // Reload once the new worker takes control
  let refreshing = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (refreshing) return;
    refreshing = true;
    window.location.reload();
  });
}

function showUpdateBanner(reg) {
  if (document.getElementById('updateBanner')) return;
  const banner = document.createElement('div');
  banner.id = 'updateBanner';
  banner.style.cssText = 'position:fixed;bottom:calc(64px + env(safe-area-inset-bottom));left:0;right:0;z-index:300;background:#2F6F4E;color:#fff;padding:14px 18px;display:flex;align-items:center;justify-content:space-between;box-shadow:0 -2px 16px rgba(0,0,0,0.2);font-family:inherit;';
  banner.innerHTML = '<span style="font-size:14px;font-weight:500;">A new version is available</span>';
  const btn = document.createElement('button');
  btn.textContent = 'Update';
  btn.style.cssText = 'background:#fff;color:#2D6A2E;border:none;border-radius:10px;padding:8px 18px;font-size:14px;font-weight:700;cursor:pointer;font-family:inherit;';
  btn.onclick = () => {
    if (reg.waiting) reg.waiting.postMessage({ type: 'SKIP_WAITING' });
    btn.textContent = 'Updating…';
    btn.disabled = true;
  };
  banner.appendChild(btn);
  document.body.appendChild(banner);
}
