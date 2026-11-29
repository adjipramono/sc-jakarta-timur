/* ================= CONFIG =================
 * Paste your OAuth Client ID here (Google Cloud → APIs & Services → Credentials).
 * It is public by design; it only works on the website addresses you allow there. */
const CLIENT_ID = '72170103490-9u4j58d7er0rluoaimmank28706uera0.apps.googleusercontent.com';
const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';

const T = { tx: 'Transaction', svc: 'Service', cust: 'Customer', veh: 'Customer Vehicle',
            vtype: 'Vehicle Type', mtype: 'Machine Type', mech: 'Mechanic', stype: 'Service Type' };
const FMT = {
  date: { type: 'DATE', pattern: 'dd/mm/yyyy' },
  rp: { type: 'CURRENCY', pattern: '"Rp"#,##0' },
  pct: { type: 'PERCENT', pattern: '0%' },
};

/* ================= state ================= */
let D = null, DB = null, SHEET_IDS = {}, lines = [], mode = 'new', editing = null, leaving = false;
let token = null, tokenExp = 0, tokenClient = null, afterAuth = null;
/* the Google sign-in is kept for this browser tab, so moving between pages doesn't ask again */
try { const s = JSON.parse(sessionStorage.getItem('sj_token') || 'null'); if (s && s.exp > Date.now()) { token = s.token; tokenExp = s.exp; } } catch (e) {}
let SID = localStorage.getItem('sj_sheet_id') || '';

const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;' }[c]));
const rp = n => 'Rp' + Math.round(Number(n) || 0).toLocaleString('id-ID');
const idFrom = (s, re) => { const m = String(s || '').match(re); return m ? Number(m[1]) : null; };
const today = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const fmtDate = s => { const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[3]}/${m[2]}/${m[1]}` : esc(s); };
const num = x => typeof x === 'number' ? x : (Number(String(x || '').replace(/[^\d.-]/g, '')) || 0);
const same = (a, b) => String(a) === String(b);
/* text typed by the admin is stored as plain text (leading ' stops it being read as a formula or number) */
const txt = v => "'" + String(v == null ? '' : v);
const serialToISO = n => typeof n === 'number' ? new Date(Math.round((n - 25569) * 86400000)).toISOString().slice(0, 10) : String(n || '');
const isoToSerial = s => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d) / 86400000 + 25569; };
const letter = n => { let s = ''; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };
const q = name => `'${name.replace(/'/g, "''")}'`;

/* ================= auth ================= */
function initAuth() {
  if (!window.google || !google.accounts) return setTimeout(initAuth, 200);
  tokenClient = google.accounts.oauth2.initTokenClient({
    client_id: CLIENT_ID, scope: SCOPE,
    callback: r => {
      if (r.error) return toast('Sign-in failed: ' + r.error, true);
      token = r.access_token; tokenExp = Date.now() + (Number(r.expires_in) - 60) * 1000;
      try { sessionStorage.setItem('sj_token', JSON.stringify({ token, exp: tokenExp })); } catch (e) {}
      if ($('authBar')) $('authBar').classList.add('hide');
      const f = afterAuth; afterAuth = null; if (f) f();
    },
  });
}
function signIn(then) {
  if (CLIENT_ID.startsWith('PASTE_')) return toast('Set CLIENT_ID in index.html first (see setup guide).', true);
  if (!tokenClient) return toast('Google sign-in is still loading, try again in a second.', true);
  afterAuth = then || null;
  tokenClient.requestAccessToken({ prompt: token ? '' : 'select_account' });
}
function signOut() {
  if (token && window.google && google.accounts) google.accounts.oauth2.revoke(token, () => {});
  token = null; tokenExp = 0; D = null;
  ['sj_token', 'sj_title', 'sj_ids', 'sj_ref', 'sj_draft_new'].forEach(k => sessionStorage.removeItem(k));
  busy(true, 'Signing out…');
  location.href = 'index.html';
}
function needAuth() {
  if ($('authBar')) $('authBar').classList.remove('hide');
  const e = new Error('Your sign-in expired. Tap "Sign in again", then repeat the action.'); e.auth = true; throw e;
}

/* ================= Sheets API ================= */
async function api(path, body, method) {
  if (!token || Date.now() > tokenExp) needAuth();
  const r = await fetch('https://sheets.googleapis.com/v4/spreadsheets/' + encodeURIComponent(SID) + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 401) { token = null; needAuth(); }
  if (!r.ok) {
    const e = await r.json().catch(() => ({}));
    const m = (e.error && e.error.message) || r.statusText;
    if (r.status === 403) throw new Error('This Google account has no edit access to the sheet. Ask the owner to share it with you.');
    if (r.status === 404) throw new Error('Sheet not found. Check the link.');
    throw new Error(m);
  }
  return r.json();
}
/* read whole tabs into {headers, rows, raw, free(n)} */
async function fetchRaw(names) {
  const qs = names.map(n => 'ranges=' + encodeURIComponent(q(n))).join('&');
  const r = await api(`/values:batchGet?${qs}&valueRenderOption=UNFORMATTED_VALUE&dateTimeRenderOption=SERIAL_NUMBER`);
  const out = {};
  names.forEach((n, i) => out[n] = r.valueRanges[i].values || [[]]);
  return out;
}
async function readTabs(names) { return buildTabs(await fetchRaw(names)); }
function buildTabs(rawByName) {
  const out = {};
  Object.keys(rawByName).forEach(n => {
    const raw = rawByName[n];
    const headers = (raw[0] || []).map(h => String(h).trim());
    const rows = raw.slice(1).map((row, k) => {
      const o = { _row: k + 2 };
      headers.forEach((h, j) => { o[h] = row[j] === undefined ? '' : row[j]; });
      return o;
    }).filter(o => o.ID !== '' && o.ID !== null);
    const isEmpty = k => !raw[k] || raw[k][0] === '' || raw[k][0] === undefined || raw[k][0] === null;
    out[n] = {
      name: n, headers, rows,
      /* next n empty rows (by column A), below the header */
      free(count) {
        const res = []; let k = 1; this._used = this._used || new Set();
        while (res.length < count) { if (isEmpty(k) && !this._used.has(k + 1)) { res.push(k + 1); this._used.add(k + 1); } k++; }
        return res;
      },
      col(h) { const i = headers.indexOf(h); if (i < 0) throw new Error(`Column "${h}" not found in tab ${n}`); return i; },
      L(h) { return letter(this.col(h) + 1); },
      nextId() { this._next = Math.max(this._next || 0, rows.reduce((m, x) => Math.max(m, Number(x.ID) || 0), 0)) + 1; return this._next; },
    };
  });
  return out;
}
async function loadSheetIds(force) {
  try {
    const c = JSON.parse(sessionStorage.getItem('sj_ids') || 'null');
    if (!force && c && c.sid === SID) { SHEET_IDS = c.ids; return c.title; }
  } catch (e) {}
  const r = await api('?fields=properties.title,sheets.properties(sheetId,title)');
  SHEET_IDS = {}; r.sheets.forEach(s => SHEET_IDS[s.properties.title] = s.properties.sheetId);
  const missing = Object.values(T).filter(n => !(n in SHEET_IDS));
  if (missing.length) throw new Error('This sheet is missing tabs: ' + missing.join(', '));
  try { sessionStorage.setItem('sj_ids', JSON.stringify({ sid: SID, ids: SHEET_IDS, title: r.properties.title })); } catch (e) {}
  return r.properties.title;
}
/* one row write; keys not in obj are left untouched (null = skip) */
function rowWrite(tab, row, obj) {
  const vals = tab.headers.map(h => (h in obj ? obj[h] : null));
  return { range: `${q(tab.name)}!A${row}:${letter(tab.headers.length)}${row}`, values: [vals] };
}
function fmtReq(tab, row, header, numberFormat) {
  const c = tab.col(header);
  return { repeatCell: {
    range: { sheetId: SHEET_IDS[tab.name], startRowIndex: row - 1, endRowIndex: row, startColumnIndex: c, endColumnIndex: c + 1 },
    cell: { userEnteredFormat: { numberFormat } }, fields: 'userEnteredFormat.numberFormat' } };
}
function lookupF(keyCell, tab, retHeader) {
  const id = tab.L('ID'), ret = tab.L(retHeader);
  return `=IFERROR(INDEX(${q(tab.name)}!${ret}:${ret}, MATCH(${keyCell}, ${q(tab.name)}!${id}:${id}, 0)), "")`;
}

/* ================= data (port of Code.gs) ================= */
/* transactions, services, customers and vehicles are read fresh on every page;
 * lookup tabs (types, mechanics, service list) are cached for 10 minutes in this tab */
const LIVE_TABS = [T.tx, T.svc, T.cust, T.veh], REF_TABS = [T.vtype, T.mtype, T.mech, T.stype];
async function getInitData(force) {
  let ref = null;
  if (!force) try { const c = JSON.parse(sessionStorage.getItem('sj_ref') || 'null'); if (c && c.sid === SID && Date.now() - c.at < 10 * 60e3) ref = c.raw; } catch (e) {}
  const live = LIVE_TABS.concat('Settings' in SHEET_IDS ? ['Settings'] : []);
  const raw = await fetchRaw(ref ? live : live.concat(REF_TABS));
  if (!ref) {
    ref = {}; REF_TABS.forEach(n => ref[n] = raw[n]);
    try { sessionStorage.setItem('sj_ref', JSON.stringify({ sid: SID, at: Date.now(), raw: ref })); } catch (e) {}
  }
  DB = buildTabs(Object.assign(raw, ref));
  const settings = readSettings(raw['Settings']);
  const customers = DB[T.cust].rows.map(c => ({ id: c.ID, name: String(c.Name), phone: String(c.Phone) }));
  const vehicles = DB[T.veh].rows.map(v => ({ id: v.ID, customerId: v['Customer ID'], plate: String(v['License Plate']),
    type: String(v['Vehicle Name']), machine: String(v['Machine Name']), color: String(v['Vehicle Color']),
    typeId: v['Vehicle Type ID'], machineId: v['Machine Type ID'] }));
  const services = DB[T.svc].rows;
  const open = DB[T.tx].rows.filter(t => !['Completed', 'Void'].includes(String(t.Status))).map(t => {
    const v = vehicles.find(x => same(x.id, t['Customer Vehicle ID'])) || {};
    const c = customers.find(x => same(x.id, v.customerId)) || {};
    const svc = services.filter(s => same(s['Transaction ID'], t.ID));
    return { id: t.ID, date: serialToISO(t['Transaction Date']), status: String(t.Status || 'Open'), plate: v.plate || '',
      vehicle: v.type || '', customer: c.name || '', count: svc.length, total: svc.reduce((a, s) => a + lineAfter(s), 0) };
  }).sort((a, b) => Number(b.id) - Number(a.id));
  const allMechanics = DB[T.mech].rows.map(m => ({ id: m.ID, name: String(m.Name), active: String(m.Status) === 'Active' }));
  const allServiceTypes = DB[T.stype].rows.map(s => ({ id: s.ID, item: String(s.Item), price: num(s['Selling Price']), active: String(s.Status) === 'Active' }));
  return {
    customers, vehicles, open, allMechanics, allServiceTypes, settings,
    vehicleTypes: DB[T.vtype].rows.map(r => ({ id: r.ID, name: String(r.Name) })),
    machineTypes: DB[T.mtype].rows.map(r => ({ id: r.ID, name: String(r.Name) })),
    mechanics: allMechanics.filter(m => m.active),
    serviceTypes: allServiceTypes.filter(s => s.active),
  };
}

/* fresh read of one transaction and its service lines */
async function getTransaction(id) {
  const d = await readTabs([T.tx, T.svc]);
  const t = d[T.tx].rows.find(x => same(x.ID, id));
  if (!t) throw new Error('Transaction #' + id + ' not found');
  const services = d[T.svc].rows.filter(s => same(s['Transaction ID'], id)).map(s => {
    const st = D.allServiceTypes.find(x => same(x.id, s['Service Type ID'])) || {};
    const m = D.allMechanics.find(x => same(x.id, s['Mechanic ID'])) || {};
    return { serviceId: s.ID, typeId: s['Service Type ID'], item: st.item || '(unknown item)',
      mechanicId: s['Mechanic ID'], mechanic: m.name || '', price: num(s.Price), disc: Math.round(lineDisc(s) * 10000) / 100 };
  });
  const ds = toSerial(t['Transaction Date']);
  const st = String(t.Status);
  return { id: t.ID, date: ds == null ? '' : sISO(ds), status: st === 'Completed' || st === 'Void' ? st : 'Open',
    vehicleId: t['Customer Vehicle ID'], services };
}

/* per-line discount: stored as a fraction (0.1 = 10%) in Service[Discount] */
const lineDisc = s => { let d = num(s.Discount); if (d > 1) d /= 100; return Math.min(1, Math.max(0, d)); };
const lineAfter = s => num(s.Price) * (1 - lineDisc(s));
const cellW = (tab, row, h, v) => ({ range: `${q(tab.name)}!${tab.L(h)}${row}`, values: [[v]] });

