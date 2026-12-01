// sync.js — keeps the grocery list in sync across devices and people using Firebase.
// Loaded as a module after app.js. If firebase-config.js is empty, nothing here runs
// and the app stays local-only, exactly as before.

const FB = 'https://www.gstatic.com/firebasejs/12.0.0';
const cfg = window.FIREBASE_CONFIG;

let auth, db, fa, ff;              // Firebase instances and module namespaces
let user = null;                   // signed-in Firebase user
let hid = null;                    // household id
let dataRef = null;                // households/{hid}/data/main
let base = null;                   // last cloud state we agreed on (for 3-way merges)
let connected = false;             // true once the first snapshot has arrived
let unsubData = null, unsubMembers = null;
let members = [];
let inviteCode = '';
let pushTimer = null;
let status = 'off';
let lastError = '';
let busy = false;
let confirmLeave = false;

// ---------- small helpers ----------
const $ = (id) => document.getElementById(id);
const baseKey = () => `syncBase:${hid}`;
function saveBase() { try { localStorage.setItem(baseKey(), JSON.stringify(base)); } catch (e) {} }
function loadBase() { try { return JSON.parse(localStorage.getItem(baseKey()) || 'null'); } catch (e) { return null; } }
function stripMeta(d) { const { meta, ...rest } = d || {}; return rest; }

function randomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // no 0/O or 1/I
  const a = new Uint32Array(8); crypto.getRandomValues(a);
  return Array.from(a, n => chars[n % chars.length]).join('');
}
function randomId() {
  const a = new Uint8Array(16); crypto.getRandomValues(a);
  return Array.from(a, n => n.toString(16).padStart(2, '0')).join('');
}
const prettyCode = (c) => c ? `${c.slice(0, 4)}-${c.slice(4)}` : '';
const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

function friendlyError(e) {
  const code = (e && e.code) || '';
  if (code === 'auth/unauthorized-domain')
    return `Firebase doesn't recognize this site. In the Firebase console, go to Authentication → Settings → Authorized domains and add ${location.hostname}`;
  if (code === 'permission-denied' || code === 'firestore/permission-denied')
    return 'Firebase refused the request. Check that the Firestore rules from the setup steps were pasted and published.';
  if (code === 'auth/network-request-failed' || code === 'unavailable')
    return 'No connection. Try again when you have signal.';
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return '';
  return (e && e.message) ? e.message : String(e);
}

// ---------- status indicator ----------
function setStatus(s) {
  status = s;
  if (s === 'synced') lastError = '';
  const el = $('syncStatus');
  if (el) {
    const map = {
      off: '', signedOut: '', noHousehold: '',
      connecting: '☁ connecting…', synced: '☁ synced', saving: '☁ saving…',
      offline: '☁ offline', error: '☁ sync error',
    };
    el.textContent = map[s] || '';
    el.className = 'sync-status sync-' + s;
  }
  if ($('syncSheet') && $('syncSheet').classList.contains('open')) renderSheet();
}
window.addEventListener('online', () => { if (connected) setStatus('synced'); });
window.addEventListener('offline', () => { if (hid) setStatus('offline'); });

// ---------- pushing local changes ----------
function schedulePush() {
  if (!connected) return;            // first snapshot will merge anything changed before connecting
  clearTimeout(pushTimer);
  pushTimer = setTimeout(pushNow, 400);
}
function pushNow() {
  pushTimer = null;
  if (!connected || !dataRef) return;
  const local = window.cloudFromLocal();
  const d = window.diffCloud(base, local);
  if (!d.length) return;
  sendDiff(d);
  base = local; saveBase();
}
function sendDiff(d) {
  const { FieldPath, deleteField, serverTimestamp, updateDoc } = ff;
  const args = [];
  d.forEach(([p, v]) => {
    args.push(new FieldPath(...p.map(String)), v === window.SYNC_DELETE ? deleteField() : v);
  });
  args.push(new FieldPath('meta', 'updatedAt'), serverTimestamp(), new FieldPath('meta', 'updatedBy'), user.uid);
  setStatus(navigator.onLine ? 'saving' : 'offline');
  updateDoc(dataRef, ...args).catch(err => {
    console.warn('Sync write failed', err);
    lastError = friendlyError(err);
    setStatus('error');
  });
}
// Don't lose a change made right before the app is closed
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && pushTimer) { clearTimeout(pushTimer); pushNow(); } });