function serviceWrites(svcTab, txId, list, writes, fmts) {
  if (!list.length) return;
  const rows = svcTab.free(list.length);
  let id = svcTab.nextId();
  list.forEach((s, i) => {
    const r = rows[i];
    writes.push(rowWrite(svcTab, r, { 'ID': id++, 'Transaction ID': Number(txId), 'Service Type ID': Number(s.serviceTypeId),
      'Mechanic ID': Number(s.mechanicId), 'Price': Number(s.price) || 0, 'Discount': Number(s.discount) || 0,
      'Price After Discount': afterF(svcTab, r) }));
    fmts.push(fmtReq(svcTab, r, 'Price', FMT.rp), fmtReq(svcTab, r, 'Discount', FMT.pct), fmtReq(svcTab, r, 'Price After Discount', FMT.rp));
  });
  svcTab._next = id - 1;
}
const afterF = (svc, r) => `=${svc.L('Price')}${r}*(1-${svc.L('Discount')}${r})`;
/* Transaction totals are formulas over its service lines */
function txTotalsWrites(tx, svc, r, writes, fmts) {
  const sT = svc.L('Transaction ID'), sP = svc.L('Price'), sA = svc.L('Price After Discount'), id = tx.L('ID') + r;
  writes.push(cellW(tx, r, 'Original Price', `=SUMIF(${q(T.svc)}!${sT}:${sT}, ${id}, ${q(T.svc)}!${sP}:${sP})`),
    cellW(tx, r, 'Price After Discount', `=SUMIF(${q(T.svc)}!${sT}:${sT}, ${id}, ${q(T.svc)}!${sA}:${sA})`),
    cellW(tx, r, 'Discount', `=${tx.L('Original Price')}${r}-${tx.L('Price After Discount')}${r}`));
  ['Original Price', 'Discount', 'Price After Discount'].forEach(h => fmts.push(fmtReq(tx, r, h, FMT.rp)));
}
function needDiscountCols(svc) {
  ['Discount', 'Price After Discount'].forEach(h => { if (!svc.headers.includes(h)) throw new Error(`The Service tab needs a "${h}" column.`); });
}
function newCustomerWrites(cust, info, writes, fmts) {
  const id = cust.nextId(), r = cust.free(1)[0];
  writes.push(rowWrite(cust, r, { 'ID': id, 'Name': txt(info.name), 'Phone': txt(info.phone), 'Created Date': isoToSerial(today()) }));
  fmts.push(fmtReq(cust, r, 'Created Date', FMT.date));
  return id;
}
function newVehicleWrites(veh, cust, tx, custId, nv, writes, fmts) {
  const vehId = veh.nextId(), r = veh.free(1)[0];
  const vC = veh.L('Customer ID'), vT = veh.L('Vehicle Type ID'), vM = veh.L('Machine Type ID'), vId = veh.L('ID');
  const tD = tx.L('Transaction Date'), tV = tx.L('Customer Vehicle ID'), tS = tx.L('Status');
  writes.push(rowWrite(veh, r, {
    'ID': vehId, 'Customer ID': Number(custId),
    'Customer Name': lookupF(vC + r, cust, 'Name'), 'Customer Phone': lookupF(vC + r, cust, 'Phone'),
    'License Plate': txt(nv.plate.toUpperCase()),
    'Vehicle Type ID': Number(nv.vehicleTypeId), 'Vehicle Name': lookupF(vT + r, DB[T.vtype], 'Name'),
    'Machine Type ID': Number(nv.machineTypeId), 'Machine Name': lookupF(vM + r, DB[T.mtype], 'Name'),
    'Vehicle Color': txt(nv.color),
    ...(nv.wa ? { 'WA Opt-in': nv.wa } : {}),
    'Last Service Date': `=LET(d, MAXIFS(${q(T.tx)}!${tD}:${tD}, ${q(T.tx)}!${tV}:${tV}, ${vId}${r}, ${q(T.tx)}!${tS}:${tS}, "Completed"), IF(d=0, "", d))`,
  }));
  fmts.push(fmtReq(veh, r, 'Last Service Date', FMT.date));
  return vehId;
}

async function saveTransaction(p) {
  const d = await readTabs([T.cust, T.veh, T.tx, T.svc]);   // fresh read right before writing
  const cust = d[T.cust], veh = d[T.veh], tx = d[T.tx], svc = d[T.svc];
  const writes = [], fmts = [];
  const custId = p.customerId || newCustomerWrites(cust, p.newCustomer, writes, fmts);
  const vehId = p.vehicleId || newVehicleWrites(veh, cust, tx, custId, p.newVehicle, writes, fmts);
  needDiscountCols(svc);
  const txId = tx.nextId(), r = tx.free(1)[0];
  writes.push(rowWrite(tx, r, { 'ID': txId, 'Transaction Date': isoToSerial(p.date), 'Status': p.status, 'Customer Vehicle ID': Number(vehId) }));
  fmts.push(fmtReq(tx, r, 'Transaction Date', FMT.date));
  txTotalsWrites(tx, svc, r, writes, fmts);
  serviceWrites(svc, txId, p.services, writes, fmts);

  await api('/values:batchUpdate', { valueInputOption: 'USER_ENTERED', data: writes });
  await api(':batchUpdate', { requests: fmts });
  await checkDuplicates(txId);
  return txId;
}

/* save every field of an existing transaction; only cells that changed on service lines are rewritten */
async function updateTransaction(id, p) {
  const d = await readTabs([T.cust, T.veh, T.tx, T.svc]);
  const cust = d[T.cust], veh = d[T.veh], tx = d[T.tx], svc = d[T.svc];
  const t = tx.rows.find(x => same(x.ID, id));
  if (!t) throw new Error('Transaction #' + id + ' not found');
  needDiscountCols(svc);
  const writes = [], reqs = [];

  let custId = p.customerId;
  if (!custId) custId = newCustomerWrites(cust, p.newCustomer, writes, reqs);
  else if (p.custEdit) {
    const c = cust.rows.find(x => same(x.ID, custId));
    if (!c) throw new Error('Customer #' + custId + ' not found in the sheet');
    writes.push(cellW(cust, c._row, 'Name', txt(p.custEdit.name)), cellW(cust, c._row, 'Phone', txt(p.custEdit.phone)));
  }
  let vehId = p.vehicleId;
  if (!vehId) vehId = newVehicleWrites(veh, cust, tx, custId, p.newVehicle, writes, reqs);
  else if (p.vehEdit) {
    const v = veh.rows.find(x => same(x.ID, vehId));
    if (!v) throw new Error('Vehicle #' + vehId + ' not found in the sheet');
    writes.push(cellW(veh, v._row, 'License Plate', txt(p.vehEdit.plate.toUpperCase())),
      cellW(veh, v._row, 'Vehicle Type ID', Number(p.vehEdit.vehicleTypeId)),
      cellW(veh, v._row, 'Machine Type ID', Number(p.vehEdit.machineTypeId)),
      cellW(veh, v._row, 'Vehicle Color', txt(p.vehEdit.color)));
  }
  writes.push(cellW(tx, t._row, 'Transaction Date', isoToSerial(p.date)),
    cellW(tx, t._row, 'Status', p.status), cellW(tx, t._row, 'Customer Vehicle ID', Number(vehId)));
  reqs.push(fmtReq(tx, t._row, 'Transaction Date', FMT.date));
  txTotalsWrites(tx, svc, t._row, writes, reqs);

  const current = svc.rows.filter(s => same(s['Transaction ID'], id)), adds = [];
  p.services.forEach(l => {
    const row = l.serviceId && current.find(s => same(s.ID, l.serviceId));
    if (!row) return adds.push(l);
    if (!same(row['Service Type ID'], l.serviceTypeId)) writes.push(cellW(svc, row._row, 'Service Type ID', Number(l.serviceTypeId)));
    if (!same(row['Mechanic ID'], l.mechanicId)) writes.push(cellW(svc, row._row, 'Mechanic ID', Number(l.mechanicId)));
    if (num(row.Price) !== Number(l.price)) writes.push(cellW(svc, row._row, 'Price', Number(l.price) || 0));
    if (Math.abs(lineDisc(row) - Number(l.discount)) > 1e-9) {
      writes.push(cellW(svc, row._row, 'Discount', Number(l.discount) || 0));
      reqs.push(fmtReq(svc, row._row, 'Discount', FMT.pct));
    }
    if (typeof row['Price After Discount'] !== 'number' || !row['Price After Discount'] && num(row.Price)) {
      writes.push(cellW(svc, row._row, 'Price After Discount', afterF(svc, row._row)));
      reqs.push(fmtReq(svc, row._row, 'Price After Discount', FMT.rp));
    }
  });
  const toDelete = current.filter(s => !p.services.some(l => same(l.serviceId, s.ID)));
  serviceWrites(svc, id, adds, writes, reqs);
  await api('/values:batchUpdate', { valueInputOption: 'USER_ENTERED', data: writes });

  // formats first, then delete removed service rows bottom-up so row numbers stay valid
  toDelete.sort((a, b) => b._row - a._row).forEach(s => reqs.push({ deleteDimension: {
    range: { sheetId: SHEET_IDS[T.svc], dimension: 'ROWS', startIndex: s._row - 1, endIndex: s._row } } }));
  if (reqs.length) await api(':batchUpdate', { requests: reqs });
  return true;
}

/* no server lock: if two admins saved in the same second, warn instead of silently mixing data */
async function checkDuplicates(txId) {
  const d = await readTabs([T.tx]);
  if (d[T.tx].rows.filter(x => same(x.ID, txId)).length > 1)
    toast('Warning: another admin saved at the same moment and transaction #' + txId + ' now appears twice. Please fix the ID in the sheet.', true);
}

/* ================= setup screen ================= */
function parseSheetId(s) {
  const m = String(s || '').match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
  return m ? m[1] : (/^[a-zA-Z0-9_-]{25,}$/.test(String(s).trim()) ? String(s).trim() : '');
}
function bootIndex() {
  $('sheetUrl').value = SID ? `https://docs.google.com/spreadsheets/d/${SID}/edit` : '';
  if (SID && token && Date.now() < tokenExp) return goNext();
  busy(false);
}
function connect() {
  const id = parseSheetId($('sheetUrl').value);
  if (!id) return toast('Paste the full Google Sheet link.', true);
  if (id !== SID) ['sj_ids', 'sj_ref', 'sj_draft_new'].forEach(k => sessionStorage.removeItem(k));
  SID = id; localStorage.setItem('sj_sheet_id', SID);
  signIn(async () => {
    busy(true, 'Checking the sheet…');
    try { await loadSheetIds(true); goNext(); }
    catch (e) { busy(false); if (!e.auth) toast(e.message, true); }
  });
}
/* after sign-in, go back to the page that asked for it (only our own pages are allowed) */
function goNext() {
  const n = new URLSearchParams(location.search).get('next') || '';
  const ok = /^(dashboard|new|open|transactions|edit|customers|customer|invoice|settings)\.html(\?[\w=&%.-]*)?$/.test(n);
  busy(true, 'Loading…');
  location.replace(ok ? n : 'dashboard.html');
}

/* ================= UI ================= */
function segValue(id) { const b = $(id).querySelector('button.on'); return b ? b.dataset.v : 'Open'; }
function segSet(id, v) { $(id).querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === v)); }

function toast(t, err, link) {
  const m = $('msg'); m.textContent = t; m.classList.toggle('err', !!err); m.classList.remove('hide');
  if (link) { const a = document.createElement('a'); a.href = link.href; a.textContent = link.label; a.className = 'toastlink'; m.append(' ', a); }
  clearTimeout(toast.t); toast.t = setTimeout(() => m.classList.add('hide'), link ? 9000 : err ? 6000 : 3500);
}
async function call(fn, ...args) {
  try { return await fn(...args); }
  catch (e) { toast(e.message || String(e), true); throw e; }
}

async function load(force) {
  D = await call(getInitData, force);
  if ($('custList')) {
    $('custList').innerHTML = D.customers.map(c => `<option value="${esc(c.name)} · ${esc(c.phone)} #${c.id}">`).join('');
    $('svcList').innerHTML = D.serviceTypes.map(s => `<option value="#${s.id} ${esc(s.item)} · ${rp(s.price)}">`).join('');
    const vt = $('vType').value, mt = $('mType').value;
    $('vType').innerHTML = '<option value="">Choose…</option>' + D.vehicleTypes.map(v => `<option value="${v.id}">${esc(v.name)}</option>`).join('');
    $('mType').innerHTML = '<option value="">Choose…</option>' + D.machineTypes.map(v => `<option value="${v.id}">${esc(v.name)}</option>`).join('');
    $('vType').value = vt; $('mType').value = mt;
    mechOptions();
  }
  if ($('openCount')) {
    $('openCount').textContent = D.open.length;
    $('openCount').classList.toggle('hide', !D.open.length);
  }
  if (mode === 'open') renderOpen();
  if (mode === 'dash') renderDash();
  if (mode === 'list') renderList();
  if (mode === 'customers') renderCustomers();
}

/* ---------- loading overlay + leaving pages ---------- */
function busy(on, text) {
  const o = $('overlay'); if (!o) return;
  if (text) $('overlayText').textContent = text;
  o.classList.toggle('show', !!on);
}
function flash(msg) { try { sessionStorage.setItem('sj_flash', msg); } catch (e) {} }
/* the edit page warns before unsaved changes are thrown away */
function canLeave() {
  if (mode === 'customer') return !CV || CV.saved || leaving || !custDirty() || confirm('Discard your changes to this customer?');
  if (mode === 'settings') return !SETV || SETV.saved || leaving || !settingsDirty() || confirm('Discard your changes to the settings?');
  if (mode !== 'edit' || !editing || editing.saved || leaving || !isDirty()) return true;
  return confirm(`Discard your changes to transaction #${editing.id}?`);
}
document.addEventListener('click', e => {
  const a = e.target.closest('a[href]');
  if (!a || a.target || e.defaultPrevented || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
  if (a.getAttribute('href').startsWith('#') || a.origin !== location.origin) return;
  if (!canLeave()) { e.preventDefault(); return; }
  leaving = true;
  busy(true, a.dataset.loading || 'Loading…');
});
window.addEventListener('beforeunload', e => {
  if ((mode === 'edit' && editing && !editing.saved && !leaving && isDirty()) ||
      (mode === 'customer' && CV && !CV.saved && !leaving && custDirty()) ||
      (mode === 'settings' && SETV && !SETV.saved && !leaving && settingsDirty())) { e.preventDefault(); e.returnValue = ''; }
});
/* coming back with the browser Back button: show fresh data, not the old snapshot */
window.addEventListener('pageshow', e => { if (e.persisted) { busy(true, 'Loading…'); location.reload(); } });

/* ---------- form state (one form for New and Edit) ---------- */
const FORM_IDS = ['custSearch', 'cName', 'cPhone', 'vPlate', 'vType', 'mType', 'vColor', 'txDate'];
function snapshotForm() {
  const f = { lines: lines.map(l => ({ ...l })), status: segValue('newStatus'), vehHTML: $('vehSel').innerHTML, veh: $('vehSel').value,
    custNew: $('custNew').checked, custEdit: $('custEdit').checked, vehEdit: $('vehEdit').checked };
  FORM_IDS.forEach(id => f[id] = $(id).value);
  return f;
}
function restoreForm(f) {
  FORM_IDS.forEach(id => $(id).value = f[id]);
  $('vehSel').innerHTML = f.vehHTML; $('vehSel').value = f.veh;
  $('custNew').checked = f.custNew; $('custEdit').checked = f.custEdit; $('vehEdit').checked = f.vehEdit;
  segSet('newStatus', f.status); lines = f.lines;
  syncBoxes();
}
const custLabel = c => `${c.name} · ${c.phone} #${c.id}`;
const selCustomer = () => { const id = idFrom($('custSearch').value, /#(\d+)\s*$/); return D && id ? D.customers.find(c => same(c.id, id)) : null; };
const selVehicle = () => D ? D.vehicles.find(v => same(v.id, $('vehSel').value)) : null;
function clearVehFields() { $('vPlate').value = ''; $('vColor').value = ''; $('vType').value = ''; $('mType').value = ''; }

/* which boxes are visible follows from the checkboxes and selects */
function syncBoxes() {
  const edit = mode === 'edit', isNew = $('custNew').checked, vv = $('vehSel').value, vNew = vv === 'new', vExisting = !!vv && !vNew;
  if (isNew) $('custEdit').checked = false;
  if (!vExisting) $('vehEdit').checked = false;
  $('custPickBox').classList.toggle('hide', isNew);
  $('vehPickBox').classList.toggle('hide', isNew);
  $('custEditWrap').classList.toggle('hide', !edit || isNew || !selCustomer());
  $('vehEditWrap').classList.toggle('hide', !edit || !vExisting);
  $('custNewBox').classList.toggle('hide', !(isNew || $('custEdit').checked));
  $('vehNewBox').classList.toggle('hide', !(vNew || $('vehEdit').checked));
}

function pickCustomer() {
  const id = idFrom($('custSearch').value, /#(\d+)\s*$/);
  const vs = id ? D.vehicles.filter(v => same(v.customerId, id)) : [];
  $('vehSel').innerHTML = (id ? '' : '<option value="">Pick a customer first</option>') +
    vs.map(v => `<option value="${v.id}">${esc(v.plate)} · ${esc(v.type)} ${esc(v.machine)}${v.color ? ' · ' + esc(v.color) : ''}</option>`).join('') +
    (id ? '<option value="new">+ New vehicle</option>' : '');
  if (id && !vs.length) $('vehSel').value = 'new';
  if ($('custEdit').checked) { $('cName').value = ''; $('cPhone').value = ''; }
  if ($('vehEdit').checked) clearVehFields();
  $('custEdit').checked = false; $('vehEdit').checked = false;
  syncBoxes();
}
function toggleNewCust() {
  if ($('custNew').checked) {
    $('cName').value = ''; $('cPhone').value = '';
    if ($('vehEdit').checked) clearVehFields();
    $('vehSel').innerHTML = '<option value="new">+ New vehicle</option>'; $('vehSel').value = 'new';
    syncBoxes();
  } else pickCustomer();
}
function toggleNewVeh() {
  if ($('vehEdit').checked) clearVehFields();
  $('vehEdit').checked = false;
  syncBoxes();
}
function toggleCustEdit() {
  const c = selCustomer();
  if ($('custEdit').checked && c) { $('cName').value = c.name; $('cPhone').value = c.phone; }
  syncBoxes();
}
function toggleVehEdit() {
  const v = selVehicle();
  if ($('vehEdit').checked && v) { $('vPlate').value = v.plate; $('vType').value = String(v.typeId); $('mType').value = String(v.machineId); $('vColor').value = v.color; }
  else clearVehFields();
  syncBoxes();
}

/* ---------- service lines (tap a line to edit it in the adder) ---------- */
let lineIdx = null;
const findType = id => D.allServiceTypes.find(s => same(s.id, id));
const svcLabel = st => `#${st.id} ${st.item} · ${rp(st.price)}`;
function mechOptions(extraId) {
  const keep = $('mechSel').value, list = D.mechanics.slice();
  const ex = extraId != null && !list.some(m => same(m.id, extraId)) && D.allMechanics.find(m => same(m.id, extraId));
  if (ex) list.push(ex);
  $('mechSel').innerHTML = list.map(m => `<option value="${m.id}">${esc(m.name)}${m.active ? '' : ' (inactive)'}</option>`).join('');
  if (list.some(m => same(m.id, keep))) $('mechSel').value = keep;
}
function pickSvc() {
  const st = findType(idFrom($('svcInput').value, /^#(\d+)/));
  if (st) $('svcPrice').value = st.price;
}
function addLine() {
  const st = findType(idFrom($('svcInput').value, /^#(\d+)/));
  if (!st) return toast('Pick a service from the list.', true);
  const mech = D.allMechanics.find(m => same(m.id, $('mechSel').value));
  if (!mech) return toast('Pick a mechanic.', true);
  const disc = Number($('svcDisc').value) || 0;
  if (disc < 0 || disc > 100) return toast('Discount must be between 0 and 100%.', true);
  const l = { typeId: st.id, item: st.item, mechanicId: mech.id, mechanic: mech.name, price: Number($('svcPrice').value) || 0, disc };
  if (lineIdx != null) {
    lines[lineIdx] = { ...lines[lineIdx], ...l };
    cancelLineEdit();
    return toast('Updated: ' + st.item);
  }
  lines.push(l);
  $('svcInput').value = ''; $('svcPrice').value = ''; $('svcDisc').value = '';
  renderLines();
  toast('Added: ' + st.item);
}
function editLine(i) {
  const l = lines[i], st = findType(l.typeId);
  lineIdx = i;
  $('svcInput').value = st ? svcLabel(st) : `#${l.typeId} ${l.item}`;
  $('svcPrice').value = l.price;
  $('svcDisc').value = l.disc || '';
  mechOptions(l.mechanicId); $('mechSel').value = String(l.mechanicId);
  $('btnAdd').textContent = '✓ Update line';
  $('btnCancelLine').classList.remove('hide');
  renderLines();
  $('svcCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function cancelLineEdit() {
  lineIdx = null;
  $('svcInput').value = ''; $('svcPrice').value = ''; $('svcDisc').value = '';
  $('btnAdd').textContent = '+ Add service';
  $('btnCancelLine').classList.add('hide');
  mechOptions();
  renderLines();
}
function removeLine(i) {
  if (lineIdx === i) cancelLineEdit(); else if (lineIdx != null && lineIdx > i) lineIdx--;
  lines.splice(i, 1);
  renderLines();
}
function renderLines() {
  $('lines').innerHTML = lines.length
    ? lines.map((l, i) => `<div class="line${i === lineIdx ? ' editing' : ''}"><div class="info" onclick="editLine(${i})" title="Edit this line"><div class="item">${esc(l.item)}</div><div class="mech">${esc(l.mechanic)}</div></div>
        <div class="price">${rp(l.price * (1 - (l.disc || 0) / 100))}${l.disc ? `<small><s>${rp(l.price)}</s> <span class="off">−${l.disc}%</span></small>` : ''}</div><button class="x" type="button" aria-label="Remove" onclick="removeLine(${i})">×</button></div>`).join('')
    : '<div class="empty">No services added yet.</div>';
  const sub = lines.reduce((a, l) => a + l.price, 0);
  const total = lines.reduce((a, l) => a + l.price * (1 - (l.disc || 0) / 100), 0);
  $('subLine').textContent = total < sub ? `${rp(sub)} − ${rp(sub - total)} discount` : `${lines.length} item${lines.length === 1 ? '' : 's'}`;
  $('bigTotal').textContent = rp(total);
  $('barTotal').textContent = rp(total);
  $('barLabel').textContent = `Total · ${lines.length} service${lines.length === 1 ? '' : 's'}`;
}

/* read + validate the form into a payload (throws with a message for the admin) */
function collectForm() {
  const fail = m => { throw new Error(m); };
  if (lineIdx != null) fail('Finish editing the service line first: tap "Update line" or "Cancel".');
  const isNewCust = $('custNew').checked;
  const customerId = isNewCust ? null : idFrom($('custSearch').value, /#(\d+)\s*$/);
  if (!isNewCust && !customerId) fail('Pick a customer from the list, or tick "New customer".');
  const custInfo = isNewCust || $('custEdit').checked ? { name: $('cName').value.trim(), phone: $('cPhone').value.trim() } : null;
  if (custInfo && !custInfo.name) fail('Enter the customer name.');
  const vehVal = $('vehSel').value;
  if (!vehVal) fail('Pick a vehicle.');
  const isNewVeh = vehVal === 'new';
  const vehInfo = isNewVeh || $('vehEdit').checked
    ? { plate: $('vPlate').value.trim(), vehicleTypeId: $('vType').value, machineTypeId: $('mType').value, color: $('vColor').value.trim() } : null;
  if (vehInfo && (!vehInfo.plate || !vehInfo.vehicleTypeId || !vehInfo.machineTypeId)) fail('Fill in plate, vehicle type and machine.');
  if (!$('txDate').value) fail('Pick a date.');
  const status = segValue('newStatus');
  if (status === 'Completed' && !lines.length) fail('Add at least one service before completing.');
  return {
    customerId, newCustomer: isNewCust ? custInfo : null, custEdit: isNewCust ? null : custInfo,
    vehicleId: isNewVeh ? null : Number(vehVal), newVehicle: isNewVeh ? vehInfo : null, vehEdit: isNewVeh ? null : vehInfo,
    date: $('txDate').value, status,
    services: lines.map(l => ({ serviceId: l.serviceId || null, serviceTypeId: l.typeId, mechanicId: l.mechanicId, price: l.price, discount: (l.disc || 0) / 100 })),
  };
}

async function saveNew() {
  let payload; try { payload = collectForm(); } catch (e) { return toast(e.message, true); }
  $('btnSave').disabled = true; busy(true, 'Saving…');
  try {
    const id = await call(saveTransaction, payload);
    resetNew();
    sessionStorage.removeItem('sj_draft_new');
    busy(true, 'Refreshing…');
    await load();
    window.scrollTo(0, 0);
    toast('Transaction #' + id + ' saved ✓', false, payload.status === 'Completed' ? { href: 'invoice.html?id=' + id, label: 'Open invoice' } : null);
  } catch (e) {} finally { $('btnSave').disabled = false; busy(false); }
}
function resetNew() {
  ['custSearch', 'cName', 'cPhone'].forEach(id => $(id).value = '');
  clearVehFields();
  $('custNew').checked = false; $('custEdit').checked = false; $('vehEdit').checked = false;
  $('vehSel').innerHTML = '<option value="">Pick a customer first</option>';
  $('txDate').value = today(); segSet('newStatus', 'Open');
  lines = [];
  if (D) cancelLineEdit(); else renderLines();
  syncBoxes();
}

function renderOpen() {
  if (!D || !$('openList')) return;
  const qy = $('openSearch').value.trim().toLowerCase().replace(/^#/, '');
  const list = D.open.filter(t => !qy || String(t.id) === qy || (t.plate + ' ' + t.customer).toLowerCase().includes(qy));
  $('openList').innerHTML = list.length
    ? list.map(t => `<a class="tx" href="edit.html?id=${encodeURIComponent(t.id)}&from=open" data-loading="Opening #${esc(t.id)}…">
        <div class="id">#${t.id}</div>
        <div class="meta"><div class="plate">${esc(t.plate) || '—'} <span style="color:var(--muted);font-weight:500">${esc(t.vehicle)}</span></div>
          <div class="who">${esc(t.customer)} · ${fmtDate(t.date)}</div></div>
        <div class="amt">${rp(t.total)}<small>${t.count} service${t.count === 1 ? '' : 's'}</small></div></a>`).join('')
    : `<div class="card empty">${D.open.length ? 'No match.' : 'No open transactions 🎉'}</div>`;
}

/* ---------- edit an existing transaction ---------- */
async function openTx(id) {
  let t;
  try { t = await getTransaction(id); }
  catch (e) {
    if (e.auth) return;
    $('vNew').innerHTML = `<div class="card notfound"><h2 style="justify-content:center">Transaction #${esc(id)} not found</h2>
      <p class="note">It may have been deleted, or the link is wrong.</p><a class="btn" href="${backUrl()}">Back to the list</a></div>`;
    return;
  }
  const v = D.vehicles.find(x => same(x.id, t.vehicleId));
  const c = v ? D.customers.find(x => same(x.id, v.customerId)) : null;
  editing = { id: t.id, orig: t, origCust: c ? { ...c } : null, origVeh: v ? { ...v } : null };
  $('custNew').checked = false; $('custEdit').checked = false; $('vehEdit').checked = false;
  $('cName').value = ''; $('cPhone').value = ''; clearVehFields();
  $('custSearch').value = c ? custLabel(c) : '';
  pickCustomer();
  if (v) $('vehSel').value = String(v.id);
  $('txDate').value = t.date;
  segSet('newStatus', t.status);
  lines = t.services.map(s => ({ ...s }));
  $('formTitle').innerHTML = `Transaction #${esc(t.id)} <span class="pill s-${t.status}" style="font-style:normal;font-family:var(--body)">${esc(t.status)}</span>`;
  if ($('invBtn')) { $('invBtn').classList.toggle('hide', t.status !== 'Completed'); $('invBtn').href = 'invoice.html?id=' + encodeURIComponent(t.id); }
  document.title = `#${t.id} · Scooter Jam Admin`;
  cancelLineEdit();
  syncBoxes();
}
/* where Close / Back / after-save goes: the list the transaction was opened from */
function backUrl() {
  const p = new URLSearchParams(location.search), from = p.get('from'), d = p.get('d') || '';
  if (from === 'transactions') return 'transactions.html' + (/^\d{4}-\d{2}-\d{2}$/.test(d) ? '?date=' + d : '');
  if (from === 'dashboard') return 'dashboard.html';
  if (from === 'customer' && /^\d+$/.test(p.get('c') || '')) return 'customer.html?id=' + p.get('c');
  return 'open.html';
}
function leaveEdit(afterSave) {
  if (!afterSave && !canLeave()) return;
  leaving = true;
  busy(true, 'Loading…');
  let cameFromList = false;
  try { const u = new URL(document.referrer); cameFromList = u.origin === location.origin && u.pathname.endsWith('/' + backUrl().split('?')[0]); } catch (e) {}
  if (cameFromList && history.length > 1) history.back();
  else if (afterSave) location.replace(backUrl());
  else location.href = backUrl();
}

/* what changed compared with the transaction as it was opened: [{lbl, a (old), b (new), cls}] */
function diffList(p) {
  const o = editing.orig, oc = editing.origCust, ov = editing.origVeh, out = [];
  const add = (lbl, a, b, cls) => out.push({ lbl, a, b, cls });
  const vLabel = v => v ? `${v.plate} · ${v.type} ${v.machine}`.trim() : '—';
  const lineTxt = l => `${l.item} · ${l.mechanic} · ${rp(l.price)}${l.disc ? ' −' + l.disc + '%' : ''}`;
  const nameOf = (arr, id) => { const x = arr.find(y => same(y.id, id)); return x ? x.name : '—'; };

  if (p.date !== o.date) add('Date', fmtDate(o.date), fmtDate(p.date));
  if (p.status !== o.status) add('Status', o.status, p.status);

  if (p.newCustomer) add('Customer', oc ? oc.name : '—', 'New: ' + p.newCustomer.name + (p.newCustomer.phone ? ' · ' + p.newCustomer.phone : ''));
  else if (!oc || !same(p.customerId, oc.id)) add('Customer', oc ? oc.name : '—', nameOf(D.customers, p.customerId));
  if (p.custEdit) {
    const cur = D.customers.find(c => same(c.id, p.customerId)) || {};
    if (p.custEdit.name !== cur.name) add('Customer name', cur.name, p.custEdit.name);
    if (p.custEdit.phone !== cur.phone) add('Customer phone', cur.phone, p.custEdit.phone);
  }
  if (p.newVehicle) add('Vehicle', vLabel(ov), 'New: ' + p.newVehicle.plate.toUpperCase());
  else if (!ov || !same(p.vehicleId, ov.id)) add('Vehicle', vLabel(ov), vLabel(D.vehicles.find(v => same(v.id, p.vehicleId))));
  if (p.vehEdit) {
    const cur = D.vehicles.find(v => same(v.id, p.vehicleId)) || {}, e = p.vehEdit;
    if (e.plate.toUpperCase() !== cur.plate) add('License plate', cur.plate, e.plate.toUpperCase());
    if (!same(e.vehicleTypeId, cur.typeId)) add('Vehicle type', nameOf(D.vehicleTypes, cur.typeId), nameOf(D.vehicleTypes, e.vehicleTypeId));
    if (!same(e.machineTypeId, cur.machineId)) add('Machine', nameOf(D.machineTypes, cur.machineId), nameOf(D.machineTypes, e.machineTypeId));
    if (e.color !== cur.color) add('Vehicle color', cur.color || '—', e.color || '—');
  }

  o.services.forEach(ol => {
    const nl = lines.find(l => same(l.serviceId, ol.serviceId));
    if (!nl) return add('Removed service', '', lineTxt(ol), 'del');
    const parts = [];
    if (!same(nl.typeId, ol.typeId)) parts.push(`item ${ol.item} → ${nl.item}`);
    if (!same(nl.mechanicId, ol.mechanicId)) parts.push(`mechanic ${ol.mechanic} → ${nl.mechanic}`);
    if (Number(nl.price) !== Number(ol.price)) parts.push(`price ${rp(ol.price)} → ${rp(nl.price)}`);
    if (Number(nl.disc || 0) !== Number(ol.disc || 0)) parts.push(`discount ${ol.disc || 0}% → ${nl.disc || 0}%`);
    if (parts.length) add('Changed service', '', `${ol.item}: ${parts.join(', ')}`);
  });
  lines.filter(l => !l.serviceId).forEach(l => add('Added service', '', lineTxt(l), 'add'));

  const tot = ls => ls.reduce((a, l) => a + Number(l.price || 0) * (1 - (l.disc || 0) / 100), 0);
  const t0 = tot(o.services), t1 = tot(lines);
  if (out.length && Math.round(t0) !== Math.round(t1)) add('Total', rp(t0), rp(t1));
  return out;
}
function isDirty() { try { return diffList(collectForm()).length > 0; } catch (e) { return true; } }

function confirmDialog(title, html, yes) {
  return new Promise(res => {
    $('mTitle').textContent = title; $('mBody').innerHTML = html; $('mYes').textContent = yes || 'Save changes';
    $('modal').classList.remove('hide');
    const key = e => { if (e.key === 'Escape') done(false); };
    const done = v => { $('modal').classList.add('hide'); $('mYes').onclick = $('mNo').onclick = null; document.removeEventListener('keydown', key); res(v); };
    $('mYes').onclick = () => done(true); $('mNo').onclick = () => done(false);
    document.addEventListener('keydown', key);
    $('mYes').focus();
  });
}

async function saveEdit() {
  let p; try { p = collectForm(); } catch (e) { return toast(e.message, true); }
  const changes = diffList(p);
  if (!changes.length) return toast('No changes to save.');
  const o = editing.orig;
  /* closed transactions (and voiding) show old → new before saving */
  if (o.status !== 'Open' || p.status === 'Void') {
    const warn = o.status === 'Completed' ? 'This transaction is already Completed. Saving changes your sales figures.'
      : o.status === 'Void' ? 'This transaction was Void.' : 'Void removes this transaction from sales.';
    const html = `<div class="mwarn">${warn}</div>` + changes.map(c => `<div class="chg ${c.cls || ''}"><div class="lbl">${esc(c.lbl)}</div>` +
      (c.a !== '' ? `<span class="old">${esc(c.a)}</span><span class="arrow">→</span>` : '') + `<span class="new">${esc(c.b)}</span></div>`).join('');
    if (!(await confirmDialog('Confirm changes to #' + editing.id, html))) return;
  }
  $('btnSave').disabled = true; busy(true, 'Saving…');
  try {
    await call(updateTransaction, editing.id, p);
    editing.saved = true;
    flash('Transaction #' + editing.id + ' updated ✓');
    leaveEdit(true);
  } catch (e) { busy(false); $('btnSave').disabled = false; }
}

/* ---------- transactions by date ---------- */
const LS = { date: null, status: 'all' };
function renderList() {
  if (!D || !DB || !$('lList')) return;
  const now = todayS();
  if (LS.date == null) LS.date = now;
  $('lDate').value = sISO(LS.date); $('lDate').max = sISO(now);
  $('lNext').disabled = LS.date >= now;
  $('lToday').classList.toggle('hide', LS.date === now);
  const svcBy = {};
  DB[T.svc].rows.forEach(s => (svcBy[s['Transaction ID']] = svcBy[s['Transaction ID']] || []).push(s));
  const all = DB[T.tx].rows.filter(t => toSerial(t['Transaction Date']) === LS.date).map(t => {
    const v = D.vehicles.find(x => same(x.id, t['Customer Vehicle ID'])) || {}, c = D.customers.find(x => same(x.id, v.customerId)) || {};
    const ls = svcBy[t.ID] || [];
    const st = String(t.Status), status = st === 'Completed' || st === 'Void' ? st : 'Open';
    return { id: t.ID, status, plate: v.plate || '', vehicle: v.type || '', customer: c.name || '',
      count: ls.length, total: ls.reduce((a, s) => a + lineAfter(s), 0) };
  }).sort((a, b) => Number(b.id) - Number(a.id));
  const count = st => st === 'all' ? all.length : all.filter(t => t.status === st).length;
  $('lStatus').querySelectorAll('button').forEach(b => b.innerHTML = `${b.dataset.v === 'all' ? 'All' : b.dataset.v}<small> ${count(b.dataset.v)}</small>`);
  const qs = new URLSearchParams();
  if (LS.date !== now) qs.set('date', sISO(LS.date));
  if (LS.status !== 'all') qs.set('status', LS.status);
  history.replaceState(null, '', 'transactions.html' + (qs.toString() ? '?' + qs : ''));
  const sales = all.filter(t => t.status === 'Completed').reduce((a, t) => a + t.total, 0);
  $('lSummary').textContent = fmtD(LS.date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) +
    (all.length ? ` · ${plural(all.length, 'transaction')} · completed sales ${rp(sales)} (after discount)` : '');
  const list = LS.status === 'all' ? all : all.filter(t => t.status === LS.status);
  $('lList').innerHTML = list.length
    ? list.map(t => `<a class="tx s-${t.status}" href="edit.html?id=${encodeURIComponent(t.id)}&from=transactions&d=${sISO(LS.date)}" data-loading="Opening #${esc(t.id)}…">
        <div class="id">#${t.id}</div>
        <div class="meta"><div class="plate">${esc(t.plate) || '—'} <span style="color:var(--muted);font-weight:500">${esc(t.vehicle)}</span></div>
          <div class="who">${esc(t.customer) || '—'}</div><div class="st"><span class="pill s-${t.status}">${t.status}</span></div></div>
        <div class="amt">${rp(t.total)}<small>${plural(t.count, 'service')}</small></div></a>`).join('')
    : `<div class="card empty">${all.length ? `No ${LS.status.toLowerCase()} transactions on this day.` : 'No transactions on this day.'}</div>`;
}
function shiftList(k) { LS.date = Math.min(todayS(), LS.date + k); renderList(); }
function setListDate() { const d = toSerial($('lDate').value); if (d != null) LS.date = Math.min(d, todayS()); renderList(); }
function listToday() { LS.date = todayS(); renderList(); }
async function refreshList() {
  $('lRefresh').disabled = true; busy(true, 'Refreshing…');
  try { await load(true); toast('List updated'); } catch (e) {} finally { $('lRefresh').disabled = false; busy(false); }
}
function initList() {
  const p = new URLSearchParams(location.search), d = toSerial(p.get('date') || ''), st = p.get('status');
  if (d != null) LS.date = Math.min(d, todayS());
  if (['Open', 'Completed', 'Void'].includes(st)) LS.status = st;
  segSet('lStatus', LS.status);
  $('lStatus').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    LS.status = b.dataset.v; segSet('lStatus', LS.status); renderList();
  });
}

/* ================= dashboard =================
 * Sales = Completed transactions only, Price After Discount, by Transaction Date.
 * Item / mechanic revenue = line price after that line's own discount, so they add up to sales.
 * Dates are handled as sheet serial day numbers (whole days, no time zone shifts). */
const DP = { mode: 'month', anchor: null, itemBy: 'rev' };
const todayS = () => isoToSerial(today());
const sDate = n => new Date((n - 25569) * 86400000);
const sISO = n => sDate(n).toISOString().slice(0, 10);
const fmtD = (n, o) => sDate(n).toLocaleDateString('en-GB', Object.assign({ timeZone: 'UTC' }, o));
const dow = n => (sDate(n).getUTCDay() + 6) % 7;            // Monday = 0
const ymd = (y, m, d) => Date.UTC(y, m, d) / 86400000 + 25569;
const monthStart = n => { const d = sDate(n); return ymd(d.getUTCFullYear(), d.getUTCMonth(), 1); };
const monthEnd = n => { const d = sDate(n); return ymd(d.getUTCFullYear(), d.getUTCMonth() + 1, 0); };
const addMonths = (n, k) => { const d = sDate(n); return ymd(d.getUTCFullYear(), d.getUTCMonth() + k, 1); };
const toSerial = v => {
  if (typeof v === 'number') return Math.floor(v);
  const s = String(v || '').trim(); let m;
  if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) return ymd(+m[1], m[2] - 1, +m[3]);
  if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/))) return ymd(+m[3], m[2] - 1, +m[1]);
  return null;
};
const dec = n => n.toLocaleString('id-ID', { maximumFractionDigits: 1 });
const rpShort = n => n >= 1e9 ? 'Rp' + dec(n / 1e9) + 'M' : n >= 1e6 ? 'Rp' + dec(n / 1e6) + 'jt'
  : n >= 1e3 ? 'Rp' + Math.round(n / 1e3) + 'rb' : 'Rp' + Math.round(n);
const rangeLabel = (f, t) => f === t ? fmtD(f, { day: 'numeric', month: 'short', year: 'numeric' })
  : `${fmtD(f, { day: 'numeric', month: 'short' })} – ${fmtD(t, { day: 'numeric', month: 'short', year: 'numeric' })}`;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

/* everything the dashboard needs, built once per sheet load */
function dashIndex() {
  if (dashIndex.db === DB) return dashIndex.v;
  const veh = {}, cust = {}, stName = {}, stRoutine = {}, mechName = {}, linesByTx = {};
  DB[T.veh].rows.forEach(v => veh[v.ID] = v);
  DB[T.cust].rows.forEach(c => cust[c.ID] = c);
  DB[T.mech].rows.forEach(m => mechName[m.ID] = String(m.Name));
  const stTab = DB[T.stype], rCol = stTab.headers.find(h => /routine|rutin/i.test(h)) || null;
  stTab.rows.forEach(s => {
    stName[s.ID] = String(s.Item);
    stRoutine[s.ID] = rCol ? /^(true|yes|ya|y|1|routine|rutin)$/i.test(String(s[rCol]).trim()) : true;
  });
  DB[T.svc].rows.forEach(s => (linesByTx[s['Transaction ID']] = linesByTx[s['Transaction ID']] || []).push(s));

  const done = [], firstVisit = {}, lastRoutine = {}, openVeh = new Set();
  DB[T.tx].rows.forEach(t => {
    const st = String(t.Status);
    if (st !== 'Completed') { if (st !== 'Void') openVeh.add(String(t['Customer Vehicle ID'])); return; }
    const date = toSerial(t['Transaction Date']); if (date == null) return;
    const lines = linesByTx[t.ID] || [];
    const orig = lines.reduce((a, s) => a + num(s.Price), 0);
    const after = lines.reduce((a, s) => a + lineAfter(s), 0);
    const vehId = String(t['Customer Vehicle ID']), v = veh[vehId] || {}, custId = v['Customer ID'];
    done.push({ id: t.ID, date, orig, after, vehId, custId: custId === undefined ? '' : String(custId), lines });
    if (custId !== undefined && custId !== '') firstVisit[custId] = Math.min(firstVisit[custId] == null ? Infinity : firstVisit[custId], date);
    if (!rCol || lines.some(s => stRoutine[s['Service Type ID']]))
      lastRoutine[vehId] = Math.max(lastRoutine[vehId] == null ? -Infinity : lastRoutine[vehId], date);
  });
  dashIndex.db = DB;
  return dashIndex.v = { veh, cust, stName, mechName, done, firstVisit, lastRoutine, openVeh, rCol };
}

function period() {
  const a = DP.anchor, now = todayS(); let p;
  if (DP.mode === 'day') p = { from: a, to: a, prevFrom: a - 1, prevTo: a - 1,
    label: fmtD(a, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }), prev: 'the day before' };
  else if (DP.mode === 'week') { const f = a - dow(a); p = { from: f, to: f + 6, prevFrom: f - 7, prevTo: f - 1, label: rangeLabel(f, f + 6), prev: 'last week' }; }
  else if (DP.mode === 'month') { const f = monthStart(a); p = { from: f, to: monthEnd(a), prevFrom: addMonths(a, -1), prevTo: f - 1,
    label: fmtD(f, { month: 'long', year: 'numeric' }), prev: 'last month' }; }
  else {
    let f = toSerial($('dFrom').value), t = toSerial($('dTo').value);
    if (f == null) f = now - 29; if (t == null) t = now; if (f > t) [f, t] = [t, f];
    $('dFrom').value = sISO(f); $('dTo').value = sISO(t);
    const len = t - f + 1;
    p = { from: f, to: t, prevFrom: f - len, prevTo: f - 1, label: rangeLabel(f, t), prev: `the ${len} days before` };
  }
  /* a week or month still in progress is compared with the same number of days of the previous one */
  if (DP.mode !== 'range' && now >= p.from && now < p.to) {
    p.prevTo = Math.min(p.prevFrom + (now - p.from), p.prevTo);
    p.prev = 'the same days ' + p.prev; p.current = true;
  } else if (p.from <= now && now <= p.to) p.current = true;
  return p;
}

function stats(ix, f, t) {
  const s = { sales: 0, orig: 0, tx: 0, veh: new Set(), cust: new Set(), items: {}, mech: {} };
  ix.done.forEach(r => {
    if (r.date < f || r.date > t) return;
    s.tx++; s.sales += r.after; s.orig += r.orig; s.veh.add(r.vehId); if (r.custId) s.cust.add(r.custId);
    r.lines.forEach(l => {
      const sid = l['Service Type ID'], mid = l['Mechanic ID'], rev = lineAfter(l);
      const it = s.items[sid] = s.items[sid] || { name: ix.stName[sid] || '(unknown item)', rev: 0, qty: 0 };
      it.rev += rev; it.qty++;
      const me = s.mech[mid] = s.mech[mid] || { name: ix.mechName[mid] || '(no mechanic)', rev: 0, qty: 0 };
      me.rev += rev; me.qty++;
    });
  });
  s.newCust = [...s.cust].filter(c => ix.firstVisit[c] >= f && ix.firstVisit[c] <= t).length;
  s.retCust = s.cust.size - s.newCust;
  s.avg = s.tx ? s.sales / s.tx : 0;
  s.discount = Math.max(0, s.orig - s.sales);
  return s;
}

function buckets(p) {
  const out = [], short = { day: 'numeric', month: 'short' };
  if (DP.mode === 'day') {
    for (let d = p.from - 6; d <= p.from; d++) out.push({ f: d, t: d, label: fmtD(d, { weekday: 'short' }), tip: fmtD(d, { weekday: 'short', ...short }), hi: d === p.from });
    return { list: out, title: 'Sales · 7 days to ' + fmtD(p.from, short) };
  }
  const len = p.to - p.from + 1;
  if (len <= 62) {
    for (let d = p.from; d <= p.to; d++) out.push({ f: d, t: d, label: DP.mode === 'week' ? fmtD(d, { weekday: 'short' }) : String(sDate(d).getUTCDate()), tip: fmtD(d, { weekday: 'short', ...short }) });
    return { list: out, title: 'Sales by day' };
  }
  if (len <= 26 * 7) {
    for (let d = p.from - dow(p.from); d <= p.to; d += 7) { const f = Math.max(d, p.from), t = Math.min(d + 6, p.to); out.push({ f, t, label: fmtD(f, short), tip: rangeLabel(f, t) }); }
    return { list: out, title: 'Sales by week' };
  }
  for (let m = monthStart(p.from); m <= p.to; m = addMonths(m, 1)) {
    const f = Math.max(m, p.from), t = Math.min(monthEnd(m), p.to);
    out.push({ f, t, label: fmtD(m, { month: 'short' }) + (sDate(m).getUTCMonth() === 0 ? ' ’' + String(sDate(m).getUTCFullYear()).slice(2) : ''), tip: fmtD(m, { month: 'long', year: 'numeric' }) });
  }
  return { list: out, title: 'Sales by month' };
}

function delta(cur, prev, neutral) {
  if (!prev) return cur ? '' : '<span class="dl">—</span>';
  const pct = (cur - prev) / prev * 100, up = pct >= 0, r = Math.round(Math.abs(pct));
  if (r === 0) return '<span class="dl">± 0%</span>';
  return `<span class="dl ${neutral ? '' : up ? 'up' : 'down'}">${up ? '▲' : '▼'} ${r}%</span>`;
}

function niceMax(v) {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 2, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}
function barPath(x, base, w, h, r) {
  if (h <= 0) return '';
  r = Math.min(r, h, w / 2);
  return `M${x},${base}V${base - h + r}Q${x},${base - h} ${x + r},${base - h}H${x + w - r}Q${x + w},${base - h} ${x + w},${base - h + r}V${base}Z`;
}

function trendChart(el, B) {
  const W = Math.max(280, el.clientWidth), H = W > 800 ? 260 : 220, L = 50, R = 6, TP = 14, BT = 26;
  const n = B.list.length, max = niceMax(Math.max(0, ...B.list.map(b => b.sales)));
  const slot = (W - L - R) / n, bw = Math.max(3, Math.min(30, slot * 0.64)), base = H - BT;
  const y = v => TP + (base - TP) * (1 - v / max);
  const anyHi = B.list.some(b => b.hi);
  let g = '';
  [0, max / 2, max].forEach(v => {
    g += `<line class="gl" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="ax" x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${rpShort(v)}</text>`;
  });
  const step = Math.ceil(n / (W < 500 ? 7 : 12));
  let bars = '', labels = '', hits = '';
  B.list.forEach((b, i) => {
    const cx = L + slot * i + slot / 2;
    const fill = anyHi && !b.hi ? '#9DAEEB' : 'var(--blue)';
    bars += `<path data-i="${i}" fill="${fill}" d="${barPath(cx - bw / 2, base, bw, base - y(b.sales), 4)}"/>`;
    if (i % step === 0 || b.hi) labels += `<text class="ax" x="${cx}" y="${H - 8}" text-anchor="middle"${b.hi ? ' style="fill:var(--ink);font-weight:800"' : ''}>${esc(b.label)}</text>`;
    hits += `<rect class="hit" data-i="${i}" x="${L + slot * i}" y="${TP}" width="${slot}" height="${base - TP}"/>`;
  });
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="${esc(B.title)}">${g}<line x1="${L}" x2="${W - R}" y1="${base}" y2="${base}" stroke="#B8C3E6"/>${bars}${labels}${hits}</svg><div class="ctip hide"></div>`;
  const tip = el.querySelector('.ctip'), paths = el.querySelectorAll('path[data-i]');
  const showTip = e => {
    const r = e.target.closest('.hit'); if (!r) return;
    const i = +r.dataset.i, b = B.list[i];
    paths.forEach(p => p.style.filter = +p.dataset.i === i ? 'brightness(.72)' : '');
    tip.innerHTML = `${esc(b.tip)}<br><b>${rp(b.sales)}</b><br>${plural(b.tx, 'transaction')} · ${plural(b.veh, 'vehicle')}`;
    tip.classList.remove('hide');
    const scale = el.clientWidth / W, cx = (L + slot * i + slot / 2) * scale;
    const left = Math.min(Math.max(0, cx - tip.offsetWidth / 2), el.clientWidth - tip.offsetWidth);
    tip.style.left = left + 'px';
    tip.style.top = Math.max(0, y(b.sales) * scale - tip.offsetHeight - 10) + 'px';
  };
  const hideTip = () => { tip.classList.add('hide'); paths.forEach(p => p.style.filter = ''); };
  const svg = el.querySelector('svg');
  svg.addEventListener('pointermove', showTip);
  svg.addEventListener('pointerdown', showTip);
  svg.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') hideTip(); });
}

function hbars(rows, empty) {
  if (!rows.length) return `<div class="empty">${empty}</div>`;
  const max = Math.max(...rows.map(r => r.v), 1);
  return rows.map(r => `<div class="hb"><div class="hb-top"><span class="hb-name">${esc(r.name)}</span><span class="hb-val">${r.label}</span></div>
    <div class="hb-track"><div class="hb-fill" style="width:${Math.max(1.5, r.v / max * 100)}%"></div></div></div>`).join('');
}

const waLink = phone => {
  let d = String(phone || '').replace(/\D/g, '');
  if (d.startsWith('0')) d = '62' + d.slice(1); else if (d.startsWith('8')) d = '62' + d;
  return d.length >= 9 ? 'https://wa.me/' + d : '';
};

function renderDash() {
  if (!D || !DB || !$('dKpis')) return;
  if (DP.anchor == null) DP.anchor = todayS();
  const ix = dashIndex(), p = period(), cur = stats(ix, p.from, p.to), prev = stats(ix, p.prevFrom, p.prevTo);

  /* period controls */
  $('dNav').classList.toggle('hide', DP.mode === 'range');
  $('dRange').classList.toggle('hide', DP.mode !== 'range');
  $('dLabel').innerHTML = esc(p.label) + (p.current ? '' : ` <small><button type="button" onclick="dashToday()">Back to today</button></small>`);
  $('dNext').disabled = p.to >= todayS();

  /* KPI tiles */
  const tile = (k, v, d, sub, cls) => `<div class="kpi ${cls || ''}"><div class="k">${k}</div><div class="v">${v}</div><div class="p">${d ? d + ' ' + (sub || '') : (sub && !/^vs /.test(sub) ? sub.replace(/^· /, '') : 'no earlier data')}</div></div>`;
  $('dKpis').innerHTML =
    tile('Sales', rp(cur.sales), delta(cur.sales, prev.sales), 'vs ' + rpShort(prev.sales), 'hero') +
    tile('Vehicles serviced', cur.veh.size, delta(cur.veh.size, prev.veh.size), 'vs ' + prev.veh.size) +
    tile('Transactions', cur.tx, delta(cur.tx, prev.tx), 'vs ' + prev.tx) +
    tile('Avg ticket', rpShort(cur.avg), delta(cur.avg, prev.avg), 'vs ' + rpShort(prev.avg)) +
    tile('Discounts given', rpShort(cur.discount), delta(cur.discount, prev.discount, true), cur.orig ? '· ' + Math.round(cur.discount / cur.orig * 100) + '% of gross' : '') +
    tile('New customers', cur.newCust, delta(cur.newCust, prev.newCust), 'vs ' + prev.newCust) +
    tile('Returning', cur.retCust, delta(cur.retCust, prev.retCust), 'vs ' + prev.retCust);
  $('dCmp').textContent = `Completed transactions only, after discount. Changes compare with ${p.prev} (${rangeLabel(p.prevFrom, p.prevTo)}).`;

  /* trend */
  const B = buckets(p);
  B.list.forEach(b => { const s = stats(ix, b.f, b.t); b.sales = s.sales; b.tx = s.tx; b.veh = s.veh.size; });
  $('dTrendTitle').textContent = B.title;
  trendChart($('dTrend'), B);
  $('dTrendTbl').innerHTML = `<table><tr><th>Period</th><th>Sales</th><th>Trans.</th><th>Vehicles</th></tr>` +
    B.list.map(b => `<tr><td>${esc(b.tip)}</td><td>${rp(b.sales)}</td><td>${b.tx}</td><td>${b.veh}</td></tr>`).join('') + '</table>';

  /* top items */
  const by = DP.itemBy, items = Object.values(cur.items).sort((a, b) => by === 'qty' ? b.qty - a.qty || b.rev - a.rev : b.rev - a.rev).slice(0, 8);
  $('dItems').innerHTML = hbars(items.map(it => ({ name: it.name, v: by === 'qty' ? it.qty : it.rev,
    label: by === 'qty' ? `${it.qty}× <small>· ${rpShort(it.rev)}</small>` : `${rp(it.rev)} <small>· ${it.qty}×</small>` })), 'No completed services in this period.');

  /* mechanics */
  const mech = Object.values(cur.mech).sort((a, b) => b.rev - a.rev);
  $('dMech').innerHTML = hbars(mech.map(m => ({ name: m.name, v: m.rev, label: `${rp(m.rev)} <small>· ${plural(m.qty, 'service')}</small>` })), 'No completed services in this period.');

  /* customers */
  const tot = cur.newCust + cur.retCust;
  $('dCust').innerHTML = tot ? `<div class="split" role="img" aria-label="${cur.newCust} new, ${cur.retCust} returning">
      <div style="width:${cur.newCust / tot * 100}%;${cur.newCust && cur.retCust ? '' : 'border:0'}"></div></div>
    <div class="split-l"><div><span class="sw" style="background:var(--blue)"></span>New<b>${cur.newCust}</b></div>
      <div class="r"><span class="sw" style="background:var(--blue-soft);border:1px solid #B8C3E6"></span>Returning<b>${cur.retCust}</b></div></div>
    <div class="note" style="margin-top:6px">New = their first completed visit falls in this period.</div>`
    : '<div class="empty">No customers in this period.</div>';

  /* open work (not period-based) */
  const openVal = D.open.reduce((a, t) => a + t.total, 0);
  $('dOpen').innerHTML = `<div class="openw"><div class="big">${D.open.length}</div>
    <div class="info">open transaction${D.open.length === 1 ? '' : 's'}<br>${rp(openVal)} in services (after discount)</div>
    ${D.open.length ? `<a class="btn ghost sm" href="open.html">View</a>` : ''}</div>`;

  /* due for routine service: last routine visit 30+ days ago, no open job right now */
  const now = todayS();
  const due = Object.entries(ix.lastRoutine).filter(([vid, d]) => now - d >= 30 && !ix.openVeh.has(vid)).map(([vid, d]) => {
    const v = ix.veh[vid] || {}, c = ix.cust[v['Customer ID']] || {};
    return { plate: String(v['License Plate'] || '—'), vehicle: String(v['Vehicle Name'] || ''), name: String(c.Name || v['Customer Name'] || ''),
      phone: String(c.Phone || v['Customer Phone'] || ''), last: d, days: now - d };
  }).sort((a, b) => a.days - b.days);
  const showAll = renderDash.allDue, list = showAll ? due : due.slice(0, 8);
  $('dDue').innerHTML = (ix.rCol ? '' : `<div class="note" style="margin:0 0 6px">Counting every completed visit. Add a <b>Routine</b> column (TRUE/FALSE) to the Service Type tab to count routine services only.</div>`) +
    (due.length ? list.map(x => {
      const wa = waLink(x.phone);
      return `<div class="due"><div class="info"><div class="plate">${esc(x.plate)} <span style="color:var(--muted);font-weight:500">${esc(x.vehicle)}</span></div>
        <div class="who"><b class="days">${x.days} days</b> · ${esc(x.name)} · last ${fmtDate(sISO(x.last))}</div></div>
        ${wa ? `<a class="wa" href="${wa}" target="_blank" rel="noopener">WhatsApp</a>` : ''}</div>`;
    }).join('') + (due.length > 8 ? `<button class="linkbtn" type="button" onclick="renderDash.allDue=!renderDash.allDue;renderDash()">${showAll ? 'Show fewer' : 'Show all ' + due.length}</button>` : '')
    : '<div class="empty">Nobody is due right now.</div>');
}

function shiftDash(k) {
  const a = DP.anchor;
  DP.anchor = DP.mode === 'day' ? a + k : DP.mode === 'week' ? a + 7 * k : addMonths(a, k);
  if (DP.anchor > todayS()) DP.anchor = todayS();
  renderDash();
}
function dashToday() { DP.anchor = todayS(); renderDash(); }
async function refreshDash() {
  $('dRefresh').disabled = true; busy(true, 'Refreshing…');
  try { await load(true); toast('Dashboard updated'); } catch (e) {} finally { $('dRefresh').disabled = false; busy(false); }
}
function initDash() {
$('dMode').addEventListener('click', e => {
  const v = e.target.dataset.v; if (!v) return;
  segSet('dMode', v); DP.mode = v;
  if (v === 'range' && !$('dFrom').value) { $('dFrom').value = sISO(todayS() - 29); $('dTo').value = sISO(todayS()); }
  renderDash();
});
$('dItemBy').addEventListener('click', e => {
  const v = e.target.dataset.v; if (!v) return;
  DP.itemBy = v; $('dItemBy').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === v));
  renderDash();
});
let dashResize;
window.addEventListener('resize', () => { clearTimeout(dashResize); dashResize = setTimeout(renderDash, 150); });
}

/* ================= customers ================= */
const initials = s => String(s || '?').trim().split(/\s+/).slice(0, 2).map(w => w[0] || '').join('').toUpperCase() || '?';
/* per customer: vehicles, completed visits, total spend (after discount), last visit, open jobs */
function customerIndex() {
  const svcBy = {}, vehOf = {}, stats = {}, vehLast = {};
  DB[T.svc].rows.forEach(s => (svcBy[s['Transaction ID']] = svcBy[s['Transaction ID']] || []).push(s));
  D.vehicles.forEach(v => (vehOf[v.customerId] = vehOf[v.customerId] || []).push(v));
  DB[T.tx].rows.forEach(t => {
    const v = D.vehicles.find(x => same(x.id, t['Customer Vehicle ID'])); if (!v) return;
    const s = stats[v.customerId] = stats[v.customerId] || { visits: 0, spend: 0, last: null, open: 0 };
    const st = String(t.Status);
    if (st === 'Completed') {
      s.visits++; s.spend += (svcBy[t.ID] || []).reduce((a, l) => a + lineAfter(l), 0);
      const d = toSerial(t['Transaction Date']);
      if (d != null) { if (s.last == null || d > s.last) s.last = d; if (vehLast[v.id] == null || d > vehLast[v.id]) vehLast[v.id] = d; }
    } else if (st !== 'Void') s.open++;
  });
  const list = D.customers.map(c => Object.assign({}, c, { vehicles: vehOf[c.id] || [] }, stats[c.id] || { visits: 0, spend: 0, last: null, open: 0 }));
  return { list, vehLast, svcBy };
}

const CS = { q: '', sort: 'recent' };
function initCustomers() {
  const p = new URLSearchParams(location.search);
  CS.q = p.get('q') || ''; if (['recent', 'name', 'spend'].includes(p.get('sort'))) CS.sort = p.get('sort');
  $('cSearch').value = CS.q;
  segSet('cSort', CS.sort);
  $('cSearch').addEventListener('input', () => { CS.q = $('cSearch').value; renderCustomers(); });
  $('cSort').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; CS.sort = b.dataset.v; segSet('cSort', CS.sort); renderCustomers(); });
}
function renderCustomers() {
  if (!D || !DB || !$('cList')) return;
  const qy = CS.q.trim().toLowerCase(), qid = qy.replace(/^#/, '');
  const by = {
    recent: (a, b) => (b.last || 0) - (a.last || 0) || Number(b.id) - Number(a.id),
    name: (a, b) => a.name.localeCompare(b.name, 'id'),
    spend: (a, b) => b.spend - a.spend || (b.last || 0) - (a.last || 0),
  };
  const list = customerIndex().list.filter(c => !qy || String(c.id) === qid ||
    (c.name + ' ' + c.phone + ' ' + c.vehicles.map(v => v.plate).join(' ')).toLowerCase().includes(qy)).sort(by[CS.sort]);
  const qs = new URLSearchParams(); if (CS.q) qs.set('q', CS.q); if (CS.sort !== 'recent') qs.set('sort', CS.sort);
  history.replaceState(null, '', 'customers.html' + (qs.toString() ? '?' + qs : ''));
  $('cSummary').textContent = plural(D.customers.length, 'customer') + (qy ? ` · ${list.length} match${list.length === 1 ? '' : 'es'}` : '');
  $('cList').innerHTML = list.length ? list.map(c => `<a class="tx cust" href="customer.html?id=${encodeURIComponent(c.id)}" data-loading="Opening ${esc(c.name)}…">
      <div class="avatar">${esc(initials(c.name))}</div>
      <div class="meta"><div class="plate">${esc(c.name) || '—'}${c.open ? `<span class="tag">${c.open} open</span>` : ''}</div>
        <div class="who">${esc(c.phone) || 'no phone'} · ${c.vehicles.length ? c.vehicles.map(v => esc(v.plate)).join(', ') : 'no vehicle'}</div></div>
      <div class="amt">${rp(c.spend)}<small>${plural(c.visits, 'visit')}${c.last != null ? ' · ' + fmtD(c.last, { day: 'numeric', month: 'short' }) : ''}</small></div></a>`).join('')
    : `<div class="card empty">${qy ? 'No customer matches that search.' : 'No customers yet.'}</div>`;
}

/* ---------- one customer ---------- */
let CV = null;
const vehHasWA = () => DB[T.veh].headers.includes('WA Opt-in');
function openCustomer(id) {
  const c = D.customers.find(x => same(x.id, id));
  if (!c) {
    $('vCust').innerHTML = `<div class="card notfound"><h2 style="justify-content:center">Customer not found</h2>
      <p class="note">It may have been removed, or the link is wrong.</p><a class="btn" href="customers.html">Back to customers</a></div>`;
    return;
  }
  const ix = customerIndex(), me = ix.list.find(x => same(x.id, c.id));
  const raw = DB[T.cust].rows.find(x => same(x.ID, c.id)) || {};
  const vrow = vid => DB[T.veh].rows.find(x => same(x.ID, vid)) || {};
  CV = { id: c.id, saved: false, created: toSerial(raw['Created Date'] || ''), stats: me,
    vehicles: me.vehicles.map(v => ({ id: v.id, plate: v.plate, typeId: String(v.typeId), machineId: String(v.machineId), color: v.color,
      wa: String(vrow(v.id)['WA Opt-in'] || ''), last: ix.vehLast[v.id] == null ? null : ix.vehLast[v.id] })) };
  $('ccName').value = c.name; $('ccPhone').value = c.phone;
  $('custTitle').textContent = c.name || 'Customer';
  document.title = `${c.name} · Scooter Jam Admin`;
  renderVehicles(); renderCustStats(); renderHistory(ix);
  CV.orig = JSON.stringify(collectCustomer(true));
  ['ccName', 'ccPhone'].forEach(k => $(k).oninput = () => { $('ccBarName').textContent = $('ccName').value || '—'; });
  $('ccBarName').textContent = c.name || '—';
}
function renderCustStats() {
  const s = CV.stats, d = n => n == null ? '—' : fmtD(n, { day: 'numeric', month: 'short', year: 'numeric' });
  const wa = waLink(CV.stats.phone);
  $('ccStats').innerHTML = `<div><small>Visits</small><b>${s.visits}</b></div><div><small>Total spend</small><b>${rpShort(s.spend)}</b></div>
    <div><small>Last visit</small><b>${d(s.last)}</b></div><div><small>Customer since</small><b>${d(CV.created)}</b></div>` +
    (wa ? `<a class="wa" style="grid-column:1/-1;justify-content:center" href="${wa}" target="_blank" rel="noopener">Chat on WhatsApp</a>` : '');
}
function renderHistory(ix) {
  const vids = new Set(CV.vehicles.filter(v => v.id).map(v => String(v.id)));
  const rows = DB[T.tx].rows.filter(t => vids.has(String(t['Customer Vehicle ID']))).map(t => {
    const st = String(t.Status), status = st === 'Completed' || st === 'Void' ? st : 'Open';
    const v = D.vehicles.find(x => same(x.id, t['Customer Vehicle ID'])) || {}, ls = ix.svcBy[t.ID] || [];
    return { id: t.ID, status, date: toSerial(t['Transaction Date']), plate: v.plate || '', count: ls.length,
      total: ls.reduce((a, l) => a + lineAfter(l), 0), items: ls.map(l => (D.allServiceTypes.find(s => same(s.id, l['Service Type ID'])) || {}).item).filter(Boolean) };
  }).sort((a, b) => (b.date || 0) - (a.date || 0) || Number(b.id) - Number(a.id));
  $('ccHistory').innerHTML = rows.length ? rows.map(t => `<a class="tx s-${t.status}" href="edit.html?id=${encodeURIComponent(t.id)}&from=customer&c=${encodeURIComponent(CV.id)}" data-loading="Opening #${esc(t.id)}…">
      <div class="id">#${esc(t.id)}</div>
      <div class="meta"><div class="plate">${t.date != null ? fmtD(t.date, { day: 'numeric', month: 'short', year: 'numeric' }) : '—'} <span style="color:var(--muted);font-weight:500">${esc(t.plate)}</span></div>
        <div class="who">${esc(t.items.join(', ')) || '—'}</div><div class="st"><span class="pill s-${t.status}">${t.status}</span></div></div>
      <div class="amt">${rp(t.total)}<small>${plural(t.count, 'service')}</small></div></a>`).join('')
    : '<div class="empty">No transactions yet.</div>';
}
function vehOptions(list, sel) {
  return '<option value="">Choose…</option>' + list.map(x => `<option value="${x.id}"${same(x.id, sel) ? ' selected' : ''}>${esc(x.name)}</option>`).join('');
}
function renderVehicles() {
  const wa = vehHasWA();
  $('ccVehicles').innerHTML = CV.vehicles.length ? CV.vehicles.map((v, i) => `<div class="vcard${v.id ? '' : ' new'}" data-i="${i}">
      <div class="vhead"><b>${v.id ? esc(v.plate) || 'Vehicle #' + v.id : 'New vehicle'}</b>
        ${v.last != null ? `<span>last service ${fmtD(v.last, { day: 'numeric', month: 'short', year: 'numeric' })}</span>` : v.id ? '<span>no completed service yet</span>' : ''}
        ${v.id ? '' : `<button class="x" type="button" aria-label="Remove new vehicle" onclick="removeNewVehicle(${i})">×</button>`}</div>
      <div class="grid keep">
        <div class="field"><label for="v${i}plate">License plate</label><input id="v${i}plate" data-f="plate" value="${esc(v.plate)}" placeholder="B 1234 ABC" autocapitalize="characters" autocomplete="off"></div>
        <div class="field"><label for="v${i}color">Color</label><input id="v${i}color" data-f="color" value="${esc(v.color)}" autocomplete="off"></div>
        <div class="field"><label for="v${i}type">Vehicle type</label><select id="v${i}type" data-f="typeId">${vehOptions(D.vehicleTypes, v.typeId)}</select></div>
        <div class="field"><label for="v${i}mach">Machine</label><select id="v${i}mach" data-f="machineId">${vehOptions(D.machineTypes, v.machineId)}</select></div>
        ${wa ? `<div class="field" style="grid-column:1/-1"><label for="v${i}wa">WhatsApp service reminders</label><select id="v${i}wa" data-f="wa">
          <option value="">Not set</option><option value="Yes"${v.wa === 'Yes' ? ' selected' : ''}>Yes, send reminders</option><option value="No"${v.wa === 'No' ? ' selected' : ''}>No reminders</option></select></div>` : ''}
      </div></div>`).join('')
    : '<div class="empty">No vehicles yet.</div>';
}
function syncVehicles() {
  document.querySelectorAll('#ccVehicles .vcard').forEach(card => {
    const v = CV.vehicles[+card.dataset.i];
    card.querySelectorAll('[data-f]').forEach(el => v[el.dataset.f] = el.value);
  });
}
function addVehicleRow() {
  syncVehicles();
  CV.vehicles.push({ id: null, plate: '', typeId: '', machineId: '', color: '', wa: '', last: null });
  renderVehicles();
  const i = CV.vehicles.length - 1;
  $('v' + i + 'plate').focus();
}
function removeNewVehicle(i) { syncVehicles(); CV.vehicles.splice(i, 1); renderVehicles(); }
function collectCustomer(noCheck) {
  syncVehicles();
  const p = { id: CV.id, name: $('ccName').value.trim(), phone: $('ccPhone').value.trim(),
    vehicles: CV.vehicles.map(v => ({ id: v.id, plate: String(v.plate).trim().toUpperCase(), typeId: String(v.typeId), machineId: String(v.machineId),
      color: String(v.color).trim(), wa: v.wa || '' })) };
  if (!noCheck) {
    if (!p.name) throw new Error('Enter the customer name.');
    p.vehicles.forEach((v, i) => {
      if (!v.plate || !v.typeId || !v.machineId) throw new Error(`Fill in plate, vehicle type and machine for ${v.id ? v.plate || 'vehicle #' + v.id : 'the new vehicle'}.`);
    });
  }
  return p;
}
function custDirty() { try { return JSON.stringify(collectCustomer(true)) !== CV.orig; } catch (e) { return true; } }
async function updateCustomer(p) {
  const d = await readTabs([T.cust, T.veh, T.tx]);
  const cust = d[T.cust], veh = d[T.veh], tx = d[T.tx];
  const c = cust.rows.find(x => same(x.ID, p.id));
  if (!c) throw new Error('Customer #' + p.id + ' not found in the sheet');
  const writes = [], fmts = [], hasWA = veh.headers.includes('WA Opt-in');
  if (String(c.Name) !== p.name) writes.push(cellW(cust, c._row, 'Name', txt(p.name)));
  if (String(c.Phone) !== p.phone) writes.push(cellW(cust, c._row, 'Phone', txt(p.phone)));
  p.vehicles.forEach(v => {
    if (!v.id) {
      newVehicleWrites(veh, cust, tx, p.id, { plate: v.plate, vehicleTypeId: v.typeId, machineTypeId: v.machineId, color: v.color, wa: hasWA ? v.wa : '' }, writes, fmts);
      return;
    }
    const r = veh.rows.find(x => same(x.ID, v.id));
    if (!r) throw new Error('Vehicle #' + v.id + ' not found in the sheet');
    if (String(r['License Plate']) !== v.plate) writes.push(cellW(veh, r._row, 'License Plate', txt(v.plate)));
    if (!same(r['Vehicle Type ID'], v.typeId)) writes.push(cellW(veh, r._row, 'Vehicle Type ID', Number(v.typeId)));
    if (!same(r['Machine Type ID'], v.machineId)) writes.push(cellW(veh, r._row, 'Machine Type ID', Number(v.machineId)));
    if (String(r['Vehicle Color']) !== v.color) writes.push(cellW(veh, r._row, 'Vehicle Color', txt(v.color)));
    if (hasWA && String(r['WA Opt-in'] || '') !== v.wa) writes.push(cellW(veh, r._row, 'WA Opt-in', v.wa));
  });
  if (writes.length) await api('/values:batchUpdate', { valueInputOption: 'USER_ENTERED', data: writes });
  if (fmts.length) await api(':batchUpdate', { requests: fmts });
  return writes.length;
}
async function saveCustomer() {
  let p; try { p = collectCustomer(); } catch (e) { return toast(e.message, true); }
  if (!custDirty()) return toast('No changes to save.');
  const digits = s => String(s).replace(/\D/g, '').replace(/^62/, '0');
  const dup = p.phone && D.customers.find(c => !same(c.id, p.id) && digits(c.phone) === digits(p.phone));
  if (dup && !confirm(`${dup.name} already uses the phone number ${dup.phone}. Save anyway?`)) return;
  $('btnSave').disabled = true; busy(true, 'Saving…');
  try {
    await call(updateCustomer, p);
    CV.saved = true;
    busy(true, 'Refreshing…');
    await load(true);
    openCustomer(p.id);
    toast('Customer saved ✓');
  } catch (e) {} finally { $('btnSave').disabled = false; busy(false); }
}
function leaveCustomer() {
  if (!canLeave()) return;
  leaving = true; busy(true, 'Loading…');
  let fromList = false;
  try { const u = new URL(document.referrer); fromList = u.origin === location.origin && u.pathname.endsWith('/customers.html'); } catch (e) {}
  if (fromList && history.length > 1) history.back(); else location.href = 'customers.html';
}

/* ================= settings (Settings tab: Key | Value | Description) ================= */
/* `fake: true` marks placeholders that must be replaced before invoices go to customers */
const SETTINGS = [
  { group: 'Shop', key: 'shop_name', label: 'Shop name', def: 'Scooter Jam' },
  { group: 'Shop', key: 'branch', label: 'Branch', def: 'SC Jakarta Timur' },
  { group: 'Shop', key: 'address', label: 'Address', def: 'Jl. Contoh Alamat No. 1, Jakarta Timur', fake: true, area: true },
  { group: 'Shop', key: 'phone', label: 'Phone', def: '0812-0000-0000', fake: true },
  { group: 'Shop', key: 'whatsapp', label: 'WhatsApp number for customers', def: '0812-0000-0000', fake: true,
    help: 'Printed on the invoice with a clickable link, for customers who have an issue after the service.' },
  { group: 'Shop', key: 'instagram', label: 'Instagram', def: '@scooterjamofficial' },
  { group: 'Payment', key: 'bank_name', label: 'Bank', def: 'BCA', help: 'Leave the account number empty to hide the transfer box.' },
  { group: 'Payment', key: 'bank_account', label: 'Account number', def: '0000000000', fake: true },
  { group: 'Payment', key: 'bank_holder', label: 'Account holder', def: 'Scooter Jam' },
  { group: 'Invoice', key: 'invoice_prefix', label: 'Invoice number prefix', def: 'INV/SJ-JT',
    help: 'Invoice number = prefix / year / month / transaction ID.' },
  { group: 'Invoice', key: 'invoice_language', label: 'Invoice language', def: 'id', options: [['id', 'Bahasa Indonesia'], ['en', 'English']] },
  { group: 'Invoice', key: 'invoice_note', label: 'Thank-you note', area: true,
    def: 'Terima kasih telah mempercayakan perawatan Vespa Anda kepada Scooter Jam.' },
  { group: 'Invoice', key: 'invoice_contact', label: 'Help line (printed before the WhatsApp number)', area: true,
    def: 'Ada kendala setelah servis? Hubungi kami via WhatsApp' },
];
function readSettings(raw) {
  const s = {}, stored = {};
  (raw || []).slice(1).forEach(r => { if (r && r[0] !== undefined && r[0] !== '') stored[String(r[0]).trim()] = r[1] == null ? '' : String(r[1]); });
  SETTINGS.forEach(d => s[d.key] = d.key in stored ? stored[d.key] : d.def);
  s._stored = stored;
  return s;
}
const placeholdersLeft = S => SETTINGS.filter(d => d.fake && (S[d.key] || '').trim() === d.def);
function invoiceNo(S, id, serial) {
  const d = serial == null ? new Date() : sDate(serial);
  const prefix = (S.invoice_prefix || 'INV').replace(/\/+$/, '');
  return `${prefix}/${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(id).padStart(4, '0')}`;
}

let SETV = null;
function openSettings() {
  const S = D.settings, groups = [...new Set(SETTINGS.map(d => d.group))];
  $('setForm').innerHTML = groups.map(g => `<div class="card${g === 'Invoice' ? ' wide' : ''}"><h2>${g}</h2>` + SETTINGS.filter(d => d.group === g).map(d => {
    const id = 'set_' + d.key, v = S[d.key] == null ? '' : S[d.key];
    const badge = d.fake && v.trim() === d.def ? '<span class="phbadge">placeholder</span>' : '';
    const input = d.options
      ? `<select id="${id}">${d.options.map(([k, l]) => `<option value="${k}"${k === v ? ' selected' : ''}>${l}</option>`).join('')}</select>`
      : d.area ? `<textarea id="${id}" rows="2">${esc(v)}</textarea>`
      : `<input id="${id}" value="${esc(v)}" autocomplete="off"${/phone|whatsapp|account/.test(d.key) ? ' inputmode="tel"' : ''}>`;
    return `<div class="field"><label for="${id}">${esc(d.label)}${badge}</label>${input}${d.help ? `<div class="help">${esc(d.help)}</div>` : ''}</div>`;
  }).join('') + '</div>').join('');
  SETV = { saved: false, orig: JSON.stringify(collectSettings()) };
  const ex = () => { $('setExample').textContent = invoiceNo({ invoice_prefix: $('set_invoice_prefix').value }, 13, todayS()); };
  $('set_invoice_prefix').addEventListener('input', ex); ex();
  if (!('Settings' in SHEET_IDS)) toast('The Settings tab will be added to your sheet when you save.');
}
function collectSettings() { const o = {}; SETTINGS.forEach(d => o[d.key] = ($('set_' + d.key).value || '').trim()); return o; }
function settingsDirty() { try { return JSON.stringify(collectSettings()) !== SETV.orig; } catch (e) { return false; } }
async function writeSettings(vals) {
  await loadSheetIds(true);
  if (!('Settings' in SHEET_IDS)) {
    await api(':batchUpdate', { requests: [{ addSheet: { properties: { title: 'Settings', gridProperties: { rowCount: 50, columnCount: 3, frozenRowCount: 1 } } } }] });
    await loadSheetIds(true);
  }
  const raw = (await fetchRaw(['Settings']))['Settings'] || [];
  const known = new Set(SETTINGS.map(d => d.key));
  const extra = raw.slice(1).filter(r => r && r[0] && !known.has(String(r[0]).trim())).map(r => [r[0], txt(r[1] == null ? '' : r[1]), r[2] || '']);
  const rows = [['Key', 'Value', 'Description'], ...SETTINGS.map(d => [d.key, txt(vals[d.key]), d.label]), ...extra];
  while (rows.length < raw.length) rows.push(['', '', '']);   // clear leftovers below
  await api('/values:batchUpdate', { valueInputOption: 'USER_ENTERED', data: [{ range: `${q('Settings')}!A1:C${rows.length}`, values: rows }] });
}
async function saveSettings() {
  const vals = collectSettings();
  if (!vals.shop_name) return toast('Enter the shop name.', true);
  if (!settingsDirty()) return toast('No changes to save.');
  $('btnSave').disabled = true; busy(true, 'Saving settings…');
  try {
    await call(writeSettings, vals);
    SETV.saved = true;
    busy(true, 'Refreshing…');
    await load();
    openSettings();
    toast('Settings saved ✓');
  } catch (e) {} finally { $('btnSave').disabled = false; busy(false); }
}

/* ================= invoice ================= */
const INV_LABELS = {
  id: { invoice: 'INVOICE', no: 'No.', date: 'Tanggal', billTo: 'Pelanggan', vehicle: 'Kendaraan', item: 'Item / Jasa', price: 'Harga',
    disc: 'Disk.', amount: 'Jumlah', subtotal: 'Subtotal', discount: 'Diskon', total: 'TOTAL', pay: 'Pembayaran via transfer', holder: 'a.n.',
    status: 'Status: Selesai', page: 'Halaman', of: 'dari', locale: 'id-ID', cont: 'lanjutan' },
  en: { invoice: 'INVOICE', no: 'No.', date: 'Date', billTo: 'Billed to', vehicle: 'Vehicle', item: 'Item / Service', price: 'Price',
    disc: 'Disc.', amount: 'Amount', subtotal: 'Subtotal', discount: 'Discount', total: 'TOTAL', pay: 'Pay by bank transfer', holder: 'name:',
    status: 'Status: Completed', page: 'Page', of: 'of', locale: 'en-GB', cont: 'continued' },
};
function invoiceData(id) {
  const t = DB[T.tx].rows.find(x => same(x.ID, id));
  if (!t) return null;
  const st = String(t.Status), status = st === 'Completed' || st === 'Void' ? st : 'Open';
  const v = D.vehicles.find(x => same(x.id, t['Customer Vehicle ID'])) || {};
  const c = D.customers.find(x => same(x.id, v.customerId)) || {};
  const nameOf = (arr, k) => (arr.find(x => same(x.id, k)) || {}).name || '';
  const lines = DB[T.svc].rows.filter(s => same(s['Transaction ID'], id)).map(s => ({
    item: (D.allServiceTypes.find(x => same(x.id, s['Service Type ID'])) || {}).item || '(unknown item)',
    price: num(s.Price), disc: lineDisc(s), amount: lineAfter(s) }));
  const date = toSerial(t['Transaction Date']);
  const subtotal = lines.reduce((a, l) => a + l.price, 0), total = lines.reduce((a, l) => a + l.amount, 0);
  return { id: t.ID, status, date, number: invoiceNo(D.settings, t.ID, date), lines, subtotal, total, discount: subtotal - total,
    customer: { name: c.name || '', phone: c.phone || '' },
    vehicle: { plate: v.plate || '', type: v.type || nameOf(D.vehicleTypes, v.typeId), machine: v.machine || nameOf(D.machineTypes, v.machineId), color: v.color || '' } };
}
const invFileName = inv => 'Invoice ' + inv.number.replace(/[\/\\:*?"<>|]+/g, '-') + '.pdf';

/* draws the A5 invoice with jsPDF; returns the jsPDF document */
function buildInvoicePdf(inv, S) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: 'mm', format: 'a5', compress: true });
  const fonts = window.SJ_FONTS || [];
  fonts.forEach(f => { doc.addFileToVFS(f.file, f.data); doc.addFont(f.file, f.family, f.style); });
  const font = (fam, st) => fonts.length ? doc.setFont(fam, st) : doc.setFont('helvetica', /bold|semi/.test(st) ? 'bold' : 'normal');
  const L = INV_LABELS[S.invoice_language === 'en' ? 'en' : 'id'];
  const BLUE = [21, 55, 184], BLUE_D = [12, 37, 128], YEL = [255, 212, 0], INK = [14, 26, 69], MUTED = [90, 100, 135],
    LINE = [217, 224, 243], SOFT = [242, 245, 252], PALE = [201, 211, 246], GREEN = [14, 107, 58];
  const W = 148, H = 210, M = 10, R = W - M;
  const money = n => 'Rp' + Math.round(n).toLocaleString('id-ID');
  const dateTxt = inv.date == null ? '' : sDate(inv.date).toLocaleDateString(L.locale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const color = c => doc.setTextColor(c[0], c[1], c[2]);
  const shop = (S.shop_name || 'Scooter Jam').toUpperCase();

  /* --- big header on page 1 --- */
  doc.setFillColor(...BLUE); doc.rect(0, 0, W, 38, 'F');
  doc.setFillColor(...YEL); doc.rect(0, 38, W, 1.6, 'F');
  doc.setFillColor(...BLUE_D); doc.setDrawColor(255, 255, 255); doc.setLineWidth(0.6); doc.circle(M + 7, 13, 7, 'FD');
  font('BarlowCondensed', 'bolditalic'); doc.setFontSize(13);
  const sw = doc.getTextWidth('S'), jw = doc.getTextWidth('J'), bx = M + 7 - (sw + jw) / 2;
  color([255, 255, 255]); doc.text('S', bx, 15.3); color(YEL); doc.text('J', bx + sw, 15.3);
  color([255, 255, 255]); doc.setFontSize(19); doc.text(shop, M + 17, 13.2);
  font('Barlow', 'semibold'); doc.setFontSize(7); color(YEL);
  doc.text((S.branch || '').toUpperCase(), M + 17, 17.6, { charSpace: 0.35 });
  font('Barlow', 'normal'); doc.setFontSize(6.8); color(PALE);
  let hy = 24;
  doc.splitTextToSize(S.address || '', 74).slice(0, 2).forEach(l => { doc.text(l, M, hy); hy += 3.2; });
  const contact = [S.phone && 'Telp ' + S.phone, S.whatsapp && 'WA ' + S.whatsapp, S.instagram].filter(Boolean).join('  ·  ');
  if (contact) doc.text(contact, M, hy);
  font('BarlowCondensed', 'bolditalic'); doc.setFontSize(24); color(YEL); doc.text(L.invoice, R, 14, { align: 'right' });
  font('Barlow', 'semibold'); doc.setFontSize(7.5); color([255, 255, 255]); doc.text(inv.number, R, 20, { align: 'right' });
  font('Barlow', 'normal'); doc.setFontSize(7); color(PALE);
  doc.text(`${L.date}: ${dateTxt}`, R, 24.5, { align: 'right' });
  doc.text(L.status, R, 28.5, { align: 'right' });

  /* --- customer + vehicle boxes --- */
  let y = 45;
  const bw = (W - 2 * M - 4) / 2;
  const box = (x, title, main, subs) => {
    doc.setFillColor(...SOFT); doc.roundedRect(x, y, bw, 21, 2, 2, 'F');
    font('Barlow', 'semibold'); doc.setFontSize(6.3); color(MUTED); doc.text(title.toUpperCase(), x + 3.5, y + 4.8, { charSpace: 0.3 });
    font('Barlow', 'bold'); doc.setFontSize(9.5); color(INK); doc.text(doc.splitTextToSize(main || '—', bw - 7)[0], x + 3.5, y + 10);
    font('Barlow', 'normal'); doc.setFontSize(7.4); color(MUTED);
    subs.filter(Boolean).slice(0, 2).forEach((s, i) => doc.text(doc.splitTextToSize(s, bw - 7)[0], x + 3.5, y + 14.3 + i * 3.5));
  };
  box(M, L.billTo, inv.customer.name, [inv.customer.phone]);
  box(M + bw + 4, L.vehicle, inv.vehicle.plate, [[inv.vehicle.type, inv.vehicle.machine].filter(Boolean).join(' · '), inv.vehicle.color]);
  y += 27;

  /* --- item table (continues on new pages if long) --- */
  const cx = { no: M + 2.5, item: M + 9, price: M + 92, disc: M + 105, amt: R - 2.5 };
  const tableHead = () => {
    doc.setFillColor(...BLUE); doc.roundedRect(M, y, W - 2 * M, 7, 1.5, 1.5, 'F');
    font('Barlow', 'semibold'); doc.setFontSize(7); color([255, 255, 255]);
    doc.text('No', cx.no, y + 4.6); doc.text(L.item, cx.item, y + 4.6);
    doc.text(L.price, cx.price, y + 4.6, { align: 'right' }); doc.text(L.disc, cx.disc, y + 4.6, { align: 'right' });
    doc.text(L.amount, cx.amt, y + 4.6, { align: 'right' });
    y += 7;
  };
  const newPage = () => {
    doc.addPage('a5');
    doc.setFillColor(...BLUE); doc.rect(0, 0, W, 14, 'F'); doc.setFillColor(...YEL); doc.rect(0, 14, W, 1, 'F');
    font('BarlowCondensed', 'bolditalic'); doc.setFontSize(13); color([255, 255, 255]); doc.text(shop, M, 9.4);
    font('Barlow', 'semibold'); doc.setFontSize(7); color(YEL); doc.text(`${inv.number} (${L.cont})`, R, 9, { align: 'right' });
    y = 21; tableHead();
  };
  tableHead();
  const BOTTOM = H - 30;
  inv.lines.forEach((l, i) => {
    font('Barlow', 'normal'); doc.setFontSize(8);
    const wrap = doc.splitTextToSize(l.item, 60), rh = Math.max(7, wrap.length * 3.6 + 3.4);
    if (y + rh > BOTTOM) newPage();
    if (i % 2) { doc.setFillColor(...SOFT); doc.rect(M, y, W - 2 * M, rh, 'F'); }
    font('Barlow', 'normal'); doc.setFontSize(8); color(MUTED); doc.text(String(i + 1), cx.no, y + 4.6);
    color(INK); doc.text(wrap, cx.item, y + 4.6);
    doc.text(money(l.price), cx.price, y + 4.6, { align: 'right' });
    color(l.disc ? GREEN : MUTED); doc.text(l.disc ? Math.round(l.disc * 1000) / 10 + '%' : '–', cx.disc, y + 4.6, { align: 'right' });
    font('Barlow', 'semibold'); color(INK); doc.text(money(l.amount), cx.amt, y + 4.6, { align: 'right' });
    y += rh;
  });
  doc.setDrawColor(...LINE); doc.setLineWidth(0.3); doc.line(M, y, R, y);

  /* --- totals + payment box --- */
  const hasBank = (S.bank_account || '').trim() !== '';
  let tEnd = y;
  if (y + 30 > BOTTOM) { newPage(); tEnd = y; }
  y += 5;
  const tx = R - 58;
  font('Barlow', 'normal'); doc.setFontSize(8); color(MUTED);
  doc.text(L.subtotal, tx, y); color(INK); doc.text(money(inv.subtotal), R, y, { align: 'right' });
  if (inv.discount > 0.5) {
    y += 4.6; color(MUTED); doc.text(L.discount, tx, y); color(GREEN); doc.text('-' + money(inv.discount), R, y, { align: 'right' });
  }
  y += 3;
  doc.setFillColor(...BLUE); doc.roundedRect(tx - 3, y, R - tx + 3, 11, 2, 2, 'F');
  font('BarlowCondensed', 'bolditalic'); doc.setFontSize(11); color([255, 255, 255]); doc.text(L.total, tx, y + 7.2);
  doc.setFontSize(16); color(YEL); doc.text(money(inv.total), R - 3, y + 7.6, { align: 'right' });
  if (hasBank) {
    const by = tEnd + 4;
    doc.setDrawColor(...LINE); doc.setLineWidth(0.4); doc.roundedRect(M, by, 62, 17, 2, 2, 'S');
    font('Barlow', 'semibold'); doc.setFontSize(6.3); color(MUTED); doc.text(L.pay.toUpperCase(), M + 3.5, by + 4.6, { charSpace: 0.3 });
    font('Barlow', 'bold'); doc.setFontSize(9); color(INK); doc.text(`${S.bank_name || ''} ${S.bank_account}`.trim(), M + 3.5, by + 9.8);
    font('Barlow', 'normal'); doc.setFontSize(7.4); color(MUTED); if (S.bank_holder) doc.text(`${L.holder} ${S.bank_holder}`, M + 3.5, by + 14);
  }

  /* --- footer on every page: thanks, WhatsApp help line (clickable), page x of y --- */
  const pages = doc.getNumberOfPages(), wa = waLink(S.whatsapp);
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    const fy = H - 22;
    doc.setDrawColor(...LINE); doc.setLineWidth(0.3); doc.line(M, fy, R, fy);
    if (p === pages) {
      font('Barlow', 'normal'); doc.setFontSize(7.2); color(MUTED);
      doc.text(doc.splitTextToSize(S.invoice_note || '', W - 2 * M).slice(0, 2), W / 2, fy + 4.6, { align: 'center' });
      const help = (S.invoice_contact || '').trim(), num = S.whatsapp || '';
      if (help || num) {
        font('Barlow', 'semibold'); doc.setFontSize(7.8);
        const a = help ? help + ' ' : '', aw = doc.getTextWidth(a), nw = doc.getTextWidth(num), sx = W / 2 - (aw + nw) / 2;
        color(INK); doc.text(a, sx, fy + 12);
        color(BLUE); doc.text(num, sx + aw, fy + 12);
        if (wa) doc.link(sx + aw, fy + 12 - 3, nw, 4, { url: wa });
        doc.setDrawColor(...BLUE); doc.setLineWidth(0.2); doc.line(sx + aw, fy + 12.6, sx + aw + nw, fy + 12.6);
      }
    }
    font('Barlow', 'normal'); doc.setFontSize(6.3); color(MUTED);
    doc.text(S.instagram || '', M, H - 5);
    doc.text(`${L.page} ${p} ${L.of} ${pages}`, R, H - 5, { align: 'right' });
  }
  doc.setProperties({ title: `${L.invoice} ${inv.number}`, subject: `${S.shop_name} ${S.branch}`, author: S.shop_name, creator: 'Scooter Jam Admin' });
  return doc;
}

let INV = null;
function openInvoice(id) {
  const inv = invoiceData(id), S = D.settings;
  if (!inv) {
    $('vInv').innerHTML = `<div class="card notfound"><h2 style="justify-content:center">Transaction #${esc(id)} not found</h2>
      <a class="btn" href="transactions.html">Back to transactions</a></div>`;
    return;
  }
  $('invTitle').textContent = 'Invoice #' + inv.id;
  document.title = `Invoice #${inv.id} · Scooter Jam Admin`;
  $('btnEditTx').href = 'edit.html?id=' + encodeURIComponent(inv.id);
  if (inv.status !== 'Completed') {
    $('invActions').classList.add('hide');
    $('invWarn').innerHTML = `Invoices are made for <b>Completed</b> transactions. Transaction #${esc(inv.id)} is <b>${esc(inv.status)}</b>. <a href="edit.html?id=${encodeURIComponent(inv.id)}">Open the transaction</a> to complete it first.`;
    $('invWarn').classList.remove('hide');
    return;
  }
  if (!window.jspdf) { toast('The PDF tool did not load. Check the connection and reload the page.', true); return; }
  const left = placeholdersLeft(S);
  if (left.length) {
    $('invWarn').innerHTML = `Still using placeholder shop details (${left.map(d => esc(d.label)).join(', ')}). <a href="settings.html">Update them in Settings</a> before sending invoices to customers.`;
    $('invWarn').classList.remove('hide');
  }
  INV = { inv, doc: buildInvoicePdf(inv, S) };
  INV.blob = INV.doc.output('blob');
  INV.file = new File([INV.blob], invFileName(inv), { type: 'application/pdf' });
  const wa = waLink(inv.customer.phone);
  const msg = S.invoice_language === 'en'
    ? `Hi ${inv.customer.name}, here is your ${S.shop_name} service invoice ${inv.number} (${inv.vehicle.plate}). Total: ${rp(inv.total)}. Thank you!`
    : `Halo ${inv.customer.name}, berikut invoice servis ${S.shop_name} ${inv.number} (${inv.vehicle.plate}). Total: ${rp(inv.total)}. Terima kasih!`;
  $('btnWa').classList.toggle('hide', !wa);
  if (wa) $('btnWa').href = wa + '?text=' + encodeURIComponent(msg);
  INV.msg = msg;
  const canShareFile = !!(navigator.canShare && navigator.canShare({ files: [INV.file] }));
  $('btnShare').classList.toggle('hide', !canShareFile);
  /* laptop browsers show the real PDF; phones get a matching HTML preview */
  if (navigator.pdfViewerEnabled && innerWidth >= 700) {
    INV.url = URL.createObjectURL(INV.blob);
    $('invPreview').innerHTML = `<iframe title="Invoice preview" src="${INV.url}#view=FitH"></iframe>`;
  } else $('invPreview').innerHTML = invoiceHtml(inv, S);
}
function invoiceHtml(inv, S) {
  const L = INV_LABELS[S.invoice_language === 'en' ? 'en' : 'id'];
  const d = inv.date == null ? '' : sDate(inv.date).toLocaleDateString(L.locale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  return `<div class="paper"><div class="ph"><div><b>${esc(S.shop_name)}</b><small>${esc(S.branch)}</small></div>
      <div class="r"><b>${L.invoice}</b><small>${esc(inv.number)}<br>${esc(d)}</small></div></div>
    <div class="pb"><div class="two"><div><small>${L.billTo}</small><b>${esc(inv.customer.name) || '—'}</b><br>${esc(inv.customer.phone)}</div>
      <div><small>${L.vehicle}</small><b>${esc(inv.vehicle.plate) || '—'}</b><br>${esc([inv.vehicle.type, inv.vehicle.machine].filter(Boolean).join(' · '))}</div></div>
    ${inv.lines.map(l => `<div class="row"><span>${esc(l.item)}</span><span>${l.disc ? `<s>${rp(l.price)}</s>` : ''}<b>${rp(l.amount)}</b></span></div>`).join('')}
    <div class="tot"><span>${L.total}</span><b>${rp(inv.total)}</b></div></div>
    <div class="foot">${esc(S.invoice_contact)} <b>${esc(S.whatsapp)}</b></div></div>`;
}
function downloadInvoice() { if (INV) { INV.doc.save(invFileName(INV.inv)); toast('PDF downloaded: ' + invFileName(INV.inv)); } }
async function shareInvoice() {
  if (!INV) return;
  try { await navigator.share({ files: [INV.file], title: INV.inv.number, text: INV.msg }); }
  catch (e) { if (e && e.name !== 'AbortError') { toast('Sharing did not work here, so the PDF was downloaded instead.', true); downloadInvoice(); } }
}
function leaveInvoice() {
  leaving = true; busy(true, 'Loading…');
  let back = false;
  try { back = new URL(document.referrer).origin === location.origin; } catch (e) {}
  if (back && history.length > 1) history.back();
  else location.href = INV ? 'edit.html?id=' + encodeURIComponent(INV.inv.id) : 'transactions.html';
}

/* ================= boot ================= */
const PAGE_MODE = { dashboard: 'dash', new: 'new', edit: 'edit', open: 'open', transactions: 'list', customers: 'customers', customer: 'customer', invoice: 'invoice', settings: 'settings' };
async function boot() {
  const page = document.body.dataset.page;
  initAuth();
  const f = sessionStorage.getItem('sj_flash');
  if (f) { sessionStorage.removeItem('sj_flash'); setTimeout(() => toast(f), 250); }
  if (page === 'index') return bootIndex();
  if (!SID || !token || Date.now() > tokenExp) {
    const here = location.pathname.split('/').pop() + location.search;
    return location.replace('index.html?next=' + encodeURIComponent(here));
  }
  mode = PAGE_MODE[page];
  try { const c = JSON.parse(sessionStorage.getItem('sj_ids') || 'null'); if (c) $('sheetName').textContent = c.title; } catch (e) {}
  if (page === 'dashboard') initDash();
  if (page === 'transactions') initList();
  if (page === 'customers') initCustomers();
  if (page === 'new' || page === 'edit') initForm(page);
  busy(true, page === 'edit' ? 'Opening transaction…' : page === 'customer' ? 'Opening customer…' : page === 'invoice' ? 'Preparing invoice…' : 'Loading data from the sheet…');
  try {
    $('sheetName').textContent = await loadSheetIds(page === 'invoice' || page === 'settings');
    await load();
    if (page === 'new') restoreDraft();
    if (page === 'edit') await openTx(new URLSearchParams(location.search).get('id'));
    if (page === 'customer') openCustomer(new URLSearchParams(location.search).get('id'));
    if (page === 'invoice') openInvoice(new URLSearchParams(location.search).get('id'));
    if (page === 'settings') openSettings();
    renderLinesIfForm();
  } catch (e) {
    if (!e.auth) toast(e.message || String(e), true);
  } finally { busy(false); }
}
function initForm(page) {
  $('newStatus').addEventListener('click', e => { const b = e.target.closest('button'); if (b) segSet('newStatus', b.dataset.v); });
  if (page === 'new') {
    $('txDate').value = today();
    window.addEventListener('pagehide', saveDraft);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveDraft(); });
  }
  renderLines();
}
function renderLinesIfForm() { if ($('lines')) renderLines(); }
/* a half-filled New form is kept as a draft while you visit other pages */
function saveDraft() {
  if (mode !== 'new' || !D) return;
  const f = snapshotForm();
  const empty = !f.lines.length && !f.custSearch && !f.cName && !f.vPlate && !f.custNew;
  try { if (empty) sessionStorage.removeItem('sj_draft_new'); else sessionStorage.setItem('sj_draft_new', JSON.stringify(f)); } catch (e) {}
}
function restoreDraft() {
  let f = null; try { f = JSON.parse(sessionStorage.getItem('sj_draft_new') || 'null'); } catch (e) {}
  if (!f) return resetNew();
  restoreForm(f);
  renderLines();
  toast('Your unsaved transaction was restored.');
}
boot();