// ---------- listening for changes from other devices ----------
function detach() {
  if (unsubData) unsubData(); if (unsubMembers) unsubMembers();
  unsubData = unsubMembers = null; dataRef = null; connected = false; members = []; inviteCode = '';
  clearTimeout(pushTimer); pushTimer = null;
}

async function attach(householdId) {
  detach();
  hid = householdId;
  try { localStorage.setItem('syncHousehold', hid); } catch (e) {}
  await window.appReady;
  base = loadBase();
  setStatus('connecting');
  const { doc, collection, onSnapshot, getDoc, setDoc, serverTimestamp } = ff;
  dataRef = doc(db, 'households', hid, 'data', 'main');

  unsubData = onSnapshot(dataRef, { includeMetadataChanges: true }, (snap) => {
    if (!snap.exists()) {
      // Shouldn't happen, but recover by seeding the household with this device's data
      if (!snap.metadata.fromCache) {
        const local = window.cloudFromLocal();
        setDoc(dataRef, { ...local, meta: { updatedAt: serverTimestamp(), updatedBy: user.uid } })
          .catch(err => { lastError = friendlyError(err); setStatus('error'); });
        base = local; saveBase(); connected = true;
      }
      return;
    }
    const remote = stripMeta(snap.data());

    // 3-way merge: whatever changed on this device since `base` is re-applied on top of the cloud copy
    const local = window.cloudFromLocal();
    const localChanges = base ? window.diffCloud(base, local) : [];   // no base yet (just joined) → cloud wins
    const merged = localChanges.length ? window.applyCloudDiff(remote, localChanges) : remote;
    window.applyRemoteData(merged);
    base = merged; saveBase();
    connected = true;
    if (localChanges.length) { clearTimeout(pushTimer); pushTimer = null; sendDiff(localChanges); }

    // Tidy up any half-items left behind when someone edited an item another person deleted
    if (!snap.metadata.hasPendingWrites && !snap.metadata.fromCache) {
      const junk = [];
      Object.entries(remote.items || {}).forEach(([id, it]) => { if (!it || typeof it.name !== 'string' || !it.cat) junk.push([['items', id], window.SYNC_DELETE]); });
      Object.entries(remote.recipes || {}).forEach(([id, r]) => { if (!r || typeof r.title !== 'string' || !Array.isArray(r.ingredients)) junk.push([['recipes', id], window.SYNC_DELETE]); });
      if (junk.length) sendDiff(junk);
    }

    if (snap.metadata.hasPendingWrites) setStatus(navigator.onLine ? 'saving' : 'offline');
    else if (snap.metadata.fromCache && !navigator.onLine) setStatus('offline');
    else setStatus('synced');
  }, (err) => {
    console.warn('Sync listen failed', err);
    lastError = friendlyError(err);
    setStatus('error');
  });

  unsubMembers = onSnapshot(collection(db, 'households', hid, 'members'), (qs) => {
    members = qs.docs.map(d => ({ uid: d.id, ...d.data() }));
    if ($('syncSheet').classList.contains('open')) renderSheet();
  }, () => {});

  getDoc(doc(db, 'households', hid)).then(s => {
    inviteCode = s.exists() ? (s.data().inviteCode || '') : '';
    if ($('syncSheet').classList.contains('open')) renderSheet();
  }).catch(() => {});
}

// ---------- account actions ----------
async function signIn() {
  const { GoogleAuthProvider, signInWithPopup, signInWithRedirect } = fa;
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  lastError = '';
  try {
    await signInWithPopup(auth, provider);
  } catch (e) {
    if (['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment'].includes(e.code)) {
      try { await signInWithRedirect(auth, provider); } catch (e2) { lastError = friendlyError(e2); }
    } else {
      lastError = friendlyError(e);
    }
    renderSheet();
  }
}

async function doSignOut() {
  detach(); hid = null;
  try { localStorage.removeItem('syncHousehold'); } catch (e) {}
  await fa.signOut(auth);
}

async function createHousehold() {
  if (busy) return; busy = true; lastError = ''; renderSheet();
  const { doc, writeBatch, serverTimestamp } = ff;
  await window.appReady;
  const newHid = randomId();
  const local = window.cloudFromLocal();
  for (let attempt = 0; attempt < 3; attempt++) {
    const code = randomCode();
    const batch = writeBatch(db);
    batch.set(doc(db, 'households', newHid), { owner: user.uid, inviteCode: code, createdAt: serverTimestamp() });
    batch.set(doc(db, 'households', newHid, 'members', user.uid), { name: user.displayName || '', email: user.email || '', joinedAt: serverTimestamp() });
    batch.set(doc(db, 'invites', code), { householdId: newHid, createdBy: user.uid });
    batch.set(doc(db, 'households', newHid, 'data', 'main'), { ...local, meta: { updatedAt: serverTimestamp(), updatedBy: user.uid } });
    batch.set(doc(db, 'users', user.uid), { householdId: newHid });
    try {
      await batch.commit();
      hid = newHid; base = local; saveBase();
      busy = false;
      await attach(newHid);
      inviteCode = code;
      renderSheet();
      window.showToast && window.showToast('Household created — your list is now synced');
      return;
    } catch (e) {
      if (attempt === 2 || e.code !== 'permission-denied') { lastError = friendlyError(e); break; }
      // permission-denied on create usually means the invite code already exists — try another
    }
  }
  busy = false; renderSheet();
}

async function joinHousehold(raw) {
  const code = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (code.length !== 8) { lastError = 'Invite codes are 8 characters, like ABCD-2345.'; renderSheet(); return; }
  if (busy) return; busy = true; lastError = ''; renderSheet();
  const { doc, getDoc, writeBatch, serverTimestamp } = ff;
  try {
    const inv = await getDoc(doc(db, 'invites', code));
    if (!inv.exists()) throw { message: 'That invite code wasn’t found. Check it and try again.' };
    const targetHid = inv.data().householdId;
    const batch = writeBatch(db);
    batch.set(doc(db, 'households', targetHid, 'members', user.uid), { name: user.displayName || '', email: user.email || '', joinedAt: serverTimestamp(), code });
    batch.set(doc(db, 'users', user.uid), { householdId: targetHid });
    await batch.commit();
    hid = targetHid;
    try { localStorage.removeItem(`syncBase:${targetHid}`); } catch (e) {}   // household's list replaces this device's
    busy = false;
    await attach(targetHid);
    renderSheet();
    window.showToast && window.showToast('Joined — loading the household list');
  } catch (e) {
    busy = false; lastError = friendlyError(e); renderSheet();
  }
}

async function leaveHousehold() {
  if (!confirmLeave) { confirmLeave = true; renderSheet(); return; }
  confirmLeave = false;
  const { doc, deleteDoc, setDoc } = ff;
  const oldHid = hid;
  detach(); hid = null;
  try { localStorage.removeItem('syncHousehold'); } catch (e) {}
  try {
    await deleteDoc(doc(db, 'households', oldHid, 'members', user.uid));
    await setDoc(doc(db, 'users', user.uid), { householdId: null });
  } catch (e) { lastError = friendlyError(e); }
  setStatus('noHousehold'); renderSheet();
}

// ---------- the Sync sheet ----------
function openSheet() {
  if (typeof window.toggleSettings === 'function' && $('settingsMenu').classList.contains('open')) window.toggleSettings();
  confirmLeave = false;
  renderSheet();
  $('syncOverlay').classList.add('open');
  $('syncSheet').classList.add('open');
}
function closeSheet() {
  $('syncOverlay').classList.remove('open');
  $('syncSheet').classList.remove('open');
}

function renderSheet() {
  const body = $('syncBody');
  if (!body) return;
  const err = lastError ? `<p class="sync-error">${escapeHtml(lastError)}</p>` : '';
  let html = '';

  if (!user) {
    html = `
      <p class="sync-text">Sign in to keep this list in sync across your phone, your PC, and anyone in your household.</p>
      ${err}
      <button class="sync-btn primary" id="syncSignIn">Sign in with Google</button>`;
  } else if (!hid) {
    html = `
      <p class="sync-text">Signed in as <b>${escapeHtml(user.email)}</b>.</p>
      <div class="sheet-label">Start a household</div>
      <p class="sync-sub">Uploads this device's list, recipes, and settings. Use this on the device that has your list.</p>
      <button class="sync-btn primary" id="syncCreate" ${busy ? 'disabled' : ''}>${busy ? 'Working…' : 'Start a household'}</button>
      <div class="sheet-label">Or join one</div>
      <p class="sync-sub">Enter the invite code from a device that's already set up. This device's list will be replaced by the household's.</p>
      <div class="sync-row">
        <input class="sheet-input" id="syncCode" placeholder="ABCD-2345" autocapitalize="characters" autocomplete="off" maxlength="9">
        <button class="sync-btn" id="syncJoin" ${busy ? 'disabled' : ''}>Join</button>
      </div>
      ${err}
      <button class="sync-link" id="syncSignOut">Sign out</button>`;
  } else {
    const stMap = { synced: 'Synced', saving: 'Saving…', offline: 'Offline — changes will sync when you reconnect', connecting: 'Connecting…', error: 'Sync error' };
    html = `
      <p class="sync-text">Status: <b>${stMap[status] || status}</b></p>
      ${err}
      <div class="sheet-label">Invite code</div>
      <p class="sync-sub">To add a device or a person: open the app there, sign in, choose "Or join one", and enter this code.</p>
      <div class="sync-row">
        <div class="sync-code">${escapeHtml(prettyCode(inviteCode)) || '…'}</div>
        <button class="sync-btn" id="syncCopy">Copy</button>
      </div>
      <div class="sheet-label">Members</div>
      <ul class="sync-members">${members.map(m => `<li>${escapeHtml(m.name || m.email)}${m.uid === user.uid ? ' <span class="sync-you">(you)</span>' : ''}<span class="sync-email">${escapeHtml(m.name ? m.email : '')}</span></li>`).join('') || '<li>…</li>'}</ul>
      <p class="sync-sub">Signed in as ${escapeHtml(user.email)}. Dark mode and "move checked to In Cart" stay per-device.</p>
      <div class="sync-row">
        <button class="sync-btn" id="syncSignOut">Sign out</button>
        <button class="sync-btn danger" id="syncLeave">${confirmLeave ? 'Tap again to leave' : 'Leave household'}</button>
      </div>`;
  }
  body.innerHTML = html;

  const on = (id, fn) => { const el = $(id); if (el) el.onclick = fn; };
  on('syncSignIn', signIn);
  on('syncCreate', createHousehold);
  on('syncJoin', () => joinHousehold($('syncCode').value));
  on('syncSignOut', doSignOut);
  on('syncLeave', leaveHousehold);
  on('syncCopy', async () => {
    try { await navigator.clipboard.writeText(prettyCode(inviteCode)); window.showToast && window.showToast('Invite code copied'); }
    catch (e) { window.showToast && window.showToast(prettyCode(inviteCode)); }
  });
  const codeInput = $('syncCode');
  if (codeInput) codeInput.addEventListener('keydown', e => { if (e.key === 'Enter') joinHousehold(codeInput.value); });
}

// ---------- startup ----------
async function start() {
  if (!cfg || !cfg.apiKey) {
    window.openSyncSheet = () => window.showToast && window.showToast('Sync isn’t set up yet — see firebase-config.js');
    return;
  }
  window.openSyncSheet = openSheet;
  window.closeSyncSheet = closeSheet;
  window.cloudSync = { schedulePush };

  let appMod;
  try {
    [appMod, fa, ff] = await Promise.all([
      import(`${FB}/firebase-app.js`),
      import(`${FB}/firebase-auth.js`),
      import(`${FB}/firebase-firestore.js`),
    ]);
  } catch (e) {
    // Offline on first launch (SDK not cached yet) — the app still works locally
    lastError = 'Couldn’t load sync. Check your connection and reopen the app.';
    setStatus('error');
    return;
  }

  const app = appMod.initializeApp(cfg);
  auth = fa.getAuth(app);
  try {
    db = ff.initializeFirestore(app, { localCache: ff.persistentLocalCache({ tabManager: ff.persistentMultipleTabManager() }) });
  } catch (e) {
    db = ff.getFirestore(app);
  }
  fa.getRedirectResult(auth).catch(e => { lastError = friendlyError(e); });

  fa.onAuthStateChanged(auth, async (u) => {
    user = u;
    detach();
    if (!u) { hid = null; setStatus('signedOut'); renderSheet(); return; }
    let householdId = null;
    try {
      const snap = await ff.getDoc(ff.doc(db, 'users', u.uid));
      householdId = snap.exists() ? snap.data().householdId : null;
    } catch (e) {
      householdId = localStorage.getItem('syncHousehold');   // offline — use the last known household
    }
    if (householdId) await attach(householdId);
    else { hid = null; setStatus('noHousehold'); }
    renderSheet();
  });
}

start();
