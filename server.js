'use strict';
// AH margin monitor for WoW Forever. No dependencies: run with `node server.js`.
// Prices: Umbral Market public API (https://umbralmarket.com/forever), refreshed about hourly.
const http = require('http');
const net = require('net');
const fs = require('fs');
const path = require('path');
const os = require('os');

const API = 'https://umbralmarket.com/api/forever/v1';
const UA = 'ah-margin-monitor/0.1 (personal hobby tool)';
const DIR = __dirname;
// One profile (realm and faction) keeps its settings and data in its own folder; gateway.js runs one server per profile.
// Without gateway.js the app still works on its own, with everything in this folder.
const HOME = process.env.AUCTIONEER_HOME || DIR;
const DATA = path.join(HOME, 'data');
const CFG_FILE = path.join(HOME, 'config.json');
fs.mkdirSync(DATA, { recursive: true });

const DEFAULTS = {
  port: 8787,
  pollMinutes: 15,
  regions: ['eu', 'us'],
  home: { region: 'eu', set: 'B' },
  buy: 'horde',
  sell: 'neutral',
  // Share of the sale price the auction house keeps. Assumed classic values; edit if the game differs.
  cuts: { alliance: 0.05, horde: 0.05, neutral: 0.15 },
  watch: [{ id: 12360, name: 'Arcanite Bar' }],
  favorites: [],
  tags: {}, // watched item id: one of TAGS
};
const TAGS = ['winner', 'fast', 'slow', 'stop', 'experimental', 'guide'];
let cfg = { ...DEFAULTS };
const readCfg = (f) => ({ ...DEFAULTS, ...JSON.parse(fs.readFileSync(f, 'utf8')) });
try { cfg = readCfg(CFG_FILE); } catch (e) {
  if (e.code !== 'ENOENT') { // there, but not readable: never save the defaults over it
    try { cfg = readCfg(CFG_FILE + '.bak'); fs.copyFileSync(CFG_FILE, CFG_FILE + '.broken'); console.error('[settings] config.json is damaged (kept as config.json.broken); using the copy of the last good one'); }
    catch { console.error(`[settings] ${CFG_FILE} is damaged and there is no good copy. Repair it or put a backup back; nothing was changed.`); process.exit(1); }
  } // else the first run
}
cfg.cuts = { ...cfg.cuts, vendor: 0 }; // sell_house 'vendor' = sold to a vendor: no cut, and not an auction in the sales figures
// Open pages ask /api/version every few seconds and load again only what changed. BOOT keeps the counters unique across restarts.
const BOOT = Date.now().toString(36);
let cfgRev = 0, tradesRev = 0;
// Written to a new file and then moved into place, so a crash in between leaves the old settings; a second copy is kept beside it.
const saveCfg = () => {
  cfgRev++;
  const fd = fs.openSync(CFG_FILE + '.new', 'w', 0o600);
  try { fs.writeFileSync(fd, JSON.stringify(cfg, null, 2)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(CFG_FILE + '.new', CFG_FILE); fs.copyFileSync(CFG_FILE, CFG_FILE + '.bak');
};
saveCfg();

// ---------- database (data/prices.db) ----------
// Every request to another server gives up after a while; one that hangs would stop all collecting.
const fetchFor = (seconds, url, o) => fetch(url, { ...o, signal: AbortSignal.timeout(seconds * 1000) });
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(path.join(DATA, 'prices.db'));
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS scans(id INTEGER PRIMARY KEY, region TEXT, realm TEXT, faction TEXT, scanned INTEGER,
  UNIQUE(region, realm, faction, scanned));
CREATE TABLE IF NOT EXISTS prices(scan_id INTEGER, item_id INTEGER, minp INTEGER, mkt INTEGER, qty INTEGER, n INTEGER,
  PRIMARY KEY(scan_id, item_id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS items(id INTEGER PRIMARY KEY, name TEXT);
CREATE TABLE IF NOT EXISTS watch_log(t INTEGER, item_id INTEGER, region TEXT, realm TEXT, buy_faction TEXT, sell_faction TEXT,
  buy_min INTEGER, buy_qty INTEGER, sell_min INTEGER, sell_qty INTEGER, net INTEGER, margin REAL,
  buy_scanned INTEGER, sell_scanned INTEGER);
CREATE INDEX IF NOT EXISTS watch_log_item ON watch_log(item_id, region, realm, t);`);
// A placeholder must never be kept as an item's name: the name goes by the item's id, whatever the page sends.
const noName = (n) => !n || /^(item( \d+)?|\d+|loading…)$/i.test(String(n).trim());
const savedName = (id) => db.prepare('SELECT name FROM items WHERE id = ?').get(id)?.name || null;
async function itemName(id, given) {
  return savedName(id) || (await itemInfo(id, cfg.home.region).catch(() => null))?.item?.name || (noName(given) ? `Item ${id}` : String(given));
}
if (cfg.watch.some((w) => noName(w.name) && savedName(w.id))) { // put right what was saved without a name
  cfg.watch = cfg.watch.map((w) => (noName(w.name) ? { ...w, name: savedName(w.id) || w.name } : w)); saveCfg();
}
const KEEP_DAYS = cfg.keepDays || 45; // hourly full-house scans older than this are dropped

// Store the full latest scan of both houses of the home realm (once per new scan).
async function collectHome() {
  const { region, set } = cfg.home;
  for (const faction of [cfg.buy, cfg.sell]) {
    const h = await houseItems(region, set, faction);
    const scanned = h.scanned || h.ts;
    const r = db.prepare('INSERT OR IGNORE INTO scans(region, realm, faction, scanned) VALUES(?,?,?,?)').run(region, set, faction, scanned);
    if (!r.changes) continue;
    const insP = db.prepare('INSERT OR IGNORE INTO prices VALUES(?,?,?,?,?,?)');
    const insI = db.prepare('INSERT OR REPLACE INTO items VALUES(?,?)');
    db.exec('BEGIN');
    for (const it of h.items.values()) {
      insP.run(r.lastInsertRowid, it.id, it.minp, it.mkt, it.qty, it.n);
      insI.run(it.id, it.name);
    }
    db.exec('COMMIT');
    console.log(`[db] stored ${h.items.size} prices: ${region.toUpperCase()} ${set} ${faction}, scan ${new Date(scanned * 1000).toLocaleTimeString()}`);
  }
  const old = Math.floor(Date.now() / 1000) - KEEP_DAYS * 86400;
  db.prepare('DELETE FROM prices WHERE scan_id IN (SELECT id FROM scans WHERE scanned < ?)').run(old);
  db.prepare('DELETE FROM scans WHERE scanned < ?').run(old);
}

// From our own hourly scans: in how many of them was each item profitable?
function hourlyStats({ region, set, buy, sell, cut, minMargin, hours }) {
  const since = Math.floor(Date.now() / 1000) - hours * 3600;
  const pair = `FROM scans sb JOIN scans ss ON ss.region = sb.region AND ss.realm = sb.realm AND ss.faction = ?
      AND ABS(ss.scanned - sb.scanned) < 1800
    WHERE sb.region = ? AND sb.realm = ? AND sb.faction = ? AND sb.scanned >= ?`;
  const pairs = db.prepare(`SELECT COUNT(*) c ${pair}`).get(sell, region, set, buy, since).c;
  const rows = db.prepare(`SELECT b.item_id id, COUNT(*) both,
      SUM(CASE WHEN s.minp * (1 - ?) - b.minp >= ? * b.minp THEN 1 ELSE 0 END) good
    FROM scans sb JOIN scans ss ON ss.region = sb.region AND ss.realm = sb.realm AND ss.faction = ?
      AND ABS(ss.scanned - sb.scanned) < 1800
    JOIN prices b ON b.scan_id = sb.id JOIN prices s ON s.scan_id = ss.id AND s.item_id = b.item_id
    WHERE sb.region = ? AND sb.realm = ? AND sb.faction = ? AND sb.scanned >= ?
    GROUP BY b.item_id`).all(cut, minMargin, sell, region, set, buy, since);
  return { pairs, byId: new Map(rows.map((r) => [r.id, r])) };
}

// ---------- price service ----------
const cache = new Map();
function cached(key, ttlMs, fn) {
  const e = cache.get(key);
  if (e && Date.now() - e.t < ttlMs) return e.p;
  const p = fn();
  cache.set(key, { t: Date.now(), p });
  p.catch(() => { if (cache.get(key)?.p === p) cache.delete(key); });
  return p;
}
async function api(p) {
  const r = await fetchFor(60, API + p, { headers: { 'User-Agent': UA } });
  if (!r.ok) throw new Error(`price API answered ${r.status} for ${p}`);
  return r.json();
}
// Which house has which number hardly changes: while the price service does not answer, the last answer is used, so Blizzard's
// feed is still collected and the page still opens.
const houses = (region) => cached(`houses:${region}`, 5 * 60e3, async () => {
  const f = path.join(DATA, `houses-${region}.json`);
  try {
    const j = await api(`/houses?region=${region}`);
    if (!j.sets?.length) throw new Error('the price service sent an empty list of houses');
    fs.writeFileSync(f + '.new', JSON.stringify(j)); fs.renameSync(f + '.new', f);
    return j;
  } catch (e) {
    let j; try { j = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { throw e; }
    lastPollError = `price service: ${e.message}`; console.error(`[prices] ${e.message}: using the last list of houses`);
    return j;
  }
});

async function setInfo(region, set) {
  const s = (await houses(region)).sets.find((x) => x.set === set);
  if (!s) throw new Error(`unknown realm type ${set} in ${region}`);
  return s;
}

// Whole latest scan of one house. Refetched only when the house has a new scan.
async function houseItems(region, set, faction) {
  const s = await setInfo(region, set);
  const stamp = (s.scanned && s.scanned[faction]) || 0;
  const key = `items:${region}:${set}:${faction}`;
  const e = cache.get(key);
  if (e && e.stamp === stamp) return e.p;
  const p = api(`/items?region=${region}&set=${set}&faction=${faction}`).then((j) => {
    const ix = Object.fromEntries(j.fields.map((n, i) => [n, i]));
    const items = new Map();
    for (const r of j.rows) {
      if (r[ix.bkey]) continue; // random-suffix variants have no bulk history; skip them
      const id = r[ix.id];
      if (items.has(id)) continue;
      items.set(id, {
        id, name: r[ix.name], q: r[ix.q], minp: r[ix.minp], mkt: r[ix.mkt], med: r[ix.med],
        qty: r[ix.qty], n: r[ix.n], spd: r[ix.sold_per_day], avgSale: r[ix.avg_sale],
      });
    }
    return { house: j.house, ts: j.ts, scanned: j.scanned, items };
  });
  cache.set(key, { stamp, p, t: Date.now() });
  p.catch(() => { if (cache.get(key)?.p === p) cache.delete(key); });
  return p;
}

// ---------- current prices from the game ----------
// The WoWF Auction Log addon can look up the lowest prices of the watched and listed items at an auction house; its text
// is pasted into the page. Such a price stands in for the hourly scan's price until that house has a newer scan. It is
// kept in its own table and never written to the price history or used for sales tracking.
db.exec(`CREATE TABLE IF NOT EXISTS live_prices(region TEXT, realm TEXT, faction TEXT, item_id INTEGER, price INTEGER, qty INTEGER, t INTEGER,
  PRIMARY KEY(region, realm, faction, item_id)) WITHOUT ROWID`);
// Those newer than the given scan: item id -> { price, qty, t }. price 0 = nothing listed with a buyout.
const livePrices = (region, set, faction, scanned) => new Map(db.prepare('SELECT item_id, price, qty, t FROM live_prices WHERE region = ? AND realm = ? AND faction = ? AND t > ?')
  .all(region, set, faction, scanned || 0).map((r) => [r.item_id, r]));
// A house's scan with those prices put over it. Returns a copy: the cached scan is what goes into the history.
// other: the scan of the other house, for the name and figures of an item that this scan does not have.
function withLive(H, region, set, faction, other) {
  const L = livePrices(region, set, faction, H.scanned || H.ts);
  if (!L.size) return H;
  const items = new Map(H.items);
  for (const [id, l] of L) {
    const own = H.items.get(id), base = own || (other ? other.items.get(id) : { id });
    if (!l.price) items.delete(id);
    else if (base) items.set(id, { ...base, minp: l.price, qty: l.qty, n: own?.n ?? 1, med: own?.med, mkt: own?.mkt ?? l.price, live: l.t });
  }
  return { ...H, items };
}
const nowItems = async (region, set, faction) => withLive(await houseItems(region, set, faction), region, set, faction);
// WFP1;<character>;<house>;<time>;<id>:<price>:<number listed>;...;END<count>   No price: the game gave no answer for it.
function parseLive(text) {
  const m = /^WFP1;([^;]+);(horde|alliance|neutral);(\d{9,11});(.*);END(\d+)$/.exec(String(text || '').replace(/[\r\n]+/g, '').trim());
  if (!m) return { error: 'That is not a complete price scan from the addon. Press Scan prices in game and copy it again.' };
  const rows = m[4].split(';').map((p) => /^(\d{1,9}):(\d{0,12}):(\d{0,9})$/.exec(p)).filter(Boolean).map((r) => ({ id: +r[1], price: r[2] === '' ? null : +r[2], qty: +r[3] }));
  if (!rows.length || rows.length !== +m[5] || rows.length > 2000) return { error: 'The price scan is damaged. Copy it again from the addon.' };
  const t = +m[3], now = Math.floor(Date.now() / 1000);
  if (t > now + 600) return { error: 'The time in this price scan is in the future, so it was not used.' };
  if (t < now - 86400) return { error: 'This price scan is more than a day old, so it was not used.' };
  return { house: m[2], t: Math.min(t, now), rows };
}
async function saveLive(text) {
  const p = parseLive(text);
  if (p.error) return p;
  const { region, set } = cfg.home, got = p.rows.filter((r) => r.price != null), ids = new Set(p.rows.map((r) => r.id));
  const s = await setInfo(region, set), scanned = (s.scanned && s.scanned[p.house]) || null;
  // an older scan pasted late never replaces a newer price
  const ins = db.prepare(`INSERT INTO live_prices VALUES(?,?,?,?,?,?,?) ON CONFLICT DO UPDATE SET price = excluded.price, qty = excluded.qty, t = excluded.t WHERE excluded.t >= t`);
  db.prepare('DELETE FROM live_prices WHERE t < ?').run(Math.floor(Date.now() / 1000) - 2 * 86400);
  for (const r of got) ins.run(region, set, p.house, r.id, r.price, r.qty, p.t);
  return { house: p.house, t: p.t, n: got.length, none: got.filter((r) => !r.price).length, noAnswer: p.rows.length - got.length, scanned, used: !scanned || p.t > scanned,
    inUse: p.house === cfg.buy || p.house === cfg.sell, missing: cfg.watch.filter((w) => !ids.has(w.id)).map((w) => w.name) };
}

// Daily history of every item in one house (up to 90 days).
const houseHistory = (region, houseId) =>
  cached(`hist:${region}:${houseId}`, 60 * 60e3, () => api(`/history?region=${region}&house=${houseId}`));

const median = (a) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

// ---------- Blizzard feed (individual auctions) ----------
// Credentials live only in data/blizzard.json and are sent only to Blizzard. They are never returned by this server.
const BZ_FILE = path.join(DATA, 'blizzard.json');
const BZ_PROBE = path.join(DATA, 'blizzard-probe.json');
const RULESET = { pvp: 1, normal: 2, rp: 3, rppvp: 15 }; // unofficial ids, confirmed by the probe
let bz = null, bzTok = null, bzProbe = null;
try { bz = JSON.parse(fs.readFileSync(BZ_FILE, 'utf8')); } catch { /* not set up */ }
try { bzProbe = JSON.parse(fs.readFileSync(BZ_PROBE, 'utf8')); } catch { /* never probed */ }

async function bzToken() {
  if (!bz) throw new Error('Blizzard credentials are not set');
  if (bzTok && bzTok.exp > Date.now() + 60e3) return bzTok.t;
  const r = await fetchFor(20, 'https://oauth.battle.net/token', {
    method: 'POST',
    headers: { Authorization: 'Basic ' + Buffer.from(`${bz.id}:${bz.secret}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
  });
  if (!r.ok) throw new Error(`Blizzard sign-in failed (${r.status}): check the client ID and secret`);
  const j = await r.json();
  bzTok = { t: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
  return bzTok.t;
}
async function bzGet(region, p) {
  const t = await bzToken();
  const r = await fetchFor(120, `https://${region}.api.blizzard.com${p}?namespace=dynamic-forever-${region}&locale=en_US`, { headers: { Authorization: 'Bearer ' + t } });
  if (!r.ok) throw new Error(`Blizzard answered ${r.status} for ${p}`);
  return { json: await r.json(), lastModified: r.headers.get('last-modified') };
}
// Try each step of the feed for the home realm and record what comes back.
async function probeBlizzard() {
  const { region, set } = cfg.home;
  const s = await setInfo(region, set);
  const rs = RULESET[s.ruleset];
  const out = { at: Date.now(), region, set, ruleset: rs, steps: [] };
  const step = async (name, fn) => {
    try { out.steps.push({ name, ok: true, ...(await fn()) }); return true; } catch (e) { out.steps.push({ name, ok: false, error: e.message }); return false; }
  };
  const tally = (list, f) => { const c = {}; for (const a of list) { const k = String(f(a)); c[k] = (c[k] || 0) + 1; } return c; };
  if (await step('sign in', async () => { await bzToken(); return {}; })) {
    await step('ruleset index', async () => ({ data: (await bzGet(region, '/data/wow/ruleset/index')).json }));
    await step('auction house index', async () => ({ data: (await bzGet(region, `/data/wow/ruleset/${rs}/auctions/index`)).json }));
    for (const f of [cfg.buy, cfg.sell]) {
      await step(`auctions: ${f} house ${s.houses[f]}`, async () => {
        const r = await bzGet(region, `/data/wow/ruleset/${rs}/auctions/${s.houses[f]}`);
        const a = r.json.auctions || [];
        return { lastModified: r.lastModified, topKeys: Object.keys(r.json), count: a.length, sample: a.slice(0, 3), timeLeft: tally(a, (x) => x.time_left), stacks: a.filter((x) => x.quantity > 1).length };
      });
      await step(`commodities: ${f} house ${s.houses[f]}`, async () => {
        const r = await bzGet(region, `/data/wow/ruleset/${rs}/auctions/${s.houses[f]}/commodities`);
        const a = r.json.auctions || [];
        return { lastModified: r.lastModified, topKeys: Object.keys(r.json), count: a.length, sample: a.slice(0, 3), timeLeft: tally(a, (x) => x.time_left) };
      });
    }
  }
  bzProbe = out;
  fs.writeFileSync(BZ_PROBE, JSON.stringify(out, null, 2));
  console.log('[blizzard] probe: ' + out.steps.map((x) => `${x.name} ${x.ok ? 'ok' + (x.count != null ? ' (' + x.count + ')' : '') : 'FAILED ' + x.error}`).join('; '));
  return out;
}
// --- order-book tracker for the sell house of the home realm ---
// bz_live holds the auctions listed at the latest scan. Each new scan is compared with it and every auction
// that left is filed as sold, cancelled or expired in bz_flow (per item, per scan).
db.exec(`CREATE TABLE IF NOT EXISTS bz_live(hk TEXT, id INTEGER, item_id INTEGER, variant TEXT, kind INTEGER, price INTEGER, qty INTEGER,
  tl INTEGER, first_seen INTEGER, PRIMARY KEY(hk, id)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS bz_live_item ON bz_live(hk, item_id);
CREATE TABLE IF NOT EXISTS bz_scans(hk TEXT, scan INTEGER, gap INTEGER, auctions INTEGER, classified INTEGER, PRIMARY KEY(hk, scan)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS bz_flow(hk TEXT, scan INTEGER, item_id INTEGER, sold INTEGER, sold_value INTEGER, cancelled INTEGER,
  expired INTEGER, added INTEGER, PRIMARY KEY(hk, scan, item_id)) WITHOUT ROWID;`);
// m1: the scan in which an auction first had 2 hours or less to go. rule: how sales were told from auctions that ran out in that scan;
// 2 (since 2026-12-29) also sees sales of 2-hour auctions. Scans from before have no rule: they counted all of those as run out.
for (const [t, c] of [['bz_live', 'm1'], ['bz_scans', 'rule']]) if (!db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?').get(t, c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} INTEGER`);
const TL = { SHORT: 0, MEDIUM: 1, LONG: 2, VERY_LONG: 3 }; // under 30 min, 30 min-2 h, 2-12 h, over 12 h

async function homeHk(faction = cfg.sell, region = cfg.home.region, set = cfg.home.set) {
  const s = await setInfo(region, set);
  return { hk: `${region}:${RULESET[s.ruleset]}:${s.houses[faction]}`, rs: RULESET[s.ruleset], house: s.houses[faction] };
}

// Has Blizzard published a scan newer than the one we stored for this house?
async function bzChanged(faction) {
  if (!bz) return false;
  const { hk, rs, house } = await homeHk(faction);
  const last = db.prepare('SELECT MAX(scan) m FROM bz_scans WHERE hk = ?').get(hk).m;
  if (!last) return true;
  const region = cfg.home.region;
  const r = await fetchFor(30, `https://${region}.api.blizzard.com/data/wow/ruleset/${rs}/auctions/${house}?namespace=dynamic-forever-${region}&locale=en_US`,
    { headers: { Authorization: 'Bearer ' + (await bzToken()), 'If-Modified-Since': new Date(last * 1000).toUTCString() } });
  try { await r.body?.cancel(); } catch { /* nothing to cancel */ }
  return r.status === 200;
}
// A whole house is a few hundred thousand auctions and takes a lot of memory, so the profiles take turns.
const LOCK = path.join(DIR, 'profiles', '.collecting');
async function inTurn(fn) {
  if (!process.env.AUCTIONEER_HOME) return fn();
  for (let i = 0; ; i++) {
    try { fs.closeSync(fs.openSync(LOCK, 'wx')); break; } catch (e) { if (e.code !== 'EEXIST') throw e; }
    try { if (Date.now() - fs.statSync(LOCK).mtimeMs > 3 * 60e3) { fs.rmSync(LOCK, { force: true }); continue; } } catch { continue; } // left behind by a server that stopped
    if (i > 600) throw new Error('waited 10 minutes for the other profiles');
    await new Promise((ok) => setTimeout(ok, 1000));
  }
  try { return await fn(); } finally { fs.rmSync(LOCK, { force: true }); }
}
async function collectBlizzardAll() { // both houses of the flip
  for (const f of [cfg.buy, cfg.sell]) {
    try { await inTurn(() => collectBlizzard(f)); } catch (e) { lastPollError = e.message; console.error(`[blizzard] ${f}: ${e.message}`); }
  }
}
async function collectBlizzard(faction) {
  if (!bz) return;
  const region = cfg.home.region;
  const { hk, rs, house } = await homeHk(faction);
  const last = db.prepare('SELECT MAX(scan) m FROM bz_scans WHERE hk = ?').get(hk).m || 0;
  const base = `/data/wow/ruleset/${rs}/auctions/${house}`;
  const a = await bzGet(region, base);
  const scan = Math.floor(Date.parse(a.lastModified) / 1000) || Math.floor(Date.now() / 1000);
  if (scan <= last) return; // same scan as before
  const c = await bzGet(region, base + '/commodities');
  const cur = new Map();
  for (const x of a.json.auctions || []) {
    if (!x.buyout) continue; // bid-only auctions have no asking price
    const q = x.quantity || 1;
    cur.set(x.id, { item: x.item.id, variant: (x.item.bonus_lists || []).join('.'), kind: 0, price: Math.round(x.buyout / q), qty: q, tl: TL[x.time_left] ?? 2 });
  }
  for (const x of c.json.auctions || []) {
    if (!x.unit_price) continue;
    cur.set(x.id, { item: x.item.id, variant: '', kind: 1, price: x.unit_price, qty: x.quantity || 1, tl: TL[x.time_left] ?? 2 });
  }
  const prev = db.prepare('SELECT * FROM bz_live WHERE hk = ?').all(hk);
  const gap = last ? scan - last : 0;
  // An answer that is suddenly empty or cut in half is a fault of the feed, not a house bought empty. Not used, or millions would
  // count as sold. After 2.5 hours it is taken as it is: by then nothing is compared with the scan before anyway.
  if (gap <= 2.5 * 3600) for (const kind of [0, 1]) {
    let was = 0, now = 0;
    for (const p of prev) if (p.kind === kind) was++;
    for (const n of cur.values()) if (n.kind === kind) now++;
    if (was > 500 && now < was * 0.5) throw new Error(`Blizzard's scan has only ${now} of ${was} ${kind ? 'goods' : 'gear'} auctions: not used`);
  }
  try { ownSales.track(hk, faction); } catch (e) { console.error(`[likely sold] ${e.message}`); }
  const prevGap = db.prepare('SELECT gap FROM bz_scans WHERE hk = ? AND scan = ?').get(hk, last)?.gap || 0, ends = [];
  const classify = prev.length > 0 && gap > 0 && gap <= 2.5 * 3600; // after a long pause nothing can be told apart
  const flow = new Map();
  const F = (item) => { let f = flow.get(item); if (!f) flow.set(item, (f = { sold: 0, value: 0, cancelled: 0, expired: 0, added: 0 })); return f; };
  const firstSeen = new Map();
  if (classify) {
    const cand = new Map(); // vanished auctions that look like sales, per item
    const minSurv = new Map(); // cheapest listing of each item that is still there
    for (const p of prev) {
      firstSeen.set(p.id, p.first_seen);
      if (!cur.has(p.id)) continue;
      const k = p.item_id + ':' + p.variant, m = minSurv.get(k);
      if (m === undefined || p.price < m) minSurv.set(k, p.price);
    }
    for (const p of prev) {
      const n = cur.get(p.id), f = F(p.item_id);
      if (n) { // still listed; a commodity stack that shrank was partly bought
        if (p.kind === 1 && n.qty < p.qty) { f.sold += p.qty - n.qty; f.value += (p.qty - n.qty) * p.price; }
        continue;
      }
      // Could it have run out? Not with 2 hours or less first showing in the last scan, when the two gaps since the scan before that
      // are 2 hours together: it still had at least that long. (5 minutes to spare, scans are not to the second.)
      const fresh2h = p.m1 === last && prevGap > 0 && prevGap + gap <= 7500;
      if (p.tl === 0 || (p.tl === 1 && gap >= 1800 && !fresh2h)) { f.expired += p.qty; ends.push({ item: p.item_id, first: p.first_seen, how: 'ran out', qty: p.qty }); continue; }
      const m = minSurv.get(p.item_id + ':' + p.variant);
      // Had hours left, so it was bought or cancelled. Buyers take the cheapest: gone while cheaper ones stayed = cancelled.
      if (m === undefined || p.price <= m * 1.03) {
        const k = p.item_id + ':' + p.variant;
        if (!cand.has(k)) cand.set(k, []);
        cand.get(k).push(p); // sold, unless it turns out to be a cancel-and-repost (below)
      } else { f.cancelled += p.qty; ends.push({ item: p.item_id, first: p.first_seen, how: 'cancelled', qty: p.qty }); }
    }
    const fresh = new Map(); // auctions that are new in this scan, per item
    for (const [id, n] of cur) {
      if (firstSeen.has(id)) continue;
      F(n.item).added += n.qty;
      const k = n.item + ':' + n.variant;
      if (!fresh.has(k)) fresh.set(k, []);
      fresh.get(k).push({ price: n.price, left: n.qty });
    }
    // The cheapest seller cancelling to repost lower looks just like a sale. So every unit that vanished is
    // matched against units newly listed below its price; only what is left over counts as sold.
    for (const [k, list] of cand) {
      const news = (fresh.get(k) || []).sort((a, b) => a.price - b.price);
      for (const p of list.sort((a, b) => a.price - b.price)) {
        let reposted = 0;
        for (const n of news) {
          if (n.price >= p.price || reposted >= p.qty) break;
          const take = Math.min(n.left, p.qty - reposted);
          n.left -= take; reposted += take;
        }
        const f = F(p.item_id), sold = p.qty - reposted;
        f.sold += sold; f.value += sold * p.price; f.cancelled += reposted;
        ends.push({ item: p.item_id, first: p.first_seen, how: sold ? 'sold' : 'cancelled', qty: sold || reposted });
      }
    }
  } else for (const p of prev) firstSeen.set(p.id, p.first_seen);
  const m1 = new Map();
  for (const p of prev) if (p.tl <= 1) m1.set(p.id, p.m1);
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM bz_live WHERE hk = ?').run(hk);
    const ins = db.prepare('INSERT INTO bz_live(hk, id, item_id, variant, kind, price, qty, tl, first_seen, m1) VALUES(?,?,?,?,?,?,?,?,?,?)');
    for (const [id, n] of cur) ins.run(hk, id, n.item, n.variant, n.kind, n.price, n.qty, n.tl, firstSeen.get(id) || scan, n.tl <= 1 ? (m1.has(id) ? m1.get(id) : scan) : null);
    db.prepare('INSERT INTO bz_scans(hk, scan, gap, auctions, classified, rule) VALUES(?,?,?,?,?,2)').run(hk, scan, gap, cur.size, classify ? 1 : 0);
    history.keepEnds(house, scan, ends);
    const insF = db.prepare('INSERT OR REPLACE INTO bz_flow VALUES(?,?,?,?,?,?,?,?)');
    for (const [item, f] of flow) if (f.sold || f.cancelled || f.expired || f.added) insF.run(hk, scan, item, f.sold, f.value, f.cancelled, f.expired, f.added);
    const old = Math.floor(Date.now() / 1000) - KEEP_DAYS * 86400;
    db.prepare('DELETE FROM bz_flow WHERE scan < ?').run(old);
    db.prepare('DELETE FROM bz_scans WHERE scan < ?').run(old);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  try { ownSales.track(hk, faction); } catch (e) { console.error(`[likely sold] ${e.message}`); }
  try { logBooks(hk, scan); } catch (e) { console.error(`[book log] ${e.message}`); }
  let sold = 0, canc = 0, exp = 0;
  for (const f of flow.values()) { sold += f.sold; canc += f.cancelled; exp += f.expired; }
  console.log(`[blizzard] ${faction} house ${house}: ${cur.size} auctions at ${new Date(scan * 1000).toLocaleTimeString()}` +
    (classify ? `; since last scan about ${sold} units sold, ${canc} cancelled, ${exp} expired or unclear` : '; first scan, nothing to compare yet'));
}

// Worked out once per scan and period: these figures only change when a scan is added or falls out of the period.
const statsKept = new Map(), bookKept = new Map();
function bzStats(hk, hours) {
  const since = Math.floor(Date.now() / 1000) - hours * 3600;
  const cov = db.prepare('SELECT COALESCE(SUM(gap), 0) g, COUNT(*) n FROM bz_scans WHERE hk = ? AND scan >= ? AND classified = 1').get(hk, since);
  const range = db.prepare('SELECT MIN(scan) a, MAX(scan) b, COUNT(*) n FROM bz_scans WHERE hk = ? AND scan >= ?').get(hk, since), k = `${hk}|${hours}`, key = `${range.a}:${range.b}:${range.n}`, was = statsKept.get(k);
  if (was?.key === key) return { hours: cov.g / 3600, scans: cov.n, byId: new Map(was.rows.map((r) => [r.id, r])) };
  const rows = db.prepare(`SELECT item_id id, SUM(sold) sold, SUM(sold_value) value, SUM(cancelled) cancelled, SUM(expired) expired, SUM(added) added
    FROM bz_flow WHERE hk = ? AND scan >= ? GROUP BY item_id`).all(hk, since);
  statsKept.set(k, { key, rows });
  return { hours: cov.g / 3600, scans: cov.n, byId: new Map(rows.map((r) => [r.id, r])) };
}
function bzBook(hk, itemId) {
  const scan = db.prepare('SELECT MAX(scan) m FROM bz_scans WHERE hk = ?').get(hk).m, k = `${hk}|${itemId}`, was = bookKept.get(k);
  if (was && was.scan === scan) return was.rows;
  const rows = db.prepare(`SELECT price, SUM(qty) qty, COUNT(*) n, MIN(tl) tl FROM bz_live INDEXED BY bz_live_item
  WHERE hk = ? AND item_id = ? AND variant = '' GROUP BY price ORDER BY price LIMIT 8`).all(hk, itemId);
  bookKept.set(k, { scan, rows });
  return rows;
}
// Full depth of one item on one house: every price level, cheapest first.
function bzDepth(hk, itemId) {
  const levels = db.prepare(`SELECT price, SUM(qty) qty, COUNT(*) n,
      SUM(CASE WHEN tl <= 1 THEN qty ELSE 0 END) ending, MIN(first_seen) oldest, MAX(first_seen) newest
    FROM bz_live INDEXED BY bz_live_item WHERE hk = ? AND item_id = ? AND variant = '' GROUP BY price ORDER BY price LIMIT 400`).all(hk, itemId);
  const variants = db.prepare("SELECT COUNT(*) c FROM bz_live INDEXED BY bz_live_item WHERE hk = ? AND item_id = ? AND variant <> ''").get(hk, itemId).c;
  const scan = db.prepare('SELECT MAX(scan) m FROM bz_scans WHERE hk = ?').get(hk).m || null;
  const st = bzStats(hk, 168);
  const f = st.byId.get(itemId);
  return {
    levels, variants, scan, trackedHours: st.hours,
    flow: f ? { ...f, soldDay: st.hours >= 1 ? f.sold / (st.hours / 24) : null, avgSold: f.sold ? Math.round(f.value / f.sold) : null } : null,
  };
}

const bzStatus = () => ({
  configured: !!bz,
  probe: bzProbe && { at: bzProbe.at, steps: bzProbe.steps.map((x) => ({ name: x.name, ok: x.ok, error: x.error, count: x.count })) },
});

// Custom item lists (lists.json): [{ key, name, note, items: [{ id, name, note }] }]. Shown as their own tabs.
function loadLists() {
  try { return JSON.parse(fs.readFileSync(path.join(DIR, 'lists.json'), 'utf8')); } catch { return []; }
}

// Gear (sold as single pieces) costs 5 times the plain listing fee on neutral. Which items are gear only changes with the order book.
let gearKept = null;
function gearIds() {
  const key = db.prepare('SELECT MAX(scan) m, COUNT(*) n FROM bz_scans').get(), k = `${key.m}:${key.n}`;
  if (gearKept?.k !== k) gearKept = { k, ids: new Set(db.prepare('SELECT item_id FROM bz_live GROUP BY item_id HAVING MAX(kind) = 0').all().map((x) => x.item_id)) };
  return gearKept.ids;
}
const feeOf = (id, vendor, house, hours) => Math.max(1, Math.floor(vendor * depositRate(house, hours) * (house === 'neutral' && gearIds().has(id) ? 5 : 1) + 1e-6));

// ---------- scanner ----------
async function scan({ region, set, buy, sell, days, minMargin }) {
  const s = await setInfo(region, set);
  const cut = cfg.cuts[sell] ?? 0.05;
  const [B0, S0, HB, HS] = await Promise.all([
    houseItems(region, set, buy), houseItems(region, set, sell),
    houseHistory(region, s.houses[buy]), houseHistory(region, s.houses[sell]),
  ]);
  const B = withLive(B0, region, set, buy, S0), S = withLive(S0, region, set, sell, B0);
  const sellDayIdx = new Map(HS.days.map((d, i) => [d, i]));
  const window = HB.days.slice(-days);
  const offset = HB.days.length - window.length;
  const hourly = hourlyStats({ region, set, buy, sell, cut, minMargin, hours: 72 });
  const own = bzStats((await homeHk(sell, region, set)).hk, 168); // tracked sales on the sell house, last 7 days
  const ownB = bzStats((await homeHk(buy, region, set)).hk, 168); // and on the buy house
  const perDay = (st, id) => (st.hours >= 1 ? (st.byId.get(id)?.sold || 0) / (st.hours / 24) : null);
  // Deposits: gear (sold as single pieces) costs 5x the plain rate on neutral. Measured from the addon's log: 0.25 / 1 / 3 x vendor
  // price for 2 / 8 / 24 h, against 0.05 / 0.2 / 0.6 for goods sold by the unit. No measurement for gear on the other houses.
  const vp = vendorMap(), gear = gearIds();
  const depOf = (id, hours) => { const v = vp.get(id); return v == null ? null : Math.max(1, Math.round(v * depositRate(sell, hours) * (sell === 'neutral' && gear.has(id) ? 5 : 1))); };
  const lists = loadLists();
  const listIds = new Set(lists.flatMap((l) => l.items.map((i) => i.id)));
  const out = [];
  for (const [id, b] of B.items) {
    const sl = S.items.get(id);
    if (!sl || !b.minp || !sl.minp) continue;
    const net = sl.minp * (1 - cut) - b.minp;
    const margin = net / b.minp;
    const hb = HB.items[id], hs = HS.items[id];
    const margins = [], nets = [], sellPrices = [];
    let sellDays = 0;
    if (hb && hs) {
      window.forEach((d, i) => {
        const si = sellDayIdx.get(d);
        const sp = si === undefined ? null : hs[si];
        if (sp) sellDays++;
        const bp = hb[offset + i];
        if (!bp || !sp || !bp[1] || !sp[1]) return;
        const dn = sp[1] * (1 - cut) - bp[1]; // daily market value on both sides
        nets.push(dn); margins.push(dn / bp[1]); sellPrices.push(sp[1]);
      });
    }
    const both = margins.length;
    const good = margins.filter((m) => m >= minMargin).length;
    const coverage = window.length ? both / window.length : 0;
    const persistence = both ? good / both : 0;
    const medMargin = median(margins), medNet = median(nets);
    let cls = 'none';
    if (margin >= minMargin) {
      if (both < 3) cls = 'thin';
      else if (coverage >= 0.6 && persistence >= 0.7 && medMargin >= minMargin) cls = 'persistent';
      else cls = 'momentary';
    } else if (both >= 3 && coverage >= 0.6 && persistence >= 0.7 && medMargin >= minMargin) cls = 'usual'; // usually there, not right now
    if (cls === 'none' && !listIds.has(id)) continue;
    const spd = b.spd || 0;
    const score = (medNet || 0) * persistence * coverage * Math.min(1, spd / 3);
    // Flip index, 0-100: weighted sum of six 0-1 parts.
    const c01 = (x) => Math.max(0, Math.min(1, x));
    const sorted = [...margins].sort((x, y) => x - y);
    const worst = sorted.length ? sorted[Math.floor((sorted.length - 1) * 0.1)] : 0; // a bad day's margin
    const mean = sellPrices.reduce((a, v) => a + v, 0) / (sellPrices.length || 1);
    const cv = sellPrices.length > 1 ? Math.sqrt(sellPrices.reduce((a, v) => a + (v - mean) ** 2, 0) / sellPrices.length) / mean : 1;
    const recent = median(sellPrices.slice(-3)), whole = median(sellPrices);
    const sold = own.byId.get(id)?.sold || 0, failed = own.byId.get(id)?.expired || 0;
    // Deposits lost before one sells: failed auctions per sale x the 2-hour deposit, the cheapest way to keep it listed.
    // null = not known (no vendor price, or less than a day of tracked sales).
    const dep2 = depOf(id, 2), lostDep = dep2 == null || own.hours < 24 ? null : Math.round(dep2 * failed / Math.max(sold, 0.5));
    const parts = {
      reliable: persistence * coverage,                        // share of days the flip paid
      downside: c01(worst / 0.3),                              // still 30% on a bad day = full marks
      steady: 1 - c01(cv / 0.5),                               // sell price swings (volatility)
      undercut: both < 2 ? 0 : (                               // undercutting pressure on the sell house
        c01((sl.minp / (sl.med || sl.minp) - 0.5) / 0.5) +     //   lowest listing far under the median
        c01((recent / whole - 0.7) / 0.3) +                    //   sell price sliding over the last 3 days
        (1 - c01(sl.qty / (Math.max(spd, 0.1) * 3)))) / 3,     //   more stock listed than 3 days of sales
      // with a day or more of tracked sales on the sell house, use those (2 a day = full marks) instead of the region figure
      // and count how many of the auctions that ended did sell (half or more = full marks), as the other half of this part
      liquid: own.hours >= 24 ? (c01((sold / (own.hours / 24)) / 2) + (sold + failed ? c01(sold / (sold + failed) / 0.5) : 0)) / 2 : c01(spd / 5),
      profit: c01((medNet || 0) / 100000),                     // 10g median net per unit = full marks
    };
    let flip = 100 * (0.25 * parts.reliable + 0.2 * parts.downside + 0.15 * parts.steady + 0.2 * parts.undercut + 0.1 * parts.liquid + 0.1 * parts.profit);
    if (margin < minMargin) flip *= 0.5; // not profitable at this scan
    if (own.hours >= 24 && !sold && failed >= 3) flip *= 0.5; // listed again and again on the sell house, never sold
    if (lostDep != null && medNet > 0) flip *= c01((medNet - lostDep) / medNet); // only the profit left after lost deposits counts
    for (const k in parts) parts[k] = Math.round(parts[k] * 100);
    out.push({
      id, name: b.name, q: b.q, buyLive: b.live || null, sellLive: sl.live || null, buyMin: b.minp, buyQty: b.qty, buyN: b.n, sellMin: sl.minp, sellQty: sl.qty, sellN: sl.n,
      net: Math.round(net), margin, medMargin, medNet: medNet == null ? null : Math.round(medNet),
      good, both, windowDays: window.length, sellDays, spd, avgSale: b.avgSale || null, cls, score, flip: Math.round(flip), parts, lostDep,
      hGood: hourly.byId.get(id)?.good ?? 0, hBoth: hourly.byId.get(id)?.both ?? 0,
      oSold: own.byId.get(id)?.sold || 0, oCancelled: own.byId.get(id)?.cancelled || 0, oExpired: own.byId.get(id)?.expired || 0,
      oSoldDay: perDay(own, id), bSold: ownB.byId.get(id)?.sold || 0, bSoldDay: perDay(ownB, id),
    });
  }
  // Items of a custom list that are missing from one house still get a row.
  const have = new Set(out.map((o) => o.id));
  for (const l of lists) for (const li of l.items) {
    if (have.has(li.id)) continue;
    have.add(li.id);
    const b = B.items.get(li.id), sl = S.items.get(li.id);
    out.push({
      id: li.id, name: (b || sl)?.name || li.name, buyLive: b?.live || null, sellLive: sl?.live || null, buyMin: b?.minp ?? null, buyQty: b?.qty ?? null, buyN: b?.n ?? null,
      sellMin: sl?.minp ?? null, sellQty: sl?.qty ?? null, sellN: sl?.n ?? null, net: null, margin: null, medMargin: null, medNet: null,
      good: 0, both: 0, windowDays: window.length, sellDays: 0, spd: (b || sl)?.spd || 0, avgSale: (b || sl)?.avgSale || null,
      cls: 'none', score: 0, flip: null, parts: null, hGood: 0, hBoth: 0,
      oSold: own.byId.get(li.id)?.sold || 0, oCancelled: own.byId.get(li.id)?.cancelled || 0, oExpired: own.byId.get(li.id)?.expired || 0,
      oSoldDay: perDay(own, li.id), bSold: ownB.byId.get(li.id)?.sold || 0, bSoldDay: perDay(ownB, li.id),
    });
  }
  // What a vendor pays, and the deposit a 24-hour auction on the sell house costs.
  const rate24 = depositRate(sell, 24);
  for (const o of out) { o.vendor = vp.get(o.id) ?? null; o.dep24 = depOf(o.id, 24); }
  return {
    vendorFill: { ...vendorFill }, depRate24: rate24,
    lists, ownHours: own.hours, ownBuyHours: ownB.hours,
    region, set, label: s.label, buy, sell, cut, days: window.length, historyDays: HB.days.length, hourlyScans: hourly.pairs,
    buyScanned: B.scanned || B.ts, sellScanned: S.scanned || S.ts, items: out,
  };
}

// ---------- deals: buy wherever it is cheapest, sell where the user picked ----------
// flip:  buy on one house, sell at the other one's lowest price.
// under: the cheapest listing is well below what the same house usually asks: buy it and put it back there.
// dip:   the whole house is cheap compared with its last 14 days: buy, hold, sell there when the price is back.
async function deals(sellOn, minNet, minSpd) {
  const { region, set } = cfg.home, s = await setInfo(region, set), houses = [cfg.buy, cfg.sell];
  const I = {}, H = {};
  await Promise.all(houses.map(async (f) => { [I[f], H[f]] = await Promise.all([houseItems(region, set, f), houseHistory(region, s.houses[f])]); }));
  const usual = (f, id) => { const d = (H[f].items[id] || []).slice(-14).map((x) => x && x[1]).filter(Boolean); return d.length >= 5 ? median(d) : null; };
  // a dip is a sudden drop: the days just before it were still at the usual price, so a price that slides for weeks is not one
  const steady = (f, id, u) => { const d = (H[f].items[id] || []).slice(-6, -1).map((x) => x && x[1]).filter(Boolean); return d.length >= 3 && median(d) >= 0.9 * u; };
  // how many pieces are really up at the low price, from the order book where there is one; otherwise count on one
  const hks = {}; for (const f of houses) hks[f] = (await homeHk(f)).hk;
  const cheap = (f, id, price) => db.prepare('SELECT SUM(qty) q FROM bz_live INDEXED BY bz_live_item WHERE hk = ? AND item_id = ? AND price <= ?').get(hks[f], id, Math.round(price * 1.03)).q || 1;
  const best = new Map();
  for (const f of sellOn === 'best' ? houses : [sellOn]) {
    const cut = cfg.cuts[f] ?? 0.05, o = houses.find((x) => x !== f);
    for (const [id, S] of I[f].items) {
      if (!S.minp || !((S.spd || 0) >= minSpd)) continue;
      const B = I[o].items.get(id), u = usual(f, id), opts = [];
      // one absurdly high listing is not a price: never count on more than half above what the house usually asks
      const at = u ? Math.min(S.minp, Math.round(u * 1.5)) : null;
      if (B?.minp && at) opts.push({ how: 'flip', buyOn: o, buy: B.minp, qty: B.qty, sell: at });
      const busy = S.spd >= 50; // sold in volume: a small swing is worth taking
      if (u && S.mkt && S.minp < (busy ? 0.88 : 0.8) * Math.min(S.mkt, u)) opts.push({ how: 'under', buyOn: f, buy: S.minp, qty: S.qty, sell: Math.round(Math.min(S.mkt, u)) });
      else if (u && S.mkt && S.mkt < (busy ? 0.88 : 0.75) * u && steady(f, id, u)) opts.push({ how: 'dip', buyOn: f, buy: S.minp, qty: S.qty, sell: Math.round(u) });
      for (const x of opts) {
        x.net = Math.round(x.sell * (1 - cut) - x.buy);
        x.units = Math.max(1, Math.min(20, Math.floor(S.spd), x.how === 'under' ? cheap(f, id, x.buy) : x.qty || 1)); x.day = x.net * x.units; // up to 20 pieces, never more than sell in a day or are listed
        if (x.day < minNet || x.net < x.buy * 0.05 || x.net <= 0) continue;
        const was = best.get(id);
        if (!was || x.net > was.net) best.set(id, { id, name: S.name, spd: S.spd, sellOn: f, cut, margin: x.net / x.buy, ...x });
      }
    }
  }
  const vp = vendorMap();
  for (const x of best.values()) { const v = vp.get(x.id); x.dep = v == null ? null : feeOf(x.id, v, x.sellOn, 24); }
  const all = [...best.values()].sort((a, b) => b.day - a.day);
  const count = (k) => all.filter((x) => x.how === k).length;
  return { sellOn, houses, total: all.length, counts: { flip: count('flip'), under: count('under'), dip: count('dip') }, items: all }; // the page shows the best 60, its quick filter looks through all of them
}

// ---------- new lows ----------
// Which items of a house cost less now than on each of the last days. The days before today come from the daily history
// (the lowest price seen on each day, UTC days, back to the start of the game), today also from the newest hourly scans.
// since: how many days back nothing was cheaper. all: nothing was cheaper in the whole history. prev: the lowest price of the
// days looked at. usual: the middle of those days' lowest prices, so one odd listing does not count as the usual price.
function lowOf(price, past, days) { // past: Map(days ago -> lowest price that day); 0 = today
  let since = 0, seenAll = 0, lower = null, oldest = 0;
  for (const k of past.keys()) if (k > oldest) oldest = k;
  if (past.has(0) && past.get(0) < price) return null;
  for (let k = 1; k <= oldest; k++) {
    const p = past.get(k);
    if (p == null) continue; // nothing listed that day
    if (p < price) { lower = { ago: k, price: p }; break; }
    since = k; seenAll++;
  }
  if (!seenAll) return null;
  if (lower) since = lower.ago - 1; // days without a listing in between were not cheaper either
  const win = [], late = [];
  for (let k = 1; k <= days; k++) { const p = past.get(k); if (p != null) { win.push(p); if (k <= 3) late.push(p); } }
  if (!win.length) return null;
  const usual = median(win);
  return { since, all: !lower, lower, prev: Math.min(...win), usual, seen: win.length, slide: late.length > 1 && win.length >= 6 && median(late) < 0.9 * usual };
}
async function lows(house, days) {
  const { region, set } = cfg.home, s = await setInfo(region, set), day = Math.floor(Date.now() / 86400e3);
  const [N, O, H, { hk }] = await Promise.all([nowItems(region, set, house), nowItems(region, set, house === cfg.buy ? cfg.sell : cfg.buy), houseHistory(region, s.houses[house]), homeHk(house)]);
  const history = Math.max(0, ...H.days.map((d) => day - Math.floor(d / 86400)));
  days = Math.min(days, history);
  const f = H.fields.indexOf('minp'), ago = H.days.map((d) => day - Math.floor(d / 86400)), today = new Map();
  // the daily history can be an hour old
  for (const r of db.prepare(`SELECT item_id id, MIN(minp) p FROM prices WHERE minp > 0 AND scan_id IN
    (SELECT id FROM scans WHERE region = ? AND realm = ? AND faction = ? AND scanned >= ? ORDER BY scanned DESC LIMIT 3) GROUP BY item_id`).all(region, set, house, day * 86400)) today.set(r.id, r.p);
  const up = db.prepare('SELECT SUM(qty) q FROM bz_live INDEXED BY bz_live_item WHERE hk = ? AND item_id = ? AND price > 0 AND price <= ?'), items = [];
  for (const [id, x] of N.items) {
    if (!x.minp || !H.items[id]) continue;
    const past = new Map();
    H.items[id].forEach((v, i) => { if (v && v[f] > 0 && ago[i] >= 0) past.set(ago[i], v[f]); });
    if (today.has(id)) past.set(0, Math.min(today.get(id), past.get(0) ?? Infinity));
    const l = lowOf(x.minp, past, days);
    if (!l || !(l.since >= days || l.all) || l.seen < days / 2) continue; // listed on fewer than half of the days: too little to go by
    items.push({ id, name: x.name, price: x.minp, other: O.items.get(id)?.minp ?? null, live: x.live || null, qty: (x.live ? null : up.get(hk, id, x.minp).q) || null, total: x.qty, ...l });
  }
  return { house, days, history, scanned: N.scanned || N.ts, items };
}

// ---------- crafting profit ----------
// Reagents that vendors sell without limit: [price of one in copper, name]. Prices are Blizzard's own item data for
// Forever (purchase_price / purchase_quantity), read 2026-12-27; only items known to be ordinary vendor goods are here.
const VENDOR = {
  2320: [10, 'Coarse Thread'], 2321: [100, 'Fine Thread'], 4291: [500, 'Silken Thread'], 8343: [2000, 'Heavy Silken Thread'],
  14341: [5000, 'Rune Thread'], 2324: [25, 'Bleach'], 2604: [50, 'Red Dye'], 2605: [100, 'Green Dye'], 6260: [50, 'Blue Dye'],
  4340: [350, 'Gray Dye'], 4341: [500, 'Yellow Dye'], 4342: [2500, 'Purple Dye'], 6261: [1000, 'Orange Dye'], 2325: [1000, 'Black Dye'],
  10290: [2500, 'Pink Dye'],
  2880: [100, 'Weak Flux'], 3466: [2000, 'Strong Flux'], 18567: [150000, 'Elemental Flux'], 3857: [500, 'Coal'], 6217: [124, 'Copper Rod'],
  3371: [4, 'Empty Vial'], 3372: [40, 'Leaded Vial'], 8925: [500, 'Crystal Vial'], 18256: [6000, 'Imbued Vial'],
  2678: [2, 'Mild Spices'], 2692: [40, 'Hot Spices'], 3713: [160, 'Soothing Spices'], 4289: [50, 'Salt'],
  4399: [200, 'Wooden Stock'], 4400: [2000, 'Heavy Stock'], 4470: [38, 'Simple Wood'], 11291: [4500, 'Star Wood'],
  159: [5, 'Refreshing Spring Water'], 1179: [25, 'Ice Cold Milk'], 4536: [5, 'Shiny Red Apple'], 6530: [100, 'Nightcrawlers'],
  17034: [200, 'Maple Seed'], 17035: [400, 'Stranglethorn Seed'],
};
const allRecipes = () => cached('recipes', 3600e3, () => api('/recipes'));
const itemInfo = (id, region) => cached(`item:${id}:${region}`, 3600e3, () => api(`/item/${id}?region=${region}`));
function lastKnown(H, id) { // most recent day the item had a price in this house's daily history
  const a = H.items[id];
  if (!a) return null;
  for (let i = a.length - 1; i >= 0; i--) if (a[i] && (a[i][1] || a[i][0])) return { price: a[i][1] || a[i][0], daysAgo: H.days.length - 1 - i };
  return null;
}

async function crafts(profession) {
  const { region, set } = cfg.home;
  const s = await setInfo(region, set);
  const FAC = ['alliance', 'horde', 'neutral'];
  const mine = [cfg.buy, cfg.sell], other = FAC.filter((f) => !mine.includes(f)); // houses you can use / cannot
  const R = (await allRecipes()).recipes;
  const H = {}, HH = {}, sold = {};
  await Promise.all(FAC.map(async (f) => { H[f] = await houseItems(region, set, f); }));
  await Promise.all(mine.map(async (f) => { HH[f] = await houseHistory(region, s.houses[f]); sold[f] = bzStats((await homeHk(f)).hk, 168); }));
  const byProduct = new Map();
  for (const r of R) if (r.product) { if (!byProduct.has(r.product)) byProduct.set(r.product, []); byProduct.get(r.product).push(r); }
  const nameOf = (id) => { for (const f of FAC) { const it = H[f].items.get(id); if (it) return it.name; } return VENDOR[id]?.[1] || null; };
  const seenLast = (id) => { let lk = null; for (const f of mine) { const k = lastKnown(HH[f], id); if (k && (!lk || k.daysAgo < lk.daysAgo)) lk = { ...k, f }; } return lk; };

  // What one unit of a material costs. Buyable: cheapest of vendor, your auction houses, or tailoring it yourself.
  // Not buyable: estimated, in order, from crafting cost, the last price seen, the other faction's house, the region.
  const memo = new Map();
  async function cost(id, depth = 0, trail = []) {
    if (memo.has(id)) return memo.get(id);
    const out = { id, name: nameOf(id), price: null, src: null, est: false };
    const opts = [];
    if (VENDOR[id]) opts.push({ price: VENDOR[id][0], src: 'vendor' });
    for (const f of mine) { const it = H[f].items.get(id); if (it) opts.push({ price: it.mkt || it.minp, src: `${f} auction house` }); }
    let craft = null;
    if (depth < 3 && !trail.includes(id)) {
      for (const r of byProduct.get(id) || []) {
        let sum = 0, ok = true, est = false;
        for (const [rid, q] of r.reagents) {
          const c = await cost(rid, depth + 1, [...trail, id]);
          if (c.price == null) { ok = false; break; }
          sum += c.price * q; est = est || c.est;
        }
        const p = Math.round(sum / (r.qty || 1));
        if (ok && (!craft || p < craft.price)) craft = { price: p, src: `crafting it (${r.profession}: ${r.name})`, est, prof: r.profession };
      }
    }
    if (opts.length) {
      if (craft && craft.prof === profession) opts.push(craft);
      opts.sort((a, b) => a.price - b.price);
      Object.assign(out, opts[0]);
    } else {
      out.est = true;
      const lk = seenLast(id), o = other.map((f) => [f, H[f].items.get(id)]).find((x) => x[1]);
      if (craft) Object.assign(out, { price: craft.price, src: 'not sold; cost of ' + craft.src });
      else if (lk) Object.assign(out, { price: lk.price, src: `not listed now; last seen on ${lk.f} ${lk.daysAgo} d ago` });
      else if (o) Object.assign(out, { price: o[1].mkt || o[1].minp, src: `only on the ${o[0]} house` });
      else {
        try {
          const j = await itemInfo(id, region);
          if (j.item?.name) out.name = j.item.name;
          const ps = (j.prices || []).filter((p) => !p.bkey && p.minp).map((p) => p.mkt || p.minp);
          const t = j.tsm && (j.tsm.market || j.tsm.avg_sale);
          if (ps.length) Object.assign(out, { price: Math.round(median(ps)), src: `median of ${ps.length} other houses in the region` });
          else if (t) Object.assign(out, { price: t, src: 'region-wide market value' });
          else out.src = 'no price found anywhere';
        } catch { out.src = 'no price found anywhere'; }
      }
    }
    memo.set(id, out);
    return out;
  }

  // A material that cannot be bought is valued by its best other use: what the product of another recipe
  // sells for, minus that recipe's other materials, per unit of this material.
  const saleNet = (pid) => {
    let b = null;
    for (const f of mine) { const it = H[f].items.get(pid); if (it) { const n = it.minp * (1 - (cfg.cuts[f] ?? 0.05)); if (b == null || n > b) b = n; } }
    return b;
  };
  const implied = new Map();
  async function impliedFor(id) {
    if (implied.has(id)) return implied.get(id);
    const list = [];
    for (const r of R) {
      const me = r.reagents.find((x) => x[0] === id);
      if (!me || !r.product) continue;
      const net = saleNet(r.product);
      if (net == null) continue;
      let others = 0, ok = true;
      for (const [rid, q] of r.reagents) {
        if (rid === id) continue;
        const c = await cost(rid);
        if (c.price == null) { ok = false; break; }
        others += c.price * q;
      }
      const v = ok ? (net * (r.qty || 1) - others) / me[1] : 0;
      if (v > 0) list.push({ value: Math.round(v), recipe: r.recipe, name: r.name });
    }
    list.sort((a, b) => b.value - a.value);
    implied.set(id, list);
    return list;
  }

  const out = [];
  for (const r of R) {
    if (r.profession !== profession || !r.product) continue;
    const reagents = [];
    let sum = 0, missing = false, est = false;
    for (const [rid, q] of r.reagents) {
      const c = await cost(rid);
      let unit = c.price, src = c.src, farm = false;
      if (unit == null) { // cannot be bought at all (soulbound or never listed)
        const imp = (await impliedFor(rid)).find((x) => x.recipe !== r.recipe);
        if (imp) { unit = imp.value; src = `cannot be bought; valued at what one earns when used for ${imp.name} instead`; }
        else { unit = 0; farm = true; src = 'cannot be bought and no other use to value it by: counted as free, you have to farm it'; }
      }
      reagents.push({ id: rid, name: c.name || 'Item ' + rid, qty: q, unit, src, est: c.est || c.price == null, farm });
      sum += unit * q;
      est = est || c.est || c.price == null;
    }
    const qty = r.qty || 1, costUnit = missing ? null : Math.round(sum / qty);
    const sale = {};
    let best = null;
    for (const f of FAC) {
      const it = H[f].items.get(r.product);
      if (!it) continue;
      const net = Math.round(it.minp * (1 - (cfg.cuts[f] ?? 0.05)));
      sale[f] = { minp: it.minp, net, n: it.n, qty: it.qty };
      if (mine.includes(f) && (!best || net > best.net)) best = { house: f, price: it.minp, net, est: false };
    }
    if (!best) { // not listed on your houses: estimate what it would sell for
      const lk = seenLast(r.product), o = other.map((f) => [f, sale[f]]).find((x) => x[1]);
      const lowCut = Math.min(...mine.map((f) => cfg.cuts[f] ?? 0.05));
      if (lk) best = { house: null, price: lk.price, net: Math.round(lk.price * (1 - lowCut)), est: true, src: `not listed now; last seen on ${lk.f} ${lk.daysAgo} d ago` };
      else if (o) best = { house: null, price: o[1].minp, net: Math.round(o[1].minp * (1 - lowCut)), est: true, src: `only listed on the ${o[0]} house` };
    }
    const any = FAC.map((f) => H[f].items.get(r.product)).find(Boolean);
    const profit = best && costUnit != null ? best.net - costUnit : null;
    const soldDay = {};
    for (const f of mine) soldDay[f] = sold[f].hours >= 1 ? (sold[f].byId.get(r.product)?.sold || 0) / (sold[f].hours / 24) : null;
    out.push({
      recipe: r.recipe, name: r.name, product: r.product, qty, skill: r.skill, yellow: r.yellow, grey: r.grey,
      taughtBy: (r.taught_by || []).map((id) => {
        let p = null;
        for (const f of mine) { const it = H[f].items.get(id); if (it && (!p || it.minp < p.price)) p = { price: it.minp, house: f }; }
        return { id, name: nameOf(id), ...p };
      }),
      reagents, cost: costUnit, costEst: est, sale, best, profit, margin: profit != null && costUnit ? profit / costUnit : null,
      spd: any?.spd || 0, soldDay,
    });
  }
  return { profession, region, set, label: s.label, mine, other, cuts: cfg.cuts, skill: cfg.skill?.[profession] ?? 334, recipes: out };
}

// ---------- craft cost ----------
// Every recipe of every profession, short, for the page to search and add up (desk-craft.js):
// [recipe, name, profession, product, how many it makes, skill, [material, how many, ...], [taught by item, ...], other name]
async function recipeList() {
  const plain = (n) => n.replace(/^[^:]+: /, '');
  return { recipes: (await allRecipes()).recipes.map((r) => {
    const taught = r.taught_by || [], other = taught.map(savedName).find((n) => n && plain(n) !== r.name);
    return [r.recipe, r.name, r.profession, r.product || null, r.qty || 1, r.skill, r.reagents.flat(), taught, ...(other ? [plain(other)] : [])];
  }) };
}
// What these items cost now: every price step on both houses of this profile, the vendor's price, and what they sold for.
async function craftPrices(ids) {
  const { region, set } = cfg.home, s = await setInfo(region, set), items = {}, H = {}, A = {}, F = {}, hk = {};
  for (const f of [cfg.buy, cfg.sell]) {
    A[f] = await nowItems(region, set, f); hk[f] = (await homeHk(f)).hk; F[f] = bzStats(hk[f], 168);
    H[f] = await houseHistory(region, s.houses[f]).catch(() => null);
  }
  const lv = db.prepare("SELECT price p, SUM(qty) q FROM bz_live INDEXED BY bz_live_item WHERE hk = ? AND item_id = ? AND variant = '' AND price > 0 GROUP BY price ORDER BY price LIMIT 200");
  await Promise.all(ids.map(async (id) => {
    const out = { name: null, vendor: VENDOR[id]?.[0] ?? null, on: {}, est: null };
    let last = null;
    for (const f of [cfg.buy, cfg.sell]) {
      const it = A[f].items.get(id), fl = F[f].byId.get(id);
      let L = lv.all(hk[f], id).map((r) => [r.p, r.q]);
      if (it?.live) L = [[it.minp, it.qty || 1], ...L.filter((l) => l[0] > it.minp)]; // an in-game scan is newer than the order book
      else if (!it && A[f] && livePrices(region, set, f, A[f].scanned || A[f].ts).has(id)) L = []; // that scan found none
      else if (!L.length && it?.minp) L = [[it.minp, it.qty || 1]]; // without the order book: the lowest price stands for all of them
      out.name ||= it?.name;
      out.on[f] = { lv: L, day: F[f].hours >= 1 ? (fl?.sold || 0) / (F[f].hours / 24) : null, avg: fl?.sold ? Math.round(fl.value / fl.sold) : null };
      const k = !L.length && H[f] ? lastKnown(H[f], id) : null;
      if (k && (!last || k.daysAgo < last.daysAgo)) last = { ...k, f };
    }
    out.name = savedName(id) || out.name || VENDOR[id]?.[1] || await itemName(id);
    if (last && !Object.values(out.on).some((o) => o.lv.length)) out.est = { price: last.price, src: `last seen on ${last.f} ${last.daysAgo < 1 ? 'today' : last.daysAgo === 1 ? 'yesterday' : last.daysAgo + ' days ago'}` };
    items[id] = out;
  }));
  return { items };
}

// ---------- my trades (the user's own buy/sell log) ----------
db.exec(`CREATE TABLE IF NOT EXISTS trades(id INTEGER PRIMARY KEY, created INTEGER, item_id INTEGER, item TEXT, qty INTEGER,
  buy_house TEXT, buy_price INTEGER, sell_house TEXT, list_price INTEGER, deposit INTEGER, status TEXT, note TEXT)`);
try { db.exec('ALTER TABLE trades ADD COLUMN closed INTEGER'); } catch { /* column already there */ }
try { db.exec('ALTER TABLE trades ADD COLUMN auction_id INTEGER'); } catch { /* column already there */ } // the game's auction number, when the listing came from the addon
try { db.exec('ALTER TABLE trades ADD COLUMN own INTEGER'); } catch { /* column already there */ } // 1 = the user's own auction, such as something they crafted: followed, but no trade
const TRADE_STATUS = ['holding', 'listed', 'sold', 'expired', 'cancelled'];
try { db.exec('ALTER TABLE trades ADD COLUMN hours INTEGER'); } catch { /* column already there */ }
try { db.exec('ALTER TABLE trades ADD COLUMN seen_scan INTEGER'); } catch { /* column already there */ }
try { db.exec('ALTER TABLE trades ADD COLUMN relisted INTEGER'); } catch { /* column already there */ } // a failed auction whose item went back up as a new row: no longer stock of its own
try { db.exec('ALTER TABLE trades ADD COLUMN listed_at INTEGER'); } catch { /* column already there */ } // when a held row was put up, if later than when it was logged
db.exec('CREATE TABLE IF NOT EXISTS gold_moves(id INTEGER PRIMARY KEY, t INTEGER, amount INTEGER, note TEXT)'); // gold put into trading (starting gold, loans) or, below zero, taken out
db.exec('CREATE TABLE IF NOT EXISTS gold_due(id INTEGER PRIMARY KEY, t INTEGER, amount INTEGER, note TEXT)'); // gold still to be paid out, such as the rest of a loan: shown, not taken off until it is paid
// Vendor sell prices, kept for good: looked up online once, or typed in by the user for items the lookup does not know.
db.exec('CREATE TABLE IF NOT EXISTS vendor_prices(key TEXT PRIMARY KEY, price INTEGER, src TEXT, saved INTEGER)');
const vendorKey = (id, name) => (id ? 'i' + id : 'n' + String(name || '').trim().toLowerCase());
const vendorOnline = (id) => cached(`vendor:${id}`, 24 * 3600e3, async () => {
  const t = await api(`/item/${id}/tooltip?loc=en`);
  return (t.lines || []).find((l) => l.k === 'money')?.m ?? null;
});
function saveVendor(id, name, price, src) {
  db.prepare('INSERT INTO vendor_prices(key, price, src, saved) VALUES(?,?,?,?) ON CONFLICT(key) DO UPDATE SET price = excluded.price, src = excluded.src, saved = excluded.saved')
    .run(vendorKey(id, name), price, src, Date.now());
}
// A price the user typed wins; otherwise the saved online price; otherwise look it up online and keep it.
async function vendorInfo(id, name) {
  const row = db.prepare('SELECT price, src FROM vendor_prices WHERE key = ?').get(vendorKey(id, name));
  if (row) return row;
  if (!id) return { price: null, src: null };
  const b = await bzVendor(id).catch(() => undefined); // Blizzard's own item data first
  if (b !== undefined && b !== null) { saveVendor(id, name, b, 'blizzard'); return { price: b, src: 'blizzard' }; }
  const p = await vendorOnline(id).catch(() => null);
  if (p != null) saveVendor(id, name, p, 'online');
  return { price: p, src: p != null ? 'online' : null };
}
// Vendor sell price of one item from Blizzard's item data. null = Blizzard does not know the item.
async function bzVendor(id) {
  const t = await bzToken(), region = cfg.home.region;
  // Forever's own item data first; about a quarter of the items are missing there and are read from the
  // Classic Era data instead, which carries the same vendor prices (checked against Umbral Market's tooltips).
  for (const ns of [`static-forever-${region}`, `static-classic1x-${region}`]) {
    let found;
    for (let attempt = 0; attempt < 3 && found === undefined; attempt++) {
      const r = await fetchFor(20, `https://${region}.api.blizzard.com/data/wow/item/${id}?namespace=${ns}&locale=en_US`, { headers: { Authorization: 'Bearer ' + t } });
      if (r.status === 429) { await new Promise((ok) => setTimeout(ok, 2000)); continue; }
      if (r.status === 404) { found = null; break; }
      if (!r.ok) throw new Error(`Blizzard answered ${r.status} for item ${id}`);
      found = (await r.json()).sell_price ?? null;
    }
    if (found === undefined) throw new Error('Blizzard is rate-limiting item lookups');
    if (found != null) return found;
  }
  return null;
}
// Fetch the vendor price of every item the scanner knows, a few at a time, and keep them. Runs in the background;
// later runs only fetch items that are new. Prices the user typed are never overwritten.
const vendorFill = { running: false, done: 0, total: 0, failed: 0 };
async function fillVendorPrices() {
  if (!bz || vendorFill.running) return;
  const ids = db.prepare("SELECT id FROM items WHERE 'i' || id NOT IN (SELECT key FROM vendor_prices WHERE src IN ('blizzard', 'you', 'unknown'))").all().map((r) => r.id);
  if (!ids.length) return;
  Object.assign(vendorFill, { running: true, done: 0, total: ids.length, failed: 0 });
  console.log(`[vendor] fetching vendor prices for ${ids.length} items from Blizzard`);
  let next = 0;
  const worker = async () => {
    while (next < ids.length) {
      const id = ids[next++];
      try {
        const p = await bzVendor(id);
        if (p != null) saveVendor(id, '', p, 'blizzard');
        else if (!db.prepare('SELECT 1 FROM vendor_prices WHERE key = ?').get('i' + id)) saveVendor(id, '', null, 'unknown'); // do not ask again
      } catch { vendorFill.failed++; }
      vendorFill.done++;
    }
  };
  try { await Promise.all(Array.from({ length: 6 }, worker)); } finally { vendorFill.running = false; }
  console.log(`[vendor] done: ${vendorFill.done - vendorFill.failed} of ${ids.length} fetched${vendorFill.failed ? `, ${vendorFill.failed} failed and will be retried` : ''}`);
}
// Vendor prices already saved, by item id, for the scanner.
function vendorMap() {
  return new Map(db.prepare("SELECT key, price FROM vendor_prices WHERE key LIKE 'i%' AND price IS NOT NULL").all().map((r) => [+r.key.slice(1), r.price]));
}
// Gold you could spend now, counted like "Free gold" on the page, and the most to have in one item: cfg.itemLimit, or
// LIMIT_SHARE of what everything is worth. null = no gold was ever entered or read, so nothing is known.
const LIMIT_SHARE = 0.15;
function purse(rows) {
  const now = Date.now(), moves = db.prepare('SELECT SUM(amount) a, COUNT(*) n FROM gold_moves').get(), seen = db.prepare('SELECT diff FROM gold_seen ORDER BY day DESC LIMIT 1').get();
  if (!moves.n && !seen) return { worth: null, free: null, limit: cfg.itemLimit ?? null, own: cfg.itemLimit != null };
  let done = 0, out = 0;
  for (const t of rows) {
    const k = t.qty || 1, cost = (t.buy_price || 0) * k, failed = t.status === 'expired' || t.status === 'cancelled';
    if (t.status === 'sold') done += t.buy_price == null ? 0 : Math.round((t.list_price * (1 - (cfg.cuts[t.sell_house] ?? 0.05)) - t.buy_price) * k) || 0; // without a buy price the gain is unknown, not the whole sale
    else if (t.pending) out += cost + (t.deposit || 0);
    else { if (failed) done -= t.deposit || 0; if (!t.relisted) out += cost; if (t.status === 'listed') out += t.deposit || 0; }
  }
  const worth = (moves.a || 0) + (seen?.diff || 0) + done;
  return { worth, free: worth - out, limit: cfg.itemLimit ?? Math.max(0, Math.round(worth * LIMIT_SHARE)), own: cfg.itemLimit != null };
}
const vendorSell = async (id, name) => (await vendorInfo(id, name)).price;
// Deposit for one auction = vendor price x a rate for the house and the auction length.
// Goods cost the same on every house. Gear costs 5 times this on neutral: see feeOf and listFees, which match every
// listing in the addon's log. Override in config.json: "depositRates": { "neutral": { "8": 1 } }.
const DURATIONS = [2, 8, 24];
const DEPOSIT_RATES = { neutral: { 2: 0.05, 8: 0.2, 24: 0.6 }, horde: { 2: 0.05, 8: 0.2, 24: 0.6 }, alliance: { 2: 0.05, 8: 0.2, 24: 0.6 } };
const depositRate = (house, hours) => cfg.depositRates?.[house]?.[hours] ?? DEPOSIT_RATES[house]?.[hours] ?? DEPOSIT_RATES.neutral[24];
async function depositFor(itemId, house, hours = 24, name) {
  const f = await listFees(itemId, name).catch(() => null);
  return f?.fees?.[house]?.[DURATIONS.includes(+hours) ? +hours : 24] ?? null;
}
// What listing one item costs on every house and for every length, and what a vendor pays for it.
// Gear (sold as single pieces, kind 0) costs 5x on neutral: 0.25 / 1 / 3 x vendor price. This gives the game's own figure
// for every listing in the addon's log (checked 2026-12-25). Without a known vendor price it is worked back from a past listing.
async function listFees(id, name) {
  const mult = (gear, h) => (gear && h === 'neutral' ? 5 : 1);
  const past = id ? db.prepare("SELECT data FROM ah_events WHERE kind = 'L' AND json_extract(data, '$.item_id') = ?").all(id).map((r) => JSON.parse(r.data)).filter((x) => x.charged != null && x.house && DURATIONS.includes(x.hours)).map((x) => ({ h: x.house, k: x.hours, c: x.charged / (x.qty || 1) })) : [];
  let v = await vendorSell(id, name).catch(() => null), gear = null, guess = false;
  if (id) for (const f of [cfg.buy, cfg.sell]) { const r = db.prepare('SELECT MAX(kind) k FROM bz_live INDEXED BY bz_live_item WHERE hk = ? AND item_id = ?').get((await homeHk(f)).hk, id); if (r?.k != null) gear = r.k === 0; }
  const n = past.find((x) => x.h === 'neutral');
  if (gear == null && v > 1 && n) gear = n.c / (v * depositRate(n.h, n.k)) > 3;
  if (gear != null) {
    const p = past.filter((x) => x.c > 1).sort((a, b) => depositRate(b.h, b.k) * mult(gear, b.h) - depositRate(a.h, a.k) * mult(gear, a.h))[0]; // the longest and dearest one is the most exact
    const r = p && depositRate(p.h, p.k) * mult(gear, p.h);
    if (p && (v == null || (p.c > 10 && Math.abs(p.c - v * r) > Math.max(1, p.c * 0.05)))) { v = Math.round(p.c / r); guess = true; } // the saved vendor price can be wrong, the game's charge is not
  }
  const fees = v == null ? null : Object.fromEntries(FACTIONS.map((h) => [h, Object.fromEntries(DURATIONS.map((k) => [k, Math.max(1, Math.floor(v * depositRate(h, k) * mult(gear, h) + 1e-6))]))]));
  return { vendor: v, guess, gear, fees };
}
// A vendor price typed with a listing is kept, so it is asked for only once per item.
function typedVendor(b, id, name) {
  if (b.vendor == null || b.vendor === '') return;
  const p = Math.round(+b.vendor);
  if (p >= 0 && Number.isFinite(p)) saveVendor(id, name, p, 'you');
}
function cleanTrade(b, partial) {
  const o = {};
  const int = (v) => (v == null || v === '' ? null : Math.max(0, Math.round(+v)));
  if ('item' in b || !partial) o.item = String(b.item || '').trim().slice(0, 80);
  if ('item_id' in b) o.item_id = int(b.item_id);
  if ('qty' in b || !partial) o.qty = Math.max(1, int(b.qty) || 1);
  for (const k of ['buy_house', 'sell_house']) if (k in b) o[k] = FACTIONS.includes(b[k]) || (k === 'sell_house' && b[k] === 'vendor') ? b[k] : null;
  for (const k of ['buy_price', 'list_price', 'deposit']) if (k in b) o[k] = int(b[k]);
  if ('status' in b || !partial) o.status = TRADE_STATUS.includes(b.status) ? b.status : 'holding';
  if ('note' in b) o.note = String(b.note || '').slice(0, 200);
  if ('hours' in b) o.hours = DURATIONS.includes(+b.hours) ? +b.hours : null;
  if ('relisted' in b) o.relisted = b.relisted ? 1 : 0;
  return o;
}
// Taken out of the inventory by hand, because the user keeps the item: no longer stock and its price counts nowhere.
// 'kept' = a purchase, 'ignored' = something the addon saw that was never logged. A failed auction stays a failed
// auction, because its deposit is really lost, and gets relisted = 2. All of them can be put back.
const KEPT = "(status IN ('kept', 'ignored') OR relisted = 2)";
// What a kept piece cost left the trading gold when it was bought. The gold readings since then get that difference at once,
// so neither the free gold nor the check of the books waits for the next export.
const shiftKept = (r, n, sign) => { if (r.buy_price) db.prepare('UPDATE gold_seen SET diff = diff - ? WHERE t >= ?').run(sign * r.buy_price * n, r.created / 1000); };
function keepItem(b) {
  const id = Number.isInteger(b.item_id) ? b.item_id : null, name = String(b.item || '');
  let left = Math.max(1, Math.min(10000, Math.round(+b.qty) || 1));
  const same = id ? 'item_id = ?' : 'item_id IS NULL AND item = ?', key = id || name;
  const copy = (r, f) => { const x = { ...r, ...f }; delete x.id; const k = Object.keys(x); db.prepare(`INSERT INTO trades(${k.join(', ')}) VALUES(${k.map(() => '?').join(', ')})`).run(...k.map((c) => x[c])); };
  db.exec('BEGIN IMMEDIATE');
  try {
    // the newest purchase first, then auctions that came back unsold
    const rows = db.prepare(`SELECT * FROM trades WHERE ${same} AND ${NOT_OWN} AND (status = 'holding' OR (status IN ('expired', 'cancelled') AND COALESCE(relisted, 0) = 0)) ORDER BY status = 'holding' DESC, created DESC, id DESC`).all(key);
    for (const r of rows) {
      if (!left) break;
      const q = r.qty || 1, n = Math.min(q, left), held = r.status === 'holding';
      left -= n;
      shiftKept(r, n, 1);
      if (n === q) db.prepare(held ? "UPDATE trades SET status = 'kept', closed = ? WHERE id = ?" : 'UPDATE trades SET relisted = 2 WHERE id = ?').run(...(held ? [Date.now(), r.id] : [r.id]));
      else { // only part of a row of several pieces
        if (held) db.prepare('UPDATE trades SET qty = ? WHERE id = ?').run(q - n, r.id);
        else { db.prepare('UPDATE trades SET relisted = 1 WHERE id = ?').run(r.id); copy(r, { created: Date.now(), qty: q - n, status: 'holding', closed: null, relisted: null, list_price: null, deposit: null, listed_at: null, seen_scan: null, auction_id: null }); }
        copy(r, { qty: n, status: 'kept', closed: Date.now(), relisted: null, list_price: null, deposit: null, listed_at: null, seen_scan: null, auction_id: null });
      }
    }
    if (!rows.length && id) { // seen by the addon, never logged
      const seen = db.prepare('SELECT items FROM ah_stock').all().reduce((a, s) => a + (JSON.parse(s.items)[id] || []).reduce((x, y) => x + y, 0), 0);
      const off = db.prepare(`SELECT COALESCE(SUM(qty), 0) n FROM trades WHERE item_id = ? AND ${KEPT}`).get(id).n;
      const n = Math.min(left, seen - off);
      if (n > 0) copy({}, { created: Date.now(), closed: Date.now(), item_id: id, item: name.slice(0, 80), qty: n, status: 'ignored', note: '' });
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
// The user's own auctions (own = 1): things they made or owned, sold on the side. The import goes on following them, so
// their listing, sale, cancel and mail are all accounted for, but they are left out of the trades, the profit and the figures.
// What they bring is gold from outside, like gold put in.
const NOT_OWN = 'own IS NOT 1';
function markOwn(ids, on) {
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const id of ids.slice(0, 10000)) {
      const r = Number.isInteger(id) && db.prepare("SELECT * FROM trades WHERE id = ? AND status IN ('listed', 'sold', 'expired', 'cancelled')").get(id);
      if (!r || !!r.own === on) continue;
      db.prepare('UPDATE trades SET own = ? WHERE id = ?').run(on ? 1 : null, id);
      // what the row added to the trading gold, taken off the readings since (settleGold works out the newest one itself)
      const q = r.qty || 1, cost = r.relisted ? 0 : (r.buy_price || 0) * q, dep = r.deposit || 0;
      const steps = [[r.created, -cost], [r.listed_at || r.created, -dep]];
      if (r.status === 'sold') steps.push([r.closed || r.created, cost + dep + (r.list_price != null && r.buy_price != null ? Math.round((r.list_price * (1 - (cfg.cuts[r.sell_house] ?? 0.05)) - r.buy_price) * q) : 0)]);
      for (const [t, c] of steps) if (c) for (const table of ['gold_seen', 'gold_step']) db.prepare(`UPDATE ${table} SET diff = diff + ? WHERE t >= ?`).run(on ? c : -c, t / 1000);
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
// An auction the game shows but the trades do not, because its row was deleted: taken up again from the log as the user's own.
function adoptOwn(b) {
  const up = db.prepare('SELECT items FROM ah_up WHERE who = ? AND house = ?').get(String(b.who), String(b.house)), live = new Set(JSON.parse(up?.items || '[]').filter((i) => i[0] === b.item_id).map((i) => i[3]));
  let n = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const ev of db.prepare("SELECT uid, t, data, rows FROM ah_events WHERE kind = 'L' AND who = ? AND t > ?").all(String(b.who), Math.floor(Date.now() / 1000) - 4 * 86400)) {
      const e = JSON.parse(ev.data), ids = (e.auctions || '').split(',').filter(Boolean).map(Number);
      if (e.item_id !== b.item_id || e.house !== b.house || !ids.some((a) => live.has(a))) continue;
      const dep = share(e.charged || 0, e.qty);
      const rows = JSON.parse(ev.rows || '[]').map((id, i) => {
        const r = tradeRow(id);
        if (r && r.item_id === e.item_id) return id; // still there; a number can have gone to another row since
        n++;
        return Number(db.prepare("INSERT INTO trades(created, item_id, item, qty, sell_house, list_price, deposit, status, note, hours, listed_at, auction_id, own) VALUES(?,?,?,1,?,?,?,'listed','',?,?,?,1)")
          .run(e.t * 1000, e.item_id, e.name, e.house, e.unit, dep[i] ?? null, e.hours, e.t * 1000, (ids.length === e.qty ? ids[i] : ids[0]) || null).lastInsertRowid);
      });
      db.prepare("UPDATE ah_events SET rows = ?, result = 'done', note = NULL WHERE uid = ?").run(JSON.stringify(rows), ev.uid);
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  if (!n) throw new Error('Its listing is not in the log, so it cannot be taken up here. Paste a new export from the game.');
}
function unkeepItem(id) {
  const r = db.prepare("SELECT * FROM trades WHERE id = ? AND (status = 'kept' OR relisted = 2)").get(id);
  if (r) shiftKept(r, r.qty || 1, -1);
  db.prepare("DELETE FROM trades WHERE id = ? AND status = 'ignored'").run(id);
  db.prepare("UPDATE trades SET status = 'holding', closed = NULL WHERE id = ? AND status = 'kept'").run(id);
  db.prepare('UPDATE trades SET relisted = 0 WHERE id = ? AND relisted = 2').run(id);
}
// Sold to a vendor: exactly these pieces, held ones or failed auctions that are still mine. A failed auction stays in the
// log with its lost deposit and the sale gets a row of its own. A gold reading from after the sale already holds the
// vendor's gold as a difference, so it is taken off there. t = when it was sold (ms).
function vendorSale(b) {
  const price = Math.round(+b.price), t = Number.isFinite(+b.t) && +b.t > 0 ? Math.min(+b.t, Date.now()) : Date.now(), ids = (Array.isArray(b.ids) ? b.ids : []).slice(0, 10000).filter(Number.isInteger);
  if (!(price > 0) || !ids.length) throw new Error('The pieces and the price a vendor paid for one are needed.');
  let got = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const id of ids) {
      const o = db.prepare("SELECT * FROM trades WHERE id = ? AND (status = 'holding' OR (status IN ('expired', 'cancelled') AND COALESCE(relisted, 0) = 0))").get(id);
      if (!o) continue;
      if (o.status === 'holding') db.prepare("UPDATE trades SET status = 'sold', sell_house = 'vendor', list_price = ?, deposit = 0, closed = ?, listed_at = NULL WHERE id = ?").run(price, t, id);
      else {
        db.prepare("INSERT INTO trades(created, item_id, item, qty, buy_house, buy_price, sell_house, list_price, deposit, status, note, closed) VALUES(?,?,?,?,?,?,'vendor',?,0,'sold','',?)").run(t, o.item_id, o.item, o.qty, o.buy_house, o.buy_price, price, t);
        db.prepare('UPDATE trades SET relisted = 1 WHERE id = ?').run(id);
      }
      got += price * (o.qty || 1);
    }
    db.prepare('UPDATE gold_seen SET diff = diff - ? WHERE t >= ?').run(got, t / 1000);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
// Back to a held piece, for a vendor sale booked by mistake.
function undoVendorSale(ids) {
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const id of ids.slice(0, 10000)) {
      const o = Number.isInteger(id) && db.prepare("SELECT * FROM trades WHERE id = ? AND status = 'sold' AND sell_house = 'vendor'").get(id);
      if (!o) continue;
      db.prepare("UPDATE trades SET status = 'holding', sell_house = NULL, list_price = NULL, deposit = NULL, closed = NULL WHERE id = ?").run(id);
      db.prepare('UPDATE gold_seen SET diff = diff + ? WHERE t >= ?').run(o.list_price * (o.qty || 1), o.closed / 1000);
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
// Which character has each listed auction up (r.who): from the log, else the only character with auctions on that house.
function nameOwners(rows) {
  const owner = new Map(), at = {};
  for (const e of db.prepare("SELECT who, rows FROM ah_events WHERE kind = 'L' AND t > ? ORDER BY seq").all(Math.floor(Date.now() / 1000) - 4 * 86400)) for (const id of JSON.parse(e.rows || '[]')) owner.set(id, e.who);
  for (const u of db.prepare('SELECT who, house FROM ah_up').all()) (at[u.house] ??= []).push(u.who);
  for (const r of rows) if (r.status === 'listed') r.who = owner.get(r.id) ?? (at[r.sell_house]?.length === 1 ? at[r.sell_house][0] : null);
}
// Pieces listed at each price of one item, and the items sold by the unit: read once per scan of the order book.
const levelsKept = new Map();
let unitsKept = null;
function priceLevels(hk, id, scan) {
  const k = `${hk}|${id}`, was = levelsKept.get(k);
  if (was?.scan === scan) return was.at;
  const at = new Map(db.prepare('SELECT price, SUM(qty) q FROM bz_live INDEXED BY bz_live_item WHERE hk = ? AND item_id = ? GROUP BY price').all(hk, id).map((r) => [r.price, r.q]));
  levelsKept.set(k, { scan, at });
  return at;
}
function unitItems() {
  const key = db.prepare("SELECT group_concat(k) k FROM (SELECT hk || MAX(scan) k FROM bz_scans GROUP BY hk)").get().k;
  if (unitsKept?.key !== key) unitsKept = { key, ids: new Set(db.prepare('SELECT DISTINCT item_id FROM bz_live WHERE kind = 1').all().map((r) => r.item_id)) };
  return unitsKept.ids;
}
async function listTrades() {
  const rev = `${BOOT}.${tradesRev}`; // taken before reading, so a change made meanwhile is noticed by the next check
  const all = db.prepare("SELECT * FROM trades WHERE status IS NOT 'kept' AND status IS NOT 'ignored' ORDER BY id DESC").all();
  const kept = db.prepare(`SELECT id, item_id, item, qty, buy_price, status, closed FROM trades WHERE ${KEPT} ORDER BY closed DESC, id DESC`).all();
  const pending = pendingSales(all), game = gameCheck(all);
  nameOwners(all);
  const rows = all.filter((r) => !r.own);
  const own = all.filter((r) => r.own && r.relisted !== 1).map((r) => ({ id: r.id, item_id: r.item_id, item: r.item, qty: r.qty, status: r.status, list_price: r.list_price, sell_house: r.sell_house, hours: r.hours, created: r.created, listed_at: r.listed_at, closed: r.closed, pending: r.pending, who: r.who }));
  const back = {}; // current prices per fallback house
  const vend = new Map(); // what a vendor pays for one, per item
  for (const t of rows) { const k = vendorKey(t.item_id, t.item); if (!vend.has(k)) vend.set(k, await vendorSell(t.item_id, t.item).catch(() => null)); }
  // Hundreds of rows share the same few items and prices, so each question to the order book is asked once per request.
  const byUnit = unitItems(), lastRead = new Map();
  const maxScan = db.prepare('SELECT MAX(scan) m FROM bz_scans WHERE hk = ?');
  for (const t of rows) { // for listed rows: is an auction at exactly this price still on the order book?
    t.vendor = vend.get(vendorKey(t.item_id, t.item)) ?? null;
    // Fallback if it never sells where it is listed: the lowest price now on the house it was bought on.
    t.backHouse = t.buy_house && t.buy_house !== t.sell_house ? t.buy_house : cfg.buy;
    t.backPrice = null;
    if (t.item_id) {
      try {
        back[t.backHouse] ??= await nowItems(cfg.home.region, cfg.home.set, t.backHouse);
        t.backPrice = back[t.backHouse].items.get(t.item_id)?.minp ?? null;
        t.backScan = back[t.backHouse].items.get(t.item_id)?.live || back[t.backHouse].scanned || back[t.backHouse].ts || null;
      } catch { /* prices not available right now */ }
    }
    // Lowest price now on the house it is listed on, to show how far it has been undercut.
    t.sellLow = null;
    if (t.item_id && t.sell_house && t.status === 'listed') {
      try {
        back[t.sell_house] ??= await nowItems(cfg.home.region, cfg.home.set, t.sell_house);
        t.sellLow = back[t.sell_house].items.get(t.item_id)?.minp ?? null;
        t.sellScan = back[t.sell_house].items.get(t.item_id)?.live || back[t.sell_house].scanned || back[t.sell_house].ts || null;
      } catch { /* prices not available right now */ }
    }
    t.onBook = null;
    t.stacks = t.status === 'listed' && t.item_id ? byUnit.has(t.item_id) : null; // sold by the unit, not as single pieces like gear
    if (t.status === 'listed' && t.item_id && t.list_price && t.sell_house) {
      try {
        const { hk } = await homeHk(t.sell_house);
        if (!lastRead.has(hk)) lastRead.set(hk, maxScan.get(hk).m || null);
        t.bookScan = lastRead.get(hk); // when the order book was last read
        if (t.bookScan) {
          t.onBook = priceLevels(hk, t.item_id, t.bookScan).get(t.list_price) || 0;
        }
      } catch { /* house not tracked */ }
    }
  }
  // Possibly sold: the feed has no seller names, so compare how many auctions of mine are logged at a price with how
  // many auctions (anyone's) the last scan still shows at exactly that price. Any shortfall means that many of mine
  // are gone: sold, or expired if their time is up. The oldest rows are flagged first.
  const atPrice = new Map();
  for (const t of rows) {
    t.maybeSold = false; t.maybeExpired = false;
    if (t.status !== 'listed' || t.pending || t.onBook == null || !t.bookScan || (t.listed_at || t.created) > t.bookScan * 1000) continue;
    const k = `${t.sell_house}:${t.item_id}:${t.list_price}`;
    (atPrice.get(k) || atPrice.set(k, []).get(k)).push(t);
  }
  // Blizzard's feed does not carry every auction (some that are live in game are
  // missing from it), so "not on the book" alone proves nothing. A row is only flagged once the feed HAS shown all of
  // the user's auctions at that price in an earlier scan (seen_scan) and now shows fewer.
  const markSeen = db.prepare('UPDATE trades SET seen_scan = ? WHERE id = ?');
  for (const g of atPrice.values()) {
    g.sort((a, b) => a.created - b.created || a.id - b.id);
    const mine = g.reduce((a, t) => a + (t.qty || 1), 0);
    let gone = mine - g[0].onBook;
    for (const t of g) t.mineAtPrice = g.length;
    if (gone <= 0) { for (const t of g) if (t.seen_scan !== t.bookScan) { markSeen.run(t.bookScan, t.id); t.seen_scan = t.bookScan; } continue; }
    for (const t of g) {
      if (!t.seen_scan) { t.notInFeed = true; continue; } // never visible in the feed: cannot be tracked
      if (gone <= 0) continue;
      gone -= t.qty || 1;
      if (Date.now() > (t.listed_at || t.created) + (t.hours || 24) * 3600e3) t.maybeExpired = true; else t.maybeSold = true;
    }
  }
  ownSales.mark(rows, byUnit);
  const rates = {}; for (const f of FACTIONS) { rates[f] = {}; for (const h of DURATIONS) rates[f][h] = depositRate(f, h); }
  // what the addon last saw on each character, only for items that are in the trade log
  const mine = new Set(rows.map((t) => t.item_id).filter(Boolean));
  const stock = db.prepare('SELECT * FROM ah_stock ORDER BY who').all().map((r) => ({ who: r.who, at: [r.bags_t, r.bank_t, r.mail_t], items: Object.fromEntries(Object.entries(JSON.parse(r.items)).filter(([id]) => mine.has(+id))) }));
  const tests = similar.running(); // items being tested, with their prices, so a buy can be suggested at once
  const have = new Set([...Object.keys(tests).map(Number), ...rows.map((t) => t.item_id), ...stock.flatMap((x) => Object.keys(x.items).map(Number))]);
  const sellBook = have.size ? await nowItems(cfg.home.region, cfg.home.set, cfg.sell).catch(() => null) : null;
  const sellNow = Object.fromEntries([...have].filter(Boolean).map((id) => [id, sellBook?.items?.get(id)?.minp ?? null]));
  // the lowest price of each of those items on both houses, to compare where to sell
  const houseNow = {};
  for (const f of have.size ? [cfg.buy, cfg.sell] : []) { const b = await nowItems(cfg.home.region, cfg.home.set, f).catch(() => null); houseNow[f] = Object.fromEntries([...have].filter(Boolean).map((id) => [id, b?.items?.get(id)?.minp ?? null])); }
  return { purse: purse(rows), tests, houseNow, cuts: cfg.cuts, statuses: TRADE_STATUS, durations: DURATIONS, depositRates: rates, trades: rows, pending, game, books: books(rows, game), gear: [...gearIds()].filter((id) => mine.has(id)), upRead: db.prepare('SELECT MAX(t) m FROM ah_up').get().m, kept, own, stock, sellHouse: cfg.sell, sellNow, gold: db.prepare('SELECT * FROM gold_moves ORDER BY t, id').all(), goldDue: db.prepare('SELECT * FROM gold_due ORDER BY t, id').all(), goldSeen: db.prepare('SELECT t, diff FROM gold_seen ORDER BY day').all(), wallets: db.prepare('SELECT * FROM ah_gold ORDER BY who').all(), capital: cfg.capital || [], rev };
}

// The page, the profile totals and the work list all ask for this at the same moment, so one answer serves them all. It is
// used again only while nothing was written to the database, no setting or price changed, and for 15 seconds at most.
let tradesKept = null;
const tradesKey = () => [db.prepare('SELECT total_changes() c').get().c, db.prepare('PRAGMA data_version').get().data_version, tradesRev, stateRev(agesSeen)].join('|');
function tradesText() {
  const key = tradesKey();
  if (tradesKept?.key === key && Date.now() - tradesKept.at < 15e3) return tradesKept.text;
  const mine = { key, at: Date.now() };
  mine.text = listTrades().then((x) => JSON.stringify(x));
  mine.text.catch(() => { if (tradesKept === mine) tradesKept = null; });
  return (tradesKept = mine).text;
}

// ---------- trade log from the game ----------
// The WoWF Auction Log addon writes down purchases, listings, cancels and collected auction mail. Its text is pasted into
// the page and applied to the trade log. Every event has its own id and is applied once. What cannot be matched with
// certainty is kept as "open" and reported, never guessed. Each import can be undone while its rows are unchanged.
db.exec(`CREATE TABLE IF NOT EXISTS ah_events(uid TEXT PRIMARY KEY, seq INTEGER, t INTEGER, who TEXT, kind TEXT, data TEXT, import_id INTEGER, result TEXT, note TEXT, rows TEXT);
CREATE TABLE IF NOT EXISTS ah_imports(id INTEGER PRIMARY KEY, t INTEGER, log_start INTEGER, changed TEXT, inserted TEXT, after TEXT, undone INTEGER);
CREATE TABLE IF NOT EXISTS ah_stock(who TEXT PRIMARY KEY, bags_t INTEGER, bank_t INTEGER, mail_t INTEGER, items TEXT);
CREATE TABLE IF NOT EXISTS ah_pending(who TEXT, house TEXT, auction INTEGER, item_id INTEGER, qty INTEGER, amount INTEGER, due INTEGER);
CREATE TABLE IF NOT EXISTS ah_up(who TEXT, house TEXT, t INTEGER, items TEXT, PRIMARY KEY(who, house));
CREATE TABLE IF NOT EXISTS ah_checked(id INTEGER PRIMARY KEY, t INTEGER);
CREATE TABLE IF NOT EXISTS ah_gold(who TEXT PRIMARY KEY, t INTEGER, amount INTEGER, mail INTEGER);
CREATE TABLE IF NOT EXISTS gold_seen(day TEXT PRIMARY KEY, t INTEGER, diff INTEGER);
CREATE TABLE IF NOT EXISTS gold_step(t INTEGER PRIMARY KEY, diff INTEGER, have TEXT);
CREATE TABLE IF NOT EXISTS ah_pending_seen(who TEXT, house TEXT, t INTEGER, PRIMARY KEY(who, house))`); // what each character has, and what it sold with the gold still on its way, as last seen by the addon
const AH_FIELDS = {
  B: ['house', '#item_id', '#qty', '#total'], L: ['house', '#item_id', '#qty', '#unit', '#bid', '#hours', '#quote', '#charged', 'auctions'],
  C: ['house', '#auction', '#item_id', '#qty', '#price', '#cost'], S: ['#arrived', '#qty', '#bid', '#buyout', '#deposit', '#cut', '#money'],
  E: ['#arrived', '#item_id', '#qty'], X: ['#arrived', '#item_id', '#qty'], W: ['#arrived', '#item_id', '#qty', '#invoiceQty', '#bid'],
};
function parseAhLog(text) {
  const m = /^WFA1;(\d{9,11});(.*);END(\d+)$/.exec(String(text || '').replace(/[\r\n]+/g, '').trim());
  if (!m) return { error: 'That is not a complete log from the addon. Press Export to clipboard in game and copy it again.' };
  const events = [], stock = [], pending = [], up = [], gold = [];
  for (const line of m[2].split(';')) {
    if (line.startsWith('I:')) { // I:<character>:<bags, bank, mailbox read at>:<item>=<bags>/<bank>/<mailbox>,...
      const x = /^I:([^:]{1,60}):(\d{0,11}):(\d{0,11}):(\d{0,11}):((?:\d{1,9}=\d{1,7}\/\d{1,7}\/\d{1,7}(?:,|$))*)$/.exec(line);
      if (!x) return { error: 'The log is damaged. Copy it again from the addon.' };
      stock.push({ who: x[1], at: [+x[2], +x[3], +x[4]], items: Object.fromEntries(x[5].split(',').filter(Boolean).map((i) => { const [id, n] = i.split('='); return [id, n.split('/').map(Number)]; })) });
      continue;
    }
    if (line.startsWith('P:')) { // P:<character>:<house>:<read at>:<item>=<number>/<incoming amount>/<gold arrives at>/<auction>,...
      const x = /^P:([^:]{1,60}):(horde|alliance|neutral):(\d{9,11}):((?:\d{1,9}=\d{1,7}\/\d{1,12}\/\d{9,11}\/\d{0,14}(?:,|$))*)$/.exec(line);
      if (!x) return { error: 'The log is damaged. Copy it again from the addon.' };
      pending.push({ who: x[1], house: x[2], at: +x[3], items: x[4].split(',').filter(Boolean).map((i) => { const [id, qty, amount, due, auction] = i.split(/[=/]/).map(Number); return { id, qty, amount, due, auction }; }) });
      continue;
    }
    if (line.startsWith('G:')) { // G:<character>:<read at>:<gold in hand>:<own gold on its way or in the mailbox>, from addon 1.6 on
      const x = /^G:([^:]{1,60}):(\d{9,11}):(\d{1,12}):(\d{1,12})$/.exec(line);
      if (!x) return { error: 'The log is damaged. Copy it again from the addon.' };
      // addons 1.8 to 1.11 wrote a single 0 at every logout and /reload, whatever the character had: counted, not used. Since 1.12 no gold at all is 00
      gold.push({ who: x[1], at: +x[2], amount: +x[3], mail: +x[4], unread: x[3] === '0' });
      continue;
    }
    if (line.startsWith('A:')) { // A:<character>:<house>:<read at>:<item>=<number>/<price>/<auction>,... what is still up, from addon 1.5 on
      const x = /^A:([^:]{1,60}):(horde|alliance|neutral):(\d{9,11}):((?:\d{1,9}=\d{1,7}\/\d{1,12}\/\d{0,14}(?:,|$))*)$/.exec(line);
      if (!x) return { error: 'The log is damaged. Copy it again from the addon.' };
      up.push({ who: x[1], house: x[2], at: +x[3], items: x[4].split(',').filter(Boolean).map((i) => i.split(/[=/]/).map(Number).slice(0, 4)), auctions: x[4].split(',').map((i) => +i.split('/')[2]).filter(Boolean) });
      continue;
    }
    const p = line.split(':'), kind = p[4], F = AH_FIELDS[kind];
    if (!F || p.length < 6 + F.length || !/^\d+$/.test(p[0]) || !/^[0-9a-z]+\.\d+$/.test(p[1]) || !/^\d{9,11}$/.test(p[2])) return { error: 'The log is damaged. Copy it again from the addon.' };
    const e = { seq: +p[0], uid: p[1], t: +p[2], who: p[3].slice(0, 40), kind };
    for (const [i, f] of F.entries()) {
      const v = p[5 + i];
      if (f[0] !== '#') e[f] = v;
      else if (!/^\d{0,14}$/.test(v)) return { error: 'The log is damaged. Copy it again from the addon.' };
      else e[f.slice(1)] = v === '' ? null : +v;
    }
    e.name = p.slice(5 + F.length).join(':').trim().slice(0, 80); // a name can contain a colon
    events.push(e);
  }
  if (events.length + stock.length + pending.length + up.length + gold.length !== +m[3]) return { error: 'The log is not complete. Copy it again from the addon.' };
  return { start: +m[1], events, stock, pending, up, gold: gold.filter((g) => !g.unread) };
}
// An amount shared over n units so that the parts add up exactly.
const share = (total, n) => Array.from({ length: n }, (_, i) => Math.floor(total / n) + (i < total % n ? 1 : 0));
const tradeRow = (id) => db.prepare('SELECT * FROM trades WHERE id = ?').get(id);
const sameRow = (a, b) => !!a && !!b && ['status', 'buy_price', 'list_price', 'sell_house', 'deposit', 'hours', 'closed', 'relisted', 'listed_at', 'note', 'item', 'qty', 'own'].every((k) => (a[k] ?? null) === (b[k] ?? null));

// Keeps the newest count of each place, so pasting an older log changes nothing.
function saveStock(stock) {
  let changed = 0;
  for (const s of stock) {
    const old = db.prepare('SELECT * FROM ah_stock WHERE who = ?').get(s.who), was = old ? JSON.parse(old.items) : {}, wasAt = old ? [old.bags_t, old.bank_t, old.mail_t] : [0, 0, 0];
    const newer = [0, 1, 2].map((i) => s.at[i] > (wasAt[i] || 0));
    if (!newer.some(Boolean)) continue;
    const items = {};
    for (const id of new Set([...Object.keys(was), ...Object.keys(s.items)])) {
      const n = [0, 1, 2].map((i) => (newer[i] ? s.items[id] : was[id])?.[i] || 0);
      if (n.some(Boolean)) items[id] = n;
    }
    const at = [0, 1, 2].map((i) => (newer[i] ? s.at[i] : wasAt[i] || 0));
    db.prepare('INSERT OR REPLACE INTO ah_stock VALUES(?,?,?,?,?)').run(s.who, ...at, JSON.stringify(items));
    changed++;
  }
  if (changed) tradesRev++;
  return changed;
}

// ---------- sold, gold still on its way ----------
// The game shows a sold auction for about an hour, until its mail comes. Those are kept apart from the trade log: a trade
// only counts as sold once its mail is collected. The newest list of each character and house replaces the one before,
// except for sales whose gold was due by then: they have left the game's list and wait in the mailbox.
function savePending(lists) {
  let changed = 0;
  for (const p of lists) {
    if (p.at <= (db.prepare('SELECT t FROM ah_pending_seen WHERE who = ? AND house = ?').get(p.who, p.house)?.t || 0)) continue;
    db.prepare('INSERT OR REPLACE INTO ah_pending_seen VALUES(?,?,?)').run(p.who, p.house, p.at);
    db.prepare('DELETE FROM ah_pending WHERE who = ? AND house = ? AND (due > ? OR due < ?)').run(p.who, p.house, p.at, p.at - 31 * 86400); // mail is kept for 30 days
    for (const i of p.items) {
      // one that was due just about now can be in both lists
      const twin = db.prepare('SELECT rowid AS r FROM ah_pending WHERE who = ? AND house = ? AND auction = ? AND item_id = ? AND qty = ? AND amount = ? AND due <= ? AND ABS(due - ?) < 180').get(p.who, p.house, i.auction, i.id, i.qty, i.amount, p.at, i.due);
      if (twin) db.prepare('DELETE FROM ah_pending WHERE rowid = ?').run(twin.r);
      db.prepare('INSERT INTO ah_pending VALUES(?,?,?,?,?,?,?)').run(p.who, p.house, i.auction, i.id, i.qty, i.amount, i.due);
    }
    changed++;
  }
  if (changed) tradesRev++;
  return changed;
}
// Can this sale mail be the one that brought the gold due then?
function paidBy(m, due, byUnit) {
  const near = (t) => Math.abs(m.arrived - t) <= 600;
  return m.t >= due - 180 && (m.arrived >= m.t - 60 || near(due - 3600) || near(due) || (byUnit && byUnit() && m.arrived >= due - 180)); // goods sold by the unit: any mail that came after the gold was due
}
// The sales whose mail has not come into the trade log yet, soonest first. Marks the listed rows they belong to with the
// time the gold arrives (r.pending). A sale is settled by its mail, or by rows marked as sold by hand.
// Gear comes one mail per auction, and the time in the mail is when it sold, about an hour before the gold came. Goods sold
// by the unit come in one mail for all sales so far, with no usable time but the moment it was collected.
function pendingSales(rows) {
  const list = db.prepare('SELECT * FROM ah_pending ORDER BY due, rowid').all();
  if (!list.length) return [];
  const mails = db.prepare("SELECT who, t, data, rows FROM ah_events WHERE kind = 'S'").all().map((r) => ({ who: r.who, ...JSON.parse(r.data), t: r.t, rows: JSON.parse(r.rows || '[]') })).sort((a, b) => a.t - b.t);
  for (const m of mails) m.left = m.qty || 1; // units not yet matched to a sale
  const byMail = new Set(mails.flatMap((m) => m.rows)), used = new Set(), out = [], unitGood = db.prepare('SELECT 1 FROM bz_live WHERE item_id = ? AND kind = 1 LIMIT 1');
  const byItem = new Map(list.map((p) => [p.item_id, []])); // the log is long: go through it once, not once per sale
  for (const r of rows) byItem.get(r.item_id)?.push(r);
  for (const p of list) {
    const own = byItem.get(p.item_id), prices = new Set(own.map((r) => r.list_price));
    const name = own[0]?.item || db.prepare('SELECT name FROM items WHERE id = ?').get(p.item_id)?.name || `Item ${p.item_id}`;
    // the game gives the sum for all units; should it ever be the price of one, the trade log tells
    const unit = prices.has(p.amount) && !prices.has(p.amount / p.qty) ? p.amount : p.amount / p.qty;
    const mail = mails.find((m) => m.left >= p.qty && m.who === p.who && m.name.toLowerCase() === name.toLowerCase() && m.bid === unit * (m.qty || 1) && paidBy(m, p.due, () => unitItems().has(p.item_id)));
    if (mail) { mail.left -= p.qty; continue; }
    const take = (from) => { const got = []; let n = 0; for (const r of from) if (!used.has(r) && r.list_price === unit && r.sell_house === p.house && n + (r.qty || 1) <= p.qty) { got.push(r); n += r.qty || 1; } return n === p.qty ? got : []; };
    const hand = take(own.filter((r) => r.status === 'sold' && !byMail.has(r.id) && r.closed >= (p.due - 3900) * 1000));
    if (hand.length) { hand.forEach((r) => used.add(r)); continue; }
    const mine = take(own.filter((r) => r.status === 'listed' && (r.listed_at || r.created) <= p.due * 1000).sort((a, b) => (b.auction_id === p.auction) - (a.auction_id === p.auction) || (a.listed_at || a.created) - (b.listed_at || b.created) || a.id - b.id));
    mine.forEach((r) => { used.add(r); r.pending = p.due; });
    if (mine.length && mine.every((r) => r.own)) continue; // the user's own auction, no trade
    const net = Math.round(unit * p.qty * (1 - (cfg.cuts[p.house] ?? 0.05)));
    out.push({ item_id: p.item_id, item: name, qty: p.qty, unit, house: p.house, who: p.who, due: p.due, net, profit: mine.length && mine.every((r) => r.buy_price != null) ? net - mine.reduce((a, r) => a + r.buy_price * (r.qty || 1), 0) : null });
  }
  return out;
}

// ---------- gold on the characters ----------
// The gold on the characters that hold the trading capital (cfg.capital), as last read by the addon. Whatever the trade log
// does not explain came from outside (quests, vendors, a loan) or went there (repairs, postage): it counts as gold put in or
// taken out, never as profit from trading. gold_seen keeps that difference as it stood at the end of each day.
function saveGold(list) {
  let changed = 0;
  for (const g of list) changed += db.prepare('INSERT INTO ah_gold VALUES(?,?,?,?) ON CONFLICT(who) DO UPDATE SET t = excluded.t, amount = excluded.amount, mail = excluded.mail WHERE excluded.t > t').run(g.who, g.at, g.amount, g.mail).changes;
  if (changed) tradesRev++;
  return changed;
}
const localDay = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
function settleGold() {
  const names = cfg.capital || [], have = names.map((n) => db.prepare('SELECT * FROM ah_gold WHERE who = ?').get(n));
  if (!names.length || have.some((g) => !g)) return false;
  // a reading older than the last logged trade would book that trade as outside gold
  const at = Math.min(...have.map((g) => g.t)), last = db.prepare('SELECT MAX(t) m FROM ah_events').get().m || 0;
  if (last > at) return false;
  // the gold there should be: put in, plus what sales paid, less lost deposits and what is tied up in items and live deposits
  let gold = db.prepare('SELECT COALESCE(SUM(amount), 0) n FROM gold_moves').get().n;
  for (const t of db.prepare(`SELECT * FROM trades WHERE status IS NOT 'kept' AND status IS NOT 'ignored' AND ${NOT_OWN}`).all()) {
    const q = t.qty || 1, cost = (t.buy_price || 0) * q, dep = t.deposit || 0;
    if (t.status === 'sold') gold += t.list_price != null && t.buy_price != null ? Math.round((t.list_price * (1 - (cfg.cuts[t.sell_house] ?? 0.05)) - t.buy_price) * q) : 0;
    else if (t.status === 'expired' || t.status === 'cancelled') gold -= dep + (t.relisted ? 0 : cost);
    else gold -= cost + (t.status === 'listed' ? dep : 0);
  }
  const diff = have.reduce((a, g) => a + g.amount + g.mail, 0) - gold;
  db.prepare('INSERT OR REPLACE INTO gold_seen VALUES(?,?,?)').run(localDay(at * 1000), at, diff);
  // every reading is kept as well, with the gold of all characters, so the check can tell when gold went and from whom
  db.prepare('INSERT OR REPLACE INTO gold_step VALUES(?,?,?)').run(at, diff, JSON.stringify(Object.fromEntries(db.prepare('SELECT * FROM ah_gold').all().map((g) => [g.who, g.amount + g.mail]))));
  tradesRev++;
  return true;
}
// A line added or removed by hand explains gold that was counted as a difference until now, from its day on.
const shiftGold = (t, amount) => db.prepare('UPDATE gold_seen SET diff = diff - ? WHERE day >= ?').run(amount, localDay(t));

// ---------- does the page agree with the game ----------
// The auctions the game itself lists for a character, as last read by the addon. They change nothing in the trade log;
// they only show where it differs from the game.
function saveUp(lists) {
  let changed = 0;
  for (const u of lists) {
    if (u.at <= (db.prepare('SELECT t FROM ah_up WHERE who = ? AND house = ?').get(u.who, u.house)?.t || 0)) continue;
    db.prepare('INSERT OR REPLACE INTO ah_up VALUES(?,?,?,?)').run(u.who, u.house, u.at, JSON.stringify(u.items));
    changed++;
  }
  if (changed) tradesRev++;
  return changed;
}
// Compares each of those lists with the listed rows, per item. Only while the list is the newest thing known about that
// character: once something was listed, cancelled or taken from the mailbox after it was read, it proves nothing.
function gameCheck(rows) {
  const lists = db.prepare('SELECT * FROM ah_up ORDER BY t DESC').all();
  if (!lists.length) return [];
  const owner = new Map();
  for (const e of db.prepare("SELECT who, rows FROM ah_events WHERE kind = 'L' AND t > ? ORDER BY seq").all(lists.at(-1).t - 4 * 86400)) for (const id of JSON.parse(e.rows || '[]')) owner.set(id, e.who);
  const out = [];
  for (const u of lists) {
    if (db.prepare("SELECT 1 FROM ah_events WHERE who = ? AND kind IN ('L', 'C', 'S', 'E') AND t > ? LIMIT 1").get(u.who, u.t)) continue;
    const alone = lists.filter((x) => x.house === u.house).length === 1, items = new Map();
    const at = (id) => items.get(id) || items.set(id, { game: 0, sum: 0, each: 0, up: 0, value: 0, maybe: 0, ownUp: 0, ownValue: 0 }).get(id);
    // the game may give the price of one or the sum of a stack: either is accepted
    for (const [id, n, price] of JSON.parse(u.items)) { const x = at(id); x.game += n; x.sum += price; x.each += price * n; }
    for (const r of rows) {
      if (r.status !== 'listed' || r.pending || r.sell_house !== u.house || !r.item_id || (owner.get(r.id) ?? (alone ? u.who : null)) !== u.who) continue;
      const from = (r.listed_at || r.created) / 1000, left = from + (r.hours || 24) * 3600 - u.t, n = r.qty || 1;
      if (from > u.t || left < -600) continue; // listed later, or ran out: the game no longer lists it
      const x = at(r.item_id);
      x.up += n; x.value += (r.list_price || 0) * n;
      if (r.own) { x.ownUp += n; x.ownValue += (r.list_price || 0) * n; } // compared with the game, but not in the totals shown
      if (left < 600) x.maybe += n; // just about to run out when the list was read
    }
    const diffs = [], add = (id, x, kind) => diffs.push({ item_id: id, item: rows.find((r) => r.item_id === id)?.item || db.prepare('SELECT name FROM items WHERE id = ?').get(id)?.name || `Item ${id}`, game: x.game, page: x.up, kind });
    let units = 0, value = 0;
    for (const [id, x] of items) {
      units += x.up - x.ownUp; value += x.value - x.ownValue;
      if (x.game > x.up) add(id, x, 'missing');
      else if (x.game < x.up - x.maybe) add(id, x, 'gone');
      else if (x.game === x.up && x.value !== x.sum && x.value !== x.each) add(id, x, 'price');
    }
    out.push({ who: u.who, house: u.house, at: u.t, units, value, diffs });
  }
  return out;
}

// ---------- do the books add up ----------
// Looked at again after every import, whichever way it came in. Each check has a state: ok, look (something for the user to
// look at) or none (this could not be checked), and the page shows all of them, also when nothing is wrong.
const GOLD_SLACK = 10000; // postage, repairs and the like: gold that moved on a day without a trade and is not worth a word
// Bought after a moment by a trading character and set aside as "for me": known spending, though it is no trade.
function spentOnSelf(since) {
  const others = new Set();
  for (const e of db.prepare("SELECT who, rows FROM ah_events WHERE kind IN ('B', 'W')").all()) if (!(cfg.capital || []).includes(e.who)) for (const id of JSON.parse(e.rows || '[]')) others.add(id);
  return db.prepare("SELECT id, buy_price, qty FROM trades WHERE (status = 'kept' OR relisted = 2 OR (own = 1 AND relisted IS NOT 1)) AND buy_price IS NOT NULL AND created > ?").all(since * 1000).filter((r) => !others.has(r.id)).reduce((a, r) => a + r.buy_price * (r.qty || 1), 0);
}
// What the user's own auctions brought between two readings, less their deposits: known gold, though it is no trade.
function ownGold(from, to) {
  const own = new Set(db.prepare('SELECT id FROM trades WHERE own = 1').all().map((r) => r.id));
  if (!own.size) return 0;
  let sum = 0;
  for (const e of db.prepare("SELECT who, kind, data, rows FROM ah_events WHERE kind IN ('S', 'L') AND t > ? AND t <= ?").all(from, to)) {
    if (cfg.capital?.length && !cfg.capital.includes(e.who)) continue; // the gold of other characters is not part of the check
    const n = JSON.parse(e.rows || '[]').filter((id) => own.has(id)).length, x = JSON.parse(e.data);
    if (n) sum += Math.round((e.kind === 'S' ? x.money || 0 : -(x.charged || 0)) * Math.min(1, n / (x.qty || 1)));
  }
  return sum;
}
// Between which two exports most of the difference came up, and whose gold changed then by more than the log explains.
function goldWhen(since, off) {
  const s = db.prepare('SELECT * FROM gold_step WHERE t >= ? ORDER BY t').all(since);
  let best = null;
  for (let i = 1; i < s.length; i++) { const d = s[i].diff - s[i - 1].diff - ownGold(s[i - 1].t, s[i].t); if (d * off > 0 && Math.abs(d) >= GOLD_SLACK && (!best || Math.abs(d) > Math.abs(best.d))) best = { d, a: s[i - 1], b: s[i] }; }
  if (!best) return null;
  const a = JSON.parse(best.a.have), b = JSON.parse(best.b.have), log = {};
  for (const e of db.prepare("SELECT who, kind, data FROM ah_events WHERE kind IN ('B', 'S', 'L') AND t > ? AND t <= ?").all(best.a.t, best.b.t)) {
    const x = JSON.parse(e.data);
    log[e.who] = (log[e.who] || 0) + (e.kind === 'B' ? -x.total : e.kind === 'S' ? x.money : -(x.charged || 0));
  }
  const who = Object.keys(b).filter((n) => a[n] != null).map((n) => ({ who: n, off: b[n] - a[n] - (log[n] || 0) })).filter((x) => Math.abs(x.off) >= GOLD_SLACK);
  return { from: best.a.t, to: best.b.t, who };
}
function books(rows, game) {
  const un = new Map();
  for (const r of rows) if (r.buy_price == null && !r.relisted) {
    const k = r.item_id || r.item, x = un.get(k) || un.set(k, { id: r.item_id, item: r.item, sold: 0, listed: 0, bags: 0 }).get(k);
    x[r.status === 'sold' ? 'sold' : r.status === 'listed' ? 'listed' : 'bags'] += r.qty || 1;
  }
  // a listing without a purchase is the check above; once its price is filled in, nothing is left to do
  const open = db.prepare("SELECT uid, t, who, note FROM ah_events WHERE result = 'open' AND kind <> 'L' ORDER BY seq DESC").all();
  const names = cfg.capital || [], read = names.map((n) => db.prepare('SELECT t FROM ah_gold WHERE who = ?').get(n)?.t || 0), at = names.length ? Math.min(...read) : 0;
  const last = db.prepare('SELECT MAX(t) m FROM ah_events').get().m || 0, seen = db.prepare('SELECT * FROM gold_seen ORDER BY day DESC LIMIT 2').all();
  const self = seen.length === 2 ? spentOnSelf(seen[1].t) : 0, mine = seen.length === 2 ? ownGold(seen[1].t, seen[0].t) : 0, off = seen.length === 2 ? seen[0].diff - seen[1].diff + self - mine : null, goldRead = at > 0 && last <= at && off != null && seen[0].t === at;
  const lastImport = db.prepare('SELECT MAX(id) m FROM ah_imports WHERE undone IS NULL').get().m;
  return {
    at: db.prepare('SELECT t FROM ah_checked').get()?.t || null,
    price: { state: un.size ? 'look' : 'ok', items: [...un.values()] },
    log: { state: open.length ? 'look' : 'ok', items: open },
    gold: { state: !goldRead ? 'none' : Math.abs(off) >= GOLD_SLACK ? 'look' : 'ok', off: goldRead ? off : null, self: goldRead ? self : 0, mine: goldRead ? mine : 0, when: goldRead && Math.abs(off) >= GOLD_SLACK ? goldWhen(seen[1].t, off) : null, who: names, day: seen[0]?.day || null, at: at || null },
    game: { state: !game.length ? 'none' : game.some((x) => x.diffs.length) ? 'look' : 'ok' },
    fixed: db.prepare("SELECT t, who, note FROM ah_events WHERE import_id = ? AND result = 'done' AND note IS NOT NULL ORDER BY seq").all(lastImport),
  };
}

// The estimate as it stands before the log is added, kept to compare it with what the log says.
async function rememberLikely() {
  const all = db.prepare("SELECT * FROM trades WHERE status IS NOT 'kept' AND status IS NOT 'ignored' ORDER BY id DESC").all();
  nameOwners(all);
  pendingSales(all);
  const rows = all.filter((r) => !r.own);
  ownSales.mark(rows, new Set(db.prepare('SELECT DISTINCT item_id FROM bz_live WHERE kind = 1').all().map((r) => r.item_id)));
  ownSales.remember(rows);
}
async function importAhLog(text) {
  const p = parseAhLog(text);
  if (p.error) return p;
  await rememberLikely().catch((e) => console.error(`[likely sold] ${e.message}`));
  const counted = saveStock(p.stock) + savePending(p.pending) + saveUp(p.up) + saveGold(p.gold);
  const known = db.prepare('SELECT 1 FROM ah_events WHERE uid = ?');
  const fresh = p.events.filter((e, i) => !known.get(e.uid) && p.events.findIndex((x) => x.uid === e.uid) === i).sort((a, b) => a.seq - b.seq);
  const done = { bought: 0, listed: 0, sold: 0, expired: 0, cancelled: 0 }, open = [];
  const lastSeq = db.prepare('SELECT MAX(seq) m FROM ah_events').get().m || 0;
  const gap = fresh.length > 0 && Math.min(...p.events.map((e) => e.seq)) > lastSeq + 1;
  if (!fresh.length) { settleGold(); return { total: p.events.length, fresh: 0, counted, done, open, gap: false }; }
  // everything that has to be looked up comes first: nothing below may wait, so an import is applied whole or not at all
  for (const e of fresh) if (e.kind === 'L' && e.charged == null) e.fallback = await depositFor(e.item_id, e.house, e.hours ?? 24, e.name).catch(() => null);

  const changed = {}, inserted = [];
  const set = (r, f) => {
    if (!inserted.includes(r.id) && !changed[r.id]) changed[r.id] = tradeRow(r.id);
    const k = Object.keys(f);
    db.prepare(`UPDATE trades SET ${k.map((x) => x + ' = ?').join(', ')} WHERE id = ?`).run(...k.map((x) => f[x]), r.id);
    return r.id;
  };
  const add = (f) => {
    const k = Object.keys(f), id = Number(db.prepare(`INSERT INTO trades(${k.join(', ')}) VALUES(${k.map(() => '?').join(', ')})`).run(...k.map((x) => f[x])).lastInsertRowid);
    inserted.push(id);
    return id;
  };
  const rowsOf = (e, statuses) => db.prepare(`SELECT * FROM trades WHERE status IN (${statuses.map(() => '?').join(',')}) ORDER BY id`).all(...statuses)
    .filter((r) => (e.item_id && r.item_id ? r.item_id === e.item_id : String(r.item).toLowerCase() === e.name.toLowerCase()));
  const upTo = (rows, n) => { const out = []; let q = 0; for (const r of rows) if (q + (r.qty || 1) <= n) { out.push(r); q += r.qty || 1; } return { rows: out, q }; };
  const began = (r) => r.listed_at || r.created;
  const ends = (r) => began(r) + (r.hours || 24) * 3600e3;
  const usedRows = new Set(db.prepare("SELECT rows FROM ah_events WHERE kind IN ('S', 'E')").all().flatMap((r) => JSON.parse(r.rows || '[]')));
  // Mail that was in the mailbox before the log started may have been logged by hand already.
  const byHand = (e, status, price) => {
    if (e.arrived >= p.start) return false;
    const r = upTo(rowsOf(e, [status]).filter((x) => !usedRows.has(x.id) && (price == null || x.list_price === price) && x.closed >= e.arrived * 1000 - 3600e3 && x.closed <= p.start * 1000 + 3600e3), e.qty);
    if (r.q < e.qty) return false;
    r.rows.forEach((x) => usedRows.add(x.id));
    return true;
  };
  // Books what was bought, one row per piece. A character whose gold is not trading capital buys for the user: set aside,
  // cost not counted, until it is put back or listed.
  const bought = (e, prices, house, t) => {
    const self = (cfg.capital || []).length > 0 && !cfg.capital.includes(e.who);
    const rows = prices.map((price) => add({ created: t * 1000, item_id: e.item_id, item: e.name, qty: 1, buy_house: house, buy_price: price, status: self ? 'kept' : 'holding', closed: self ? Date.now() : null, note: '' }));
    if (self) done['bought for yourself'] = (done['bought for yourself'] || 0) + rows.length; else done.bought += rows.length;
    return rows;
  };
  // More is listed than the log has in the bags. Where an earlier auction of the same item is gone from the game's own list
  // read after that, with no sale or mail to explain it, its mail is missing: those pieces are listed again. An auction whose
  // time was up has run out, any other was cancelled.
  const returned = (e) => {
    const have = rowsOf(e, ['holding']).length + rowsOf(e, ['expired', 'cancelled']).filter((r) => !r.relisted && r.closed >= p.start * 1000).length + rowsOf(e, ['kept']).filter((r) => r.buy_price != null && r.created <= e.t * 1000).length;
    const need = e.qty - have, up = p.up.find((u) => u.who === e.who && u.house === e.house && u.at > e.t);
    if (need <= 0 || !up || fresh.some((x) => x.who === e.who && x.seq > e.seq && (x.kind === 'S' ? x.name === e.name : 'EX'.includes(x.kind) && x.item_id === e.item_id))) return 0;
    const not = new Set([...up.auctions, ...fresh.filter((x) => x.kind === 'C' && x.cost != null).map((x) => x.auction), ...db.prepare('SELECT auction FROM ah_pending').all().map((r) => r.auction)]);
    const others = new Set(db.prepare("SELECT rows FROM ah_events WHERE kind = 'L' AND who <> ? AND t > ?").all(e.who, e.t - 4 * 86400).flatMap((r) => JSON.parse(r.rows || '[]')));
    const auctions = new Map();
    for (const r of rowsOf(e, ['listed'])) if (r.sell_house === e.house && r.auction_id && !not.has(r.auction_id) && !others.has(r.id) && (r.qty || 1) === 1 && began(r) < e.t * 1000) auctions.set(r.auction_id, [...(auctions.get(r.auction_id) || []), r]);
    let take = [...auctions.values()].flat();
    if (take.length > need) { const fit = [...auctions.values()].filter((l) => l.length === need); take = fit.length === 1 ? fit[0] : []; }
    for (const r of take) {
      const over = ends(r) <= e.t * 1000;
      set(r, { status: over ? 'expired' : 'cancelled', closed: over ? Math.max(ends(r), p.start * 1000) : e.t * 1000 });
      done[over ? 'expired' : 'cancelled']++;
    }
    return take.length;
  };
  // Is this mail part of a purchase that is in the log? One purchase of stackable goods can bring several invoices, one per
  // seller, each for a part of the units and gold, and each invoice can come in several mails.
  const inLog = (e) => {
    const near = (b, m) => Math.abs(m.arrived - b.t) <= 600, n = e.invoiceQty;
    const of = (kind) => db.prepare('SELECT data, rows, result FROM ah_events WHERE who = ? AND kind = ? AND t > ?').all(e.who, kind, e.arrived - 31 * 86400).map((r) => ({ ...JSON.parse(r.data), result: r.result, booked: JSON.parse(r.rows || '[]').length })).filter((r) => r.item_id === e.item_id);
    const buys = of('B').filter((b) => b.result !== 'open'), mails = of('W'), size = (l) => l.reduce((a, m) => a + (m.qty || 1), 0);
    const same = mails.filter((m) => m.invoiceQty === n && m.bid === e.bid), whole = buys.filter((b) => b.qty === n && b.total === e.bid).length;
    const before = size(same); // units of equal invoices that came already
    if (before + e.qty <= whole * n) return { yes: true };
    const parts = buys.filter((b) => b.qty > n && b.total > e.bid && near(b, e));
    const others = mails.filter((m) => !m.booked && parts.some((b) => near(b, m)) && !buys.some((b) => b.qty === m.invoiceQty && b.total === m.bid));
    return { yes: size(others) + e.qty <= size(parts), before };
  };
  const apply = {
    B(e) {
      if (!e.total || !e.qty || e.qty > 1000) return ['open', `bought ${e.qty ?? '?'} ${e.name}, but the price is missing`];
      const rows = bought(e, share(e.total, e.qty), e.house, e.t);
      return ['done', null, rows];
    },
    L(e) {
      if (!e.qty || !e.unit || e.qty > 1000) return ['open', `listed ${e.qty ?? '?'} ${e.name} without a buyout price`];
      const dep = e.charged != null ? share(e.charged, e.qty) : Array(e.qty).fill(e.fallback ?? null);
      const ids = e.auctions ? e.auctions.split(',').map(Number) : [];
      const fields = (i) => ({ status: 'listed', sell_house: e.house, list_price: e.unit, hours: e.hours, deposit: dep[i], listed_at: e.t * 1000, closed: null, seen_scan: null, auction_id: (ids.length === e.qty ? ids[i] : ids[0]) || null });
      const cameBack = returned(e), rows = [];
      for (const r of rowsOf(e, ['holding']).filter((r) => (r.qty || 1) === 1).slice(0, e.qty)) rows.push(set(r, fields(rows.length)));
      // then failed auctions whose item came back since the log started: the failed row keeps its lost deposit
      const again = (own) => { for (const r of rowsOf(e, ['expired', 'cancelled']).filter((r) => !!r.own === own && !r.relisted && (r.qty || 1) === 1 && r.closed >= p.start * 1000)) {
        if (rows.length >= e.qty) break;
        set(r, { relisted: 1 });
        rows.push(add({ created: own ? r.created : e.t * 1000, own: own ? 1 : null, item_id: r.item_id ?? e.item_id, item: r.item, qty: 1, buy_house: r.buy_house, buy_price: r.buy_price, note: '', ...fields(rows.length) }));
      } };
      again(false);
      // then what was set aside as bought for yourself: listing it means it is for sale after all
      if (rows.length < e.qty) for (const r of rowsOf(e, ['kept']).filter((r) => (r.qty || 1) === 1 && r.buy_price != null && r.created <= e.t * 1000).reverse().slice(0, e.qty - rows.length)) rows.push(set(r, fields(rows.length)));
      again(true); // last the user's own auctions that came back
      const missing = e.qty - rows.length;
      // nothing bought accounts for these: the user's own again, if this item was before
      const own = missing > 0 && rowsOf(e, TRADE_STATUS).some((r) => r.own);
      while (rows.length < e.qty) rows.push(add({ created: e.t * 1000, item_id: e.item_id, item: e.name, qty: 1, own: own ? 1 : null, note: own ? '' : 'buy price unknown', ...fields(rows.length) }));
      done.listed += e.qty;
      if (own) return ['done', `${missing} ${e.name} listed without a purchase: taken as your own, not a trade, like before`, rows];
      return missing ? ['open', `listed ${e.qty} ${e.name}, but ${missing === e.qty ? 'no purchase was' : missing + ' had no purchase'} in the log, so the buy price is unknown`, rows] : ['done', cameBack ? `${cameBack} of them came from an auction that is no longer up in game; its expiry or cancel was not in the log` : null, rows];
    },
    C(e) {
      // Addon 1.13 also wrote a cancel when the game took an auction down because it sold or ran out. Those have no cancel cost, a
      // real one always has. The sale or expiry comes with its mail, and a real cancel nobody saw is found in X.
      if (e.cost == null) return ['info', 'not a cancel: the auction sold, in full or in part, or ran out'];
      let rows = e.auction ? db.prepare("SELECT * FROM trades WHERE status = 'listed' AND auction_id = ? ORDER BY id").all(e.auction) : [];
      if (!rows.length) rows = rowsOf(e, ['listed']).filter((r) => r.sell_house === e.house && !r.auction_id && (r.list_price === e.price || r.list_price * (e.qty || 1) === e.price)).sort((a, b) => began(a) - began(b));
      const n = e.qty || 1, m = upTo(rows, n);
      // A sale mail does not say which of several equal auctions sold. If this very auction was taken for the sold one, it was
      // another: the two rows trade places, and the one that is still listed is cancelled.
      if (e.auction && m.q < n) {
        const taken = db.prepare("SELECT * FROM trades WHERE status IN ('sold', 'expired') AND auction_id = ? ORDER BY closed DESC, id DESC").all(e.auction).filter((r) => usedRows.has(r.id));
        const others = rowsOf(e, ['listed']).filter((r) => r.sell_house === e.house && r.auction_id && r.auction_id !== e.auction).sort((a, b) => began(a) - began(b) || a.id - b.id);
        const facts = (r) => ({ auction_id: r.auction_id, listed_at: r.listed_at, hours: r.hours, deposit: r.deposit });
        for (const t of taken) {
          const i = others.findIndex((r) => r.list_price === t.list_price && (r.qty || 1) === (t.qty || 1) && began(r) <= t.closed && m.q + (r.qty || 1) <= n);
          if (i < 0) continue;
          const [o] = others.splice(i, 1);
          set(t, facts(o)); set(o, facts(t));
          m.rows.push(o); m.q += o.qty || 1;
        }
      }
      m.rows.forEach((r) => set(r, { status: 'cancelled', closed: e.t * 1000 }));
      done.cancelled += m.q;
      return m.q < n ? ['open', `cancelled ${n} ${e.name}, but only ${m.q} matched a listing in the log`, m.rows.map((r) => r.id)] : ['done', null, m.rows.map((r) => r.id)];
    },
    S(e) {
      const n = e.qty || 1, unit = e.bid / n, what = `sold ${n} ${e.name} at ${g(unit)} each`;
      if (byHand(e, 'sold', unit)) return ['info', `${what}: already logged by hand`];
      const neutral = e.bid >= 100 ? e.cut / e.bid > 0.1 : null; // the cut tells the houses apart: 15% neutral, 5% faction
      // the game's own list of sold auctions, if it was copied in that hour, names the auction
      const named = new Set(db.prepare('SELECT auction, due FROM ah_pending WHERE who = ?').all(e.who).filter((p) => paidBy(e, p.due)).map((p) => p.auction));
      // an auction that is still up with all its pieces in the game's list of this log is not the one that sold
      const left = new Map(), kept = new Map();
      for (const u of p.up) if (u.who === e.who && u.at > e.arrived) for (const i of u.items) if (i[3]) left.set(i[3], (left.get(i[3]) || 0) + i[1]);
      const open = rowsOf(e, ['listed']);
      for (const r of open) if (left.has(r.auction_id)) kept.set(r.auction_id, (kept.get(r.auction_id) || 0) + (r.qty || 1));
      const stillUp = (r) => left.has(r.auction_id) && left.get(r.auction_id) >= kept.get(r.auction_id);
      const m = upTo(open.filter((r) => r.list_price === unit && (neutral === null || (r.sell_house === 'neutral') === neutral) && began(r) <= e.arrived * 1000 + 3600e3).sort((a, b) => named.has(b.auction_id) - named.has(a.auction_id) || stillUp(a) - stillUp(b) || began(a) - began(b) || a.id - b.id), n);
      m.rows.forEach((r) => set(r, { status: 'sold', closed: Math.max(e.arrived * 1000, began(r)) }));
      done.sold += m.q;
      const ids = m.rows.map((r) => r.id);
      if (m.q === n) return ['done', null, ids];
      const before = rowsOf(e, ['sold']).some((r) => r.list_price === unit && !ids.includes(r.id) && !usedRows.has(r.id) && Math.abs(r.closed - e.arrived * 1000) < 86400e3);
      return ['open', `${what}, but ${m.q ? `only ${m.q} matched` : 'nothing in the log matches'}${before ? '; probably logged by hand already' : ''}`, ids];
    },
    E(e) {
      if (byHand(e, 'expired')) return ['info', `${e.qty} ${e.name} expired: already logged by hand`];
      const at = e.arrived * 1000, all = rowsOf(e, ['listed']).filter((r) => began(r) < at);
      const one = new Set(all.map((r) => `${r.sell_house}:${r.list_price}`)).size === 1; // only one kind of listing: no doubt which
      const m = upTo(all.filter((r) => one || Math.abs(ends(r) - at) <= 2 * 3600e3).sort((a, b) => Math.abs(ends(a) - at) - Math.abs(ends(b) - at) || a.id - b.id), e.qty);
      m.rows.forEach((r) => set(r, { status: 'expired', closed: Math.max(at, p.start * 1000) }));
      done.expired += m.q;
      return m.q < e.qty ? ['open', `${e.qty} ${e.name} expired, but ${m.q ? `only ${m.q} matched` : 'nothing in the log matches'}`, m.rows.map((r) => r.id)] : ['done', null, m.rows.map((r) => r.id)];
    },
    // The item of a cancelled auction came back. Normally its cancel is in the log too. Where it is missing, the auction is
    // closed here, if only one can be meant; otherwise it would stay listed and the item's next listing would have no buy price.
    X(e) {
      if (e.arrived < p.start) return ['info', null];
      const near = (t, back = 120) => t - e.arrived <= 120 && e.arrived - t <= back; // a cancel comes seconds before its mail
      const seen = db.prepare("SELECT kind, data, rows FROM ah_events WHERE who = ? AND kind IN ('C', 'X') AND t > ?").all(e.who, e.arrived - 150).map((r) => ({ kind: r.kind, closed: JSON.parse(r.rows || '[]').length, ...JSON.parse(r.data) })).filter((r) => r.item_id === e.item_id && !(r.kind === 'C' && r.cost == null) && (r.kind === 'C' ? near(r.t, 150) : near(r.arrived)));
      const units = (kind) => seen.filter((r) => r.kind === kind).reduce((a, r) => a + (r.qty || 1), 0);
      // a stack comes back in several mails: all of them are looked at together
      const later = fresh.filter((x) => x.kind === 'X' && x.who === e.who && x.item_id === e.item_id && x.seq > e.seq && near(x.arrived)).reduce((a, x) => a + (x.qty || 1), 0);
      const lost = units('X') + (e.qty || 1) + later - units('C') - seen.filter((r) => r.kind === 'X').reduce((a, r) => a + r.closed, 0);
      if (lost <= 0) return ['info', null];
      // not meant: auctions the game still shows, ones cancelled later in this log, and another character's
      const not = new Set([...p.up.filter((u) => u.who === e.who && u.at > e.arrived).flatMap((u) => u.auctions), ...fresh.filter((x) => x.kind === 'C' && x.cost != null).map((x) => x.auction)]);
      const others = new Set(db.prepare("SELECT rows FROM ah_events WHERE kind = 'L' AND who <> ? AND t > ?").all(e.who, e.arrived - 4 * 86400).flatMap((r) => JSON.parse(r.rows || '[]')));
      // units the game shows as sold, with the mail not collected yet: those stay listed until it is
      const sold = new Map(), auctions = new Map(), size = (l) => l.reduce((a, r) => a + (r.qty || 1), 0);
      for (const r of db.prepare('SELECT auction, qty FROM ah_pending').all()) sold.set(r.auction, (sold.get(r.auction) || 0) + (r.qty || 1));
      for (const r of rowsOf(e, ['listed'])) if (r.auction_id && !not.has(r.auction_id) && !others.has(r.id) && began(r) <= e.arrived * 1000 && ends(r) > e.arrived * 1000) auctions.set(r.auction_id, [...(auctions.get(r.auction_id) || []), r]);
      for (const [id, l] of auctions) if ((sold.get(id) || 0) >= size(l)) auctions.delete(id); // all of it sold
      if (!auctions.size) return ['info', null];
      let rows = [...auctions.values()].flat();
      const over = size(rows) - lost, back = `${lost} ${e.name} came back from a cancelled auction, but the cancel was not in the log`;
      if (over && (auctions.size > 1 || over < 0 || over > (sold.get(rows[0].auction_id) || 0))) return later ? ['info', null] : ['open', `${back}, and it is not certain which auction it was`];
      rows = upTo(rows, lost).rows;
      rows.forEach((r) => set(r, { status: 'cancelled', closed: Math.max(e.arrived * 1000, began(r)) }));
      done.cancelled += lost;
      return ['done', `${back}. Its auction was closed.`, rows.map((r) => r.id)];
    },
    W(e) {
      if (e.arrived < p.start) return ['info', null]; // bought before the log started
      const n = e.invoiceQty, l = inLog(e);
      if (l.yes) return ['info', null];
      if (!e.bid || !n || !e.qty || e.qty > n || n > 1000) return ['open', `received ${e.qty} ${e.name} from an auction won for ${g(e.bid)}, but the purchase was not recorded`];
      // A winning bid, or a purchase the addon did not see: the mail itself names the price.
      const each = share(e.bid, n), from = l.before % n, house = db.prepare("SELECT json_extract(data, '$.house') h FROM ah_events WHERE who = ? AND kind = 'B' ORDER BY seq DESC LIMIT 1").get(e.who)?.h || null;
      return ['done', `${e.qty} ${e.name}: the purchase was not in the log, so the price is the one in the auction house's mail`, bought(e, Array.from({ length: e.qty }, (_, i) => each[(from + i) % n]), house, Math.min(e.arrived, e.t))];
    },
  };
  const now = Date.now();
  db.exec('BEGIN IMMEDIATE');
  let importId;
  try {
    importId = Number(db.prepare('INSERT INTO ah_imports(t, log_start) VALUES(?, ?)').run(now, p.start).lastInsertRowid);
    const ins = db.prepare('INSERT INTO ah_events VALUES(?,?,?,?,?,?,?,?,?,?)');
    for (const e of fresh) {
      const [result, note, rows] = apply[e.kind](e);
      if (e.kind === 'S' || e.kind === 'E') (rows || []).forEach((id) => usedRows.add(id));
      if (result === 'open') open.push({ uid: e.uid, t: e.t, who: e.who, note });
      ins.run(e.uid, e.seq, e.t, e.who, e.kind, JSON.stringify(e), importId, result, note ?? null, JSON.stringify(rows || []));
    }
    // pieces that were cancelled and listed again without the log noticing: see returned.js
    for (const x of cameBackUnseen(db, set)) {
      console.log(`[ah log] ${x.closed} ${x.item}: auctions closed that had come back unseen`);
      if (!x.whole) continue; // everything about this item is settled, its open lines too
      db.prepare("UPDATE ah_events SET result = 'settled' WHERE result = 'open' AND kind IN ('L', 'C', 'X') AND json_extract(data, '$.name') = ?").run(x.item);
      for (let i = open.length; i--;) if (open[i].note.includes(` ${x.item}`)) open.splice(i, 1);
    }
    const after = Object.fromEntries([...Object.keys(changed), ...inserted].map((id) => [id, tradeRow(+id)]));
    db.prepare('UPDATE ah_imports SET changed = ?, inserted = ?, after = ? WHERE id = ?').run(JSON.stringify(changed), JSON.stringify(inserted), JSON.stringify(after), importId);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  tradesRev++;
  settleGold();
  watchListed().catch((e) => console.error(`[watch] ${e.message}`));
  console.log(`[ah log] import ${importId}: ${fresh.length} new of ${p.events.length} events, ${JSON.stringify(done)}, ${open.length} open`);
  return { importId, total: p.events.length, fresh: fresh.length, counted, done, open, gap };
}
// Takes back the latest import, if none of its rows were changed since.
function undoAhLog(id) {
  const last = db.prepare('SELECT * FROM ah_imports WHERE undone IS NULL ORDER BY id DESC LIMIT 1').get();
  if (!last || last.id !== id) return { error: 'Only the latest import can be undone.' };
  const after = JSON.parse(last.after), changed = JSON.parse(last.changed), inserted = JSON.parse(last.inserted);
  if (!Object.entries(after).every(([rid, r]) => sameRow(tradeRow(+rid), r))) return { error: 'Some of these trades were changed after the import, so it was not undone.' };
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const rid of inserted) db.prepare('DELETE FROM trades WHERE id = ?').run(rid);
    for (const r of Object.values(changed)) { const k = Object.keys(r).filter((x) => x !== 'id'); db.prepare(`UPDATE trades SET ${k.map((x) => x + ' = ?').join(', ')} WHERE id = ?`).run(...k.map((x) => r[x]), r.id); }
    db.prepare('DELETE FROM ah_events WHERE import_id = ?').run(id);
    db.prepare('UPDATE ah_imports SET undone = ? WHERE id = ?').run(Date.now(), id);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  tradesRev++;
  return { undone: id, rows: Object.keys(after).length };
}

// ---------- recent activity ----------
// What happened, newest first: the addon's log where it has the event, the trade log for everything entered by hand.
// The same thing done to the same item within 10 minutes is one entry.
function activity(days, only) { // only: one item, with the trade rows behind each entry
  const since = Date.now() - days * 86400e3, rows = new Map(db.prepare('SELECT * FROM trades').all().map((r) => [r.id, r]));
  const opened = new Set(), closed = new Set(), raw = [], KIND = { B: 'bought', W: 'bought', L: 'listed', C: 'cancelled', S: 'sold', E: 'expired' };
  const profit = (r) => (r.list_price != null && r.buy_price != null ? Math.round((r.list_price * (1 - (cfg.cuts[r.sell_house] ?? 0.05)) - r.buy_price) * (r.qty || 1)) : null);
  const sum = (rs, f) => rs.reduce((a, r) => { const v = f(r); return a == null || v == null ? null : a + v; }, 0);
  for (const e of db.prepare("SELECT * FROM ah_events WHERE kind IN ('B','W','L','C','S','E')").all()) {
    const d = JSON.parse(e.data), rs = JSON.parse(e.rows || '[]').map((id) => rows.get(id)).filter(Boolean), kind = KIND[e.kind], n = d.qty || 1;
    if (e.result === 'info' || (e.kind === 'W' && !rs.length)) continue; // logged by hand already, or the mail of a logged purchase
    if (only && !rs.length && 'CSE'.includes(e.kind)) continue; // matches none of the trades, so it is in none of the item's figures
    if (rs.length && rs.every((r) => r.own)) continue; // the user's own auction, no trade
    for (const r of rs) if (e.kind === 'B' || e.kind === 'W' || (e.kind === 'L' && r.created === e.t * 1000)) opened.add(r.id); else if (e.kind !== 'L') closed.add(r.id);
    const full = rs.length > 0 && rs.reduce((a, r) => a + (r.qty || 1), 0) === n; // money is only worked out when every piece was matched
    raw.push({ t: (e.kind === 'S' || e.kind === 'E' ? d.arrived : e.t) * 1000, kind, id: d.item_id || rs[0]?.item_id || null, item: d.name, qty: n, who: e.who, house: d.house || (e.kind === 'W' ? rs[0].buy_house : rs[0]?.sell_house) || null,
      total: e.kind === 'B' ? d.total : e.kind === 'W' ? sum(rs, (r) => r.buy_price) : e.kind === 'S' ? d.bid : e.kind === 'L' ? d.unit * n : full ? sum(rs, (r) => r.list_price * (r.qty || 1)) : null,
      profit: e.kind === 'S' && full ? sum(rs, profit) : null, deposit: e.kind === 'L' ? d.charged : (e.kind === 'E' || e.kind === 'C') && full ? sum(rs, (r) => r.deposit) : null, hours: d.hours || null, open: e.result === 'open' && e.kind !== 'L', ...(only ? { rows: rs.map((r) => r.id) } : {}) });
  }
  for (const r of rows.values()) {
    if (r.status === 'ignored' || r.own) continue; // never bought or sold through the log
    const q = r.qty || 1, x = { id: r.item_id, item: r.item, qty: q, who: null, hours: null, profit: null, deposit: null, hand: true, ...(only ? { rows: [r.id] } : {}) };
    if (!opened.has(r.id) && !(r.sell_house === 'vendor' && r.created === r.closed)) { // a failed auction sold to a vendor: its purchase is on the first row
      if (r.sell_house === 'vendor' || r.status === 'holding' || !r.list_price) raw.push({ ...x, t: r.created, kind: 'bought', house: r.buy_house, total: r.buy_price == null ? null : r.buy_price * q });
      else raw.push({ ...x, t: r.created, kind: 'listed', house: r.sell_house, total: r.list_price * q, deposit: r.deposit, hours: r.hours });
    }
    if ((r.closed || only) && !closed.has(r.id) && KIND_CLOSED.has(r.status)) raw.push({ ...x, t: r.closed || r.created, noDate: !r.closed, kind: r.status, house: r.sell_house, total: r.list_price == null ? null : r.list_price * q, profit: r.status === 'sold' ? profit(r) : null, deposit: r.status === 'sold' ? null : r.deposit });
  }
  const out = [], last = new Map(), add = (a, b) => (a == null || b == null ? null : a + b);
  for (const e of raw.filter((x) => x.t >= since && (!only || x.id === only)).sort((a, b) => b.t - a.t)) {
    const k = [e.kind, e.id || e.item, e.house, e.who, e.kind === 'bought' ? '' : e.total / e.qty, e.open, e.hours].join('|'), g = last.get(k);
    if (g && g.from - e.t <= 600e3) { g.from = e.t; g.qty += e.qty; if (only) g.rows = [...g.rows, ...e.rows]; for (const f of ['total', 'profit', 'deposit']) g[f] = add(g[f], e[f]); } else { const n = { ...e, from: e.t }; out.push(n); last.set(k, n); }
  }
  return out;
}
const KIND_CLOSED = new Set(['sold', 'expired', 'cancelled']);

// ---------- 15-minute watch ----------
const latest = new Map(); // `${id}:${region}` -> { t, prices, tsm, item }
let lastPoll = 0, lastPollError = null;
const g = (c) => (c == null ? '-' : (c / 10000).toFixed(2) + 'g');

function watchRows(id, useLive) { // useLive only for what the page shows, never for the log
  const rows = [];
  for (const region of cfg.regions) {
    const L = latest.get(`${id}:${region}`);
    if (!L) continue;
    const bySet = {};
    for (const p of L.prices) { if (p.bkey) continue; (bySet[p.set] ||= { label: p.label })[p.faction] = p; }
    for (const [set, o] of Object.entries(bySet)) {
      const now = (f) => {
        const p = o[f], l = useLive && livePrices(region, set, f, p ? p.scanned || p.ts : 0).get(id);
        return !l ? p : !l.price ? null : { ...p, house: p?.house, minp: l.price, mkt: p?.mkt ?? l.price, qty: l.qty, n: p?.n ?? 1, scanned: l.t, live: l.t };
      };
      const b = now(cfg.buy), s = now(cfg.sell);
      const cut = cfg.cuts[cfg.sell] ?? 0.05;
      const net = b && s ? Math.round(s.minp * (1 - cut) - b.minp) : null;
      rows.push({
        region, set, label: o.label, checked: L.t,
        buy: b ? { minp: b.minp, mkt: b.mkt, qty: b.qty, n: b.n, scanned: b.scanned || b.ts, live: b.live || null, house: b.house } : null,
        sell: s ? { minp: s.minp, mkt: s.mkt, qty: s.qty, n: s.n, scanned: s.scanned || s.ts, live: s.live || null, house: s.house } : null,
        net, margin: net != null ? net / b.minp : null, tsm: L.tsm,
      });
    }
  }
  return rows;
}

// Every item with a live auction in My trades is watched too. Called after each trade change, at start-up and with every check.
// An item taken off the list by hand (cfg.unwatched) stays off until none of its auctions is up any more.
async function watchListed() {
  const listed = new Map();
  for (const t of db.prepare("SELECT DISTINCT item_id, item FROM trades WHERE status = 'listed' AND own IS NOT 1").all()) {
    const id = t.item_id || db.prepare('SELECT id FROM items WHERE name = ?').get(t.item)?.id;
    if (id) listed.set(id, t.item);
  }
  const off = (cfg.unwatched || []).filter((id) => listed.has(id));
  const add = [...listed].filter(([id]) => !off.includes(id) && !cfg.watch.some((w) => w.id === id)).map(([id, name]) => ({ id, name: String(name).slice(0, 80) }));
  if (add.length || off.length !== (cfg.unwatched || []).length) {
    cfg.unwatched = off; cfg.watch = [...cfg.watch, ...add];
    saveCfg();
  }
  if (!add.length) return;
  console.log(`[watch] on auction, now watched: ${add.map((w) => w.name).join(', ')}`);
  for (const w of add) await fetchWatch(w);
  cfgRev++; // their prices are in: open pages load the list again
}
// The other regions are only for "All realms", so theirs are read every 6 hours. noPrice: the last try failed, so it is tried again.
const noPrice = new Set();
async function fetchWatch(w, same) { // same: no house has a new scan since the last check
  for (const region of cfg.regions) {
    const was = latest.get(`${w.id}:${region}`), home = region === cfg.home.region;
    if (was && !noPrice.has(`${w.id}:${region}`) && Date.now() - was.t < (home ? (same ? 3600e3 : 0) : 6 * 3600e3)) continue;
    try {
      const j = await api(`/item/${w.id}?region=${region}`);
      latest.set(`${w.id}:${region}`, { t: Date.now(), prices: j.prices || [], tsm: j.tsm, item: j.item }); noPrice.delete(`${w.id}:${region}`);
    } catch (e) { noPrice.add(`${w.id}:${region}`); lastPollError = e.message; console.error(`[watch] ${w.name} ${region}: ${e.message}`); }
  }
}

let polling = null;
function pollWatch() { // one check at a time; a second caller waits for the running one
  if (!polling) polling = pollOnce().finally(() => { polling = null; });
  return polling;
}
// Age of the data per house: the price feed's scan and our own order-book scan.
async function scanAges() {
  const s = await setInfo(cfg.home.region, cfg.home.set);
  const out = [];
  for (const f of [cfg.buy, cfg.sell]) {
    const { hk } = await homeHk(f);
    const live = [...livePrices(cfg.home.region, cfg.home.set, f, s.scanned && s.scanned[f]).values()];
    out.push({ faction: f, live: live.length, liveAt: live.length ? Math.max(...live.map((l) => l.t)) : null, prices: (s.scanned && s.scanned[f]) || null, book: db.prepare('SELECT MAX(scan) m FROM bz_scans WHERE hk = ?').get(hk).m || null });
  }
  return out;
}
// What the open pages compare to see whether prices, settings, trades or the timing panel changed since they last loaded them.
const stateRev = (ages) => [BOOT, cfgRev, lastPoll, lastPollError || '', ...ages.map((a) => `${a.faction}:${a.prices}:${a.book}:${a.live}:${a.liveAt}`)].join('|');
let agesSeen = [], agesRetry = 0;
async function version() {
  if (Date.now() >= agesRetry) {
    try { agesSeen = await scanAges(); } catch { agesRetry = Date.now() + 60e3; } // price service down: keep the last answer for a minute
  }
  return { ready: !!lastPoll, state: stateRev(agesSeen), trades: `${BOOT}.${tradesRev}`, timing: [cfg.sell, cfg.buy].map((h) => `${timingOf(h).status}:${timingOf(h).data?.at || 0}`).join() };
}
// Scan times of both houses at the price service, to notice a new scan there between the regular checks.
let polledStamp = null;
const scanStamp = async () => { const s = await setInfo(cfg.home.region, cfg.home.set); return [cfg.home.region, cfg.home.set, ...[cfg.buy, cfg.sell].map((f) => s.scanned?.[f])].join(); };
async function pollOnce() {
  lastPollError = null;
  const stamp = await scanStamp().catch(() => null);
  const same = stamp && stamp === polledStamp, feed = collectBlizzardAll(); // the feed does not wait for the price service
  await watchListed().catch((e) => console.error(`[watch] ${e.message}`));
  const list = [...cfg.watch];
  let next = 0;
  await Promise.all(Array.from({ length: 4 }, async () => { while (next < list.length) await fetchWatch(list[next++], same); })); // four at a time, the list can be long
  if (!same) console.log(`[watch] prices of ${list.length} items read${noPrice.size ? `, ${noPrice.size} failed` : ''}`);
  await feed;
  try { await collectHome(); } catch (e) { try { db.exec('ROLLBACK'); } catch { /* no open transaction */ } lastPollError = e.message; console.error(`[db] ${e.message}`); }
  lastPoll = Date.now(); polledStamp = stamp;
  keepHistory();
}
// Finished days are summed up for good (history.js), and the backup is made when something changed. Never in the way of collecting.
let keeping = false;
async function keepHistory() {
  if (keeping) return; keeping = true;
  try {
    const { region, set } = cfg.home, list = [];
    for (const f of new Set([cfg.sell, cfg.buy])) { const { hk, house } = await homeHk(f); list.push({ house, hk, region, realm: set, faction: f, history: () => houseHistory(region, house), items: () => houseItems(region, set, f) }); }
    await history.sumUp(list);
  } catch (e) { console.error(`[history] ${e.message}`); } finally { keeping = false; }
}
const backupNow = () => history.backupIfChanged(`${tradesRev}:${JSON.stringify(cfg)}`).catch((e) => console.error(`[backup] ${e.message}`));

// ---------- best hours per item ----------
// Every item on its own, from the hourly lowest prices of both houses (hours.js). Worked out again after each new scan.
// hist_fill holds hourly prices from before this app's own scans, read once per item from the price service.
const { hourPattern, confirm, grade } = require('./hours.js');
db.exec('CREATE TABLE IF NOT EXISTS hist_fill(house TEXT, item_id INTEGER, h INTEGER, minp INTEGER, PRIMARY KEY(house, item_id, h)) WITHOUT ROWID');
const HOUR_DAYS = 21, houseKey = (f) => `${cfg.home.region}:${cfg.home.set}:${f}`, soon = () => new Promise((ok) => setImmediate(ok));
function saveFill(f, id, points) { // points: [unix time, price]
  const put = db.prepare('INSERT OR REPLACE INTO hist_fill VALUES(?,?,?,?)'), k = houseKey(f);
  db.exec('BEGIN');
  try { for (const [t, p] of points) if (p > 0) put.run(k, id, Math.floor(t / 3600), p); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
}
async function hourPrices(only) { // { house: Map(item -> Map(hour -> price)) }; only: one item
  const since = Math.floor(Date.now() / 1000) - HOUR_DAYS * 86400, out = {};
  let keep = null;
  if (!only) { // items somebody bought lately, plus everything watched or traded
    keep = new Set([...cfg.watch.map((w) => w.id), ...db.prepare('SELECT DISTINCT item_id id FROM trades WHERE item_id IS NOT NULL').all().map((r) => r.id)]);
    for (const [id, f] of bzStats((await homeHk(cfg.sell)).hk, 72).byId) if (f.sold) keep.add(id);
  }
  for (const f of [cfg.buy, cfg.sell]) {
    const m = out[f] = new Map(), at = (id) => m.get(id) || m.set(id, new Map()).get(id);
    for (const r of db.prepare(`SELECT item_id id, h, minp FROM hist_fill WHERE house = ? AND h >= ? ${only ? 'AND item_id = ?' : ''}`).all(houseKey(f), Math.floor(since / 3600), ...(only ? [only] : []))) if (!keep || keep.has(r.id)) at(r.id).set(r.h, r.minp);
    const one = db.prepare(`SELECT item_id id, minp FROM prices WHERE scan_id = ? AND minp > 0 ${only ? 'AND item_id = ?' : ''}`);
    let i = 0;
    for (const s of db.prepare('SELECT id, scanned FROM scans WHERE region = ? AND realm = ? AND faction = ? AND scanned >= ? ORDER BY scanned').all(cfg.home.region, cfg.home.set, f, since)) {
      const h = Math.floor(s.scanned / 3600);
      for (const r of one.all(s.id, ...(only ? [only] : []))) if (!keep || keep.has(r.id)) at(r.id).set(h, r.minp);
      if (!only && ++i % 4 === 0) await soon(); // other requests get their turn
    }
  }
  return out;
}
const newestHour = (f) => { const m = db.prepare('SELECT MAX(scanned) m FROM scans WHERE region = ? AND realm = ? AND faction = ?').get(cfg.home.region, cfg.home.set, f).m; return m ? Math.floor(m / 3600) : null; };
const hoursKey = () => [houseKey(cfg.buy), houseKey(cfg.sell), db.prepare('SELECT MAX(id) m FROM scans').get().m, hoursFilled].join();
let hoursFilled = 0, hoursNow = null, hoursBusy = null;
async function hoursAll() {
  const key = hoursKey();
  if (hoursNow?.key === key) return hoursNow;
  hoursBusy ||= (async () => {
    const P = await hourPrices(), at = { buy: newestHour(cfg.buy), sell: newestHour(cfg.sell) }, name = new Map(db.prepare('SELECT id, name FROM items').all().map((r) => [r.id, r.name])), items = [];
    let i = 0;
    for (const [id, sp] of P[cfg.sell]) {
      const bp = P[cfg.buy].get(id), side = (p, hi) => { const x = p && hourPattern(p, hi, hi ? at.sell : at.buy); if (x) { delete x.hod; for (const k of ['typ', 'edge', 'now']) if (x[k] != null) x[k] = +x[k].toFixed(3); } return x || null; }, sell = side(sp, true), buy = side(bp, false);
      if (sell || buy) items.push({ id, n: name.get(id) || String(id), sell, buy });
      if (++i % 10 === 0) await soon();
    }
    // Only what sells often enough to have a real price every hour, and your own items: thousands of rarely sold ones would hide the rest.
    const own = new Set([...cfg.watch.map((w) => w.id), ...db.prepare('SELECT DISTINCT item_id id FROM trades WHERE item_id IS NOT NULL').all().map((r) => r.id)]);
    const family = async (k) => { const by = bzStats((await homeHk(cfg[k])).hk, 168).byId; return items.filter((x) => own.has(x.id) || (by.get(x.id)?.sold || 0) >= 100).map((x) => x[k]); };
    const limit = { sell: confirm(await family('sell')), buy: confirm(await family('buy')) }; // which of them are more than luck
    for (const x of items) for (const k of ['sell', 'buy']) if (x[k]) delete x[k].p;
    hoursNow = { key, at: Date.now(), buy: cfg.buy, sell: cfg.sell, items, limit };
    return hoursNow;
  })().finally(() => { hoursBusy = null; });
  return hoursNow && hoursNow.key.split(',').slice(0, 2).join() === key.split(',').slice(0, 2).join() ? hoursNow : hoursBusy; // the last answer stays up while the new one is worked out
}
async function hoursOne(id) {
  await fillHours([id]).catch(() => {});
  const P = await hourPrices(id), { hk } = await homeHk(cfg.sell), sold = Array.from({ length: 24 }, () => ({ n: 0, sold: 0 }));
  for (const r of db.prepare('SELECT s.scan, s.gap, f.sold FROM bz_scans s LEFT JOIN bz_flow f ON f.hk = s.hk AND f.scan = s.scan AND f.item_id = ? WHERE s.hk = ? AND s.classified = 1 AND s.gap BETWEEN 1800 AND 5400').all(id, hk)) {
    const x = sold[new Date((r.scan - r.gap / 2) * 1000).getHours()]; x.n++; x.sold += (r.sold || 0) * 3600 / r.gap;
  }
  const side = (f, hi) => { const p = P[f].get(id), x = p ? hourPattern(p, hi, newestHour(f)) : null; if (x) { const all = hoursNow?.items.find((i) => i.id === id)?.[hi ? 'sell' : 'buy']; x.lvl = x.p == null ? -1 : all ? all.lvl : grade(x, [0.002, 0.01]); delete x.p; } return x; };
  return { id, buy: side(cfg.buy, false), sell: side(cfg.sell, true), sold: sold.map((x) => (x.n ? x.sold / x.n : null)) };
}
// Read the last week from the price service for items this app has not followed for a week itself. Once per item, slowly.
async function fillHours(ids, pause = 0) {
  if (process.argv.includes('--no-poll')) return;
  const s = await setInfo(cfg.home.region, cfg.home.set), has = db.prepare('SELECT 1 FROM hist_fill WHERE house = ? AND item_id = ? LIMIT 1');
  const own = db.prepare('SELECT MIN(scanned) m FROM scans WHERE region = ? AND realm = ? AND faction = ?');
  for (const f of [cfg.buy, cfg.sell]) {
    const m = own.get(cfg.home.region, cfg.home.set, f).m;
    if (m && m < Date.now() / 1000 - 7 * 86400) continue; // own scans reach further back by now
    for (const id of ids) {
      if (has.get(houseKey(f), id)) continue;
      const pts = (await api(`/history/${id}?region=${cfg.home.region}&house=${s.houses[f]}&period=7d`)).points || [];
      saveFill(f, id, pts.length ? pts.map((p) => [p[0], p[1]]) : [[0, 1]]); // the marker row says: asked, nothing there
      if (pause) await new Promise((ok) => setTimeout(ok, pause));
    }
  }
}
let filling = false;
async function fillHoursAll() { // watched and traded items first, then the most traded ones by gold
  if (filling) return; filling = true;
  try {
    const top = [...bzStats((await homeHk(cfg.sell)).hk, 72).byId.values()].filter((f) => f.sold >= 3).sort((a, b) => b.value - a.value).slice(0, 400).map((f) => f.id);
    const mine = [...cfg.watch.map((w) => w.id), ...db.prepare('SELECT DISTINCT item_id id FROM trades WHERE item_id IS NOT NULL').all().map((r) => r.id)];
    await fillHours([...new Set([...mine, ...top])], 700);
    hoursFilled++; // now everything is worked out again with it
  } catch (e) { console.error(`[hours] ${e.message}`); } finally { filling = false; }
}

async function watchHistory(id, region, set) {
  const s = await setInfo(region, set);
  const get = (f) => cached(`h1:${id}:${region}:${s.houses[f]}`, 15 * 60e3,
    () => api(`/history/${id}?region=${region}&house=${s.houses[f]}&period=7d`));
  const [b, sl] = await Promise.all([get(cfg.buy), get(cfg.sell)]);
  // the service sends 7 days; older hours come from this app's own scans
  const own = db.prepare('SELECT s.scanned ts, p.minp FROM scans s JOIN prices p ON p.scan_id = s.id AND p.item_id = ? WHERE s.region = ? AND s.realm = ? AND s.faction = ? AND s.scanned >= ? AND s.scanned < ? AND p.minp > 0 ORDER BY s.scanned');
  const pts = (j, f) => { const p = (j.points || []).map((x) => ({ ts: x[0], minp: x[1] })), now = Math.floor(Date.now() / 1000); return [...own.all(id, region, set, f, now - 14 * 86400, p[0]?.ts ?? now), ...p]; };
  return { buy: pts(b, cfg.buy), sell: pts(sl, cfg.sell), cut: cfg.cuts[cfg.sell] ?? 0.05 };
}

// ---------- order book log ----------
// Every hourly scan, the full order book (each price level) of the items the user cares about is kept: favourites and
// anything in My trades, on both home houses. book_marks records that an item was logged at a scan even when its book
// was empty. Kept as long as the other hourly data.
db.exec(`CREATE TABLE IF NOT EXISTS book_log(hk TEXT, scan INTEGER, item_id INTEGER, price INTEGER, qty INTEGER, n INTEGER, PRIMARY KEY(hk, item_id, scan, price)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS book_marks(hk TEXT, scan INTEGER, item_id INTEGER, PRIMARY KEY(hk, item_id, scan)) WITHOUT ROWID`);
const loggedItems = () => [...new Set([...(cfg.favorites || []), ...db.prepare('SELECT DISTINCT item_id FROM trades WHERE item_id IS NOT NULL').all().map((r) => r.item_id)])];
function logBooks(hk, scan, only) {
  const ids = only || loggedItems();
  if (!ids.length || !scan) return;
  const mark = db.prepare('INSERT OR IGNORE INTO book_marks VALUES(?,?,?)');
  const snap = db.prepare("INSERT OR REPLACE INTO book_log SELECT ?, ?, item_id, price, SUM(qty), COUNT(*) FROM bz_live INDEXED BY bz_live_item WHERE hk = ? AND item_id = ? AND variant = '' AND price > 0 GROUP BY price");
  for (const id of ids) if (mark.run(hk, scan, id).changes) snap.run(hk, scan, hk, id);
  if (!only) {
    const old = Math.floor(Date.now() / 1000) - KEEP_DAYS * 86400;
    db.prepare('DELETE FROM book_log WHERE scan < ?').run(old);
    db.prepare('DELETE FROM book_marks WHERE scan < ?').run(old);
  }
}
// Make sure the latest scan of both home houses is logged (after a restart, or for an item starred a minute ago).
async function logBooksNow(only) {
  for (const f of new Set([cfg.buy, cfg.sell])) {
    try { const { hk } = await homeHk(f); logBooks(hk, db.prepare('SELECT MAX(scan) m FROM bz_scans WHERE hk = ?').get(hk).m, only); } catch { /* house not tracked */ }
  }
}
// The logged history of one item: per house, per scan, the lowest price, the stock, and what changed since the scan before.
async function bookHistory(id) {
  const logged = loggedItems().includes(id), out = { id, logged, buy: cfg.buy, sell: cfg.sell, houses: [] };
  if (logged) await logBooksNow([id]);
  for (const f of [cfg.sell, cfg.buy]) {
    let hk; try { ({ hk } = await homeHk(f)); } catch { continue; }
    const scans = db.prepare('SELECT scan FROM book_marks WHERE hk = ? AND item_id = ? ORDER BY scan DESC LIMIT 240').all(hk, id).map((r) => r.scan).reverse();
    if (!scans.length) { out.houses.push({ faction: f, scans: [] }); continue; }
    const by = new Map(scans.map((s) => [s, []]));
    for (const r of db.prepare('SELECT scan, price, qty, n FROM book_log WHERE hk = ? AND item_id = ? AND scan >= ? ORDER BY scan, price').all(hk, id, scans[0])) by.get(r.scan)?.push(r);
    let prev = null;
    const list = scans.map((scan) => {
      const L = by.get(scan), cur = new Map(L.map((l) => [l.price, l.qty]));
      const row = { scan, low: L[0]?.price ?? null, units: L.reduce((a, l) => a + l.qty, 0), auctions: L.reduce((a, l) => a + l.n, 0), nLevels: L.length, changes: null };
      if (prev) {
        const ch = [];
        for (const [p, q] of cur) { const d = q - (prev.get(p) || 0); if (d) ch.push({ price: p, d, now: q }); }
        for (const [p, q] of prev) if (!cur.has(p)) ch.push({ price: p, d: -q, now: 0 });
        row.added = ch.filter((c) => c.d > 0).reduce((a, c) => a + c.d, 0); row.removed = -ch.filter((c) => c.d < 0).reduce((a, c) => a + c.d, 0);
        row.changes = ch.sort((a, b) => Math.abs(b.d) - Math.abs(a.d)).slice(0, 8);
      }
      prev = cur;
      return row;
    });
    out.houses.push({ faction: f, scans: list, latest: by.get(scans.at(-1)).slice(0, 40) });
  }
  return out;
}

// ---------- buy out and relist ----------
// For every item on one house: the cheapest set of listings worth buying up and putting back at a higher price.
// Two shapes: buy everything below a price gap and relist just under the next seller, or buy the whole book and set
// the price yourself (capped at 1.5x the item's usual price so one absurd listing cannot invent a profit).
// Assumes every unit resells at the relist price, which is the best case: others can undercut or restock.
async function resetScan(house, budget, minProfit, only) { // only: one item, shown even when it fails the tests, with the reason
  const { region, set } = cfg.home, cut = cfg.cuts[house] ?? 0.05;
  const { hk } = await homeHk(house);
  const H = await houseItems(region, set, house);
  const srcHouse = house === cfg.buy ? null : cfg.buy; // where anyone (you included) could restock from
  const SRC = srcHouse ? await houseItems(region, set, srcHouse).catch(() => null) : null;
  const own = bzStats(hk, 7 * 24), vp = vendorMap();
  const scanAt = db.prepare('SELECT MAX(scan) m FROM bz_scans WHERE hk = ?').get(hk).m || null;
  const books = new Map();
  for (const r of db.prepare("SELECT item_id id, price, SUM(qty) q FROM bz_live WHERE hk = ? AND variant = '' AND price > 0 GROUP BY item_id, price ORDER BY item_id, price").all(hk))
    (books.get(r.id) || books.set(r.id, []).get(r.id)).push(r);
  const out = [];
  for (const [id, L] of books) {
    if (only && id !== only) continue;
    const info = H.items.get(id);
    if (!info) continue;
    const ref = info.avgSale || info.med || 0; // the item's usual price: what it actually sells for; listing medians are skewed by absurd listings
    let units = 0, cost = 0, best = null, loose = null;
    for (let k = 0; k < L.length; k++) {
      units += L[k].q; cost += L[k].q * L[k].price;
      const over = cost > budget;
      if (over && !only) break;
      const whole = k === L.length - 1;
      let relist = whole ? ref : L[k + 1].price - 1, capped = false;
      if (!whole && ref && relist > ref * 1.5) { relist = Math.round(ref * 1.5); capped = true; }
      if (!relist) { if (over) break; continue; }
      const profit = Math.round(units * relist * (1 - cut) - cost);
      const cand = { units, cost, levels: k + 1, whole, relist, capped, profit, top: L[k].price, next: whole ? null : L[k + 1].price };
      const why = over ? 'it costs more than your budget' : relist < L[k].price * 1.2 ? 'the price to relist at is less than 20% above the last one you would buy' // no real gap above what was bought
        : profit < minProfit ? 'the profit is under your "Profit from"' : profit / cost < 0.2 ? 'the return is under 20%' : '';
      if (!why) { if (!best || profit > best.profit) best = cand; }
      else if (only && (!loose || (loose.over && !over) || (loose.over === over && profit > loose.profit))) loose = { ...cand, why, over };
      if (over) break;
    }
    if (!best) { if (!loose) continue; best = loose; }
    const st = own.byId.get(id), soldDay = own.hours >= 6 ? (st?.sold || 0) / (own.hours / 24) : null, src = SRC?.items.get(id);
    const vendor = vp.get(id) ?? null;
    // Restock risk: can the other house supply the item below the relist price, and how much of it?
    const cheaper = src && src.minp != null && src.minp < best.relist * (1 - cut);
    const restock = !cheaper ? 'low' : (src.qty || 0) >= best.units * 2 ? 'high' : (src.qty || 0) >= best.units * 0.5 ? 'some' : 'low';
    out.push({
      restock,
      id, name: info.name, q: info.q, ...best, totalLevels: L.length, bookUnits: L.reduce((a, l) => a + l.q, 0), low: L[0].price, avg: Math.round(best.cost / best.units),
      roi: best.profit / best.cost, ref: ref || null, spd: info.spd || 0, soldDay, days: info.spd ? best.units / info.spd : null,
      srcLow: src?.minp ?? null, srcQty: src?.qty ?? null, vendor, deposit: vendor == null ? null : best.units * feeOf(id, vendor, house, 24),
    });
  }
  out.sort((a, b) => b.profit - a.profit);
  return { house, srcHouse, cut, scanAt, trackedHours: own.hours, budget, items: out.slice(0, 500), total: out.length,
    none: only && !out.length ? (!books.has(only) ? `None is listed on ${house} in the last scan.` : !H.items.get(only) ? `The price service does not know this item on ${house}.` : 'There is no higher price to relist at, and no usual price is known.') : undefined };
}

// ---------- best time to buy and sell ----------
// Hour-of-day pattern from 7 days of hourly lowest prices (watched and traded items plus the most traded ones),
// weekday pattern from the daily history of every item. Recomputed twice a day in the background; kept in data/timing.json.
const timings = {}; // by selling house
const timingFile = (sell) => path.join(DATA, sell === 'neutral' ? 'timing.json' : `timing-${sell}.json`);
function timingOf(sell) {
  if (!timings[sell]) {
    const t = timings[sell] = { status: 'idle', progress: 0, error: null, data: null };
    try { t.data = JSON.parse(fs.readFileSync(timingFile(sell), 'utf8')); t.status = 'ready'; } catch { /* not computed yet */ }
  }
  return timings[sell];
}
const tmean = (a) => { // mean without the top and bottom tenth
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y), k = Math.floor(s.length * 0.1), t = s.slice(k, s.length - k || undefined);
  return t.reduce((x, y) => x + y, 0) / t.length;
};
async function computeTiming(sell = cfg.sell) {
  const timing = timingOf(sell);
  if (timing.status === 'running') return;
  Object.assign(timing, { status: 'running', progress: 0, error: null });
  try {
    const { region, set } = cfg.home, buy = [cfg.buy, cfg.sell].find((h) => h !== sell), cut = cfg.cuts[sell] ?? 0.05;
    const s = await setInfo(region, set);
    const [B, S, HB, HS] = await Promise.all([houseItems(region, set, buy), houseItems(region, set, sell), houseHistory(region, s.houses[buy]), houseHistory(region, s.houses[sell])]);
    // weekday: each day's market price against the other days of the same week
    const fi = HS.fields.indexOf('mkt');
    const ser = (H, id) => { const it = H.items[id]; return it ? it.map((d) => (d && d[fi] > 0 ? d[fi] : null)) : null; };
    const detrend = (a) => a.map((v, i) => { if (v == null) return null; const w = a.filter((x, j) => j !== i && Math.abs(j - i) <= 3 && x != null); return w.length >= 4 ? v / median(w) : null; });
    const dow = Array.from({ length: 7 }, () => ({ sell: [], buy: [], spread: [] }));
    const bDay = new Map(HB.days.map((d, i) => [d, i]));
    const perDay = HS.days.map(() => ({ sell: [], buy: [] })); // the same ratios by date, to see in how many weeks the pattern held
    let nDaily = 0;
    for (const id of Object.keys(HS.items)) {
      const ss = ser(HS, id), bbRaw = ser(HB, id);
      if (!ss || !bbRaw) continue;
      const bb = HS.days.map((d) => (bDay.has(d) ? bbRaw[bDay.get(d)] : null));
      const need = Math.floor(HS.days.length * 0.8);
      if (ss.filter((x) => x != null).length < need || bb.filter((x) => x != null).length < need) continue;
      nDaily++;
      const ds = detrend(ss), dbu = detrend(bb), dsp = detrend(ss.map((v, i) => (v != null && bb[i] != null ? (v * (1 - cut)) / bb[i] : null)));
      HS.days.forEach((ts, i) => {
        const d = dow[new Date(ts * 1000).getUTCDay()];
        if (ds[i] != null) d.sell.push(ds[i]); if (dbu[i] != null) d.buy.push(dbu[i]); if (dsp[i] != null) d.spread.push(dsp[i]);
        if (ds[i] != null) perDay[i].sell.push(ds[i]); if (dbu[i] != null) perDay[i].buy.push(dbu[i]);
      });
    }
    // hour of day
    const mineIds = new Set([...cfg.watch.map((w) => w.id), ...db.prepare("SELECT DISTINCT item_id FROM trades WHERE item_id IS NOT NULL AND status IN ('listed', 'holding')").all().map((r) => r.item_id)].filter(Boolean));
    const top = [...S.items.values()].filter((i) => B.items.has(i.id) && (i.spd || 0) >= 5 && i.minp > 500).sort((a, b) => (b.spd || 0) - (a.spd || 0)).slice(0, 70).map((i) => i.id);
    const ids = [...new Set([...mineIds, ...top])];
    const hod = Array.from({ length: 24 }, () => ({ sell: [], buy: [], margin: [], su: 0, sd: 0, sn: 0, bu: 0, bd: 0, bn: 0 }));
    const byDate = new Map(); // hour-of-day ratios by local date, to see on how many days the pattern held
    const mine = [];
    let done = 0;
    for (const id of ids) {
      const pts = {};
      for (const f of [sell, buy]) {
        try { pts[f] = (await api(`/history/${id}?region=${region}&house=${s.houses[f]}&period=7d`)).points.filter((p) => p[1] > 0).map((p) => [p[0], p[1]]).sort((a, b) => a[0] - b[0]); } catch { pts[f] = []; }
        await new Promise((ok) => setTimeout(ok, 350)); // stay well inside the API's rate limit
      }
      const own = Array.from({ length: 24 }, () => []);
      for (const f of [sell, buy]) {
        const p = pts[f], isSell = f === sell;
        if (p.length < 100) continue;
        p.forEach(([ts, v], i) => {
          const r = v / median(p.slice(Math.max(0, i - 12), i + 13).map((x) => x[1])), h = new Date(ts * 1000).getHours(), o = hod[h];
          if (r > 0.3 && r < 3) { o[isSell ? 'sell' : 'buy'].push(r); if (isSell) own[h].push(r);
            const dk = new Date(ts * 1000).toLocaleDateString('sv'); if (!byDate.has(dk)) byDate.set(dk, Array.from({ length: 24 }, () => ({ sell: [], buy: [] })));
            byDate.get(dk)[h][isSell ? 'sell' : 'buy'].push(r); }
          if (i) { const up = v > p[i - 1][1] * 1.005, dn = v < p[i - 1][1] * 0.995; if (isSell) { o.sn++; o.su += up; o.sd += dn; } else { o.bn++; o.bu += up; o.bd += dn; } }
        });
      }
      const bm = new Map(pts[buy]);
      for (const [ts, v] of pts[sell]) { const hv = bm.get(ts); if (hv) hod[new Date(ts * 1000).getHours()].margin.push((v * (1 - cut) - hv) / hv); }
      if (mineIds.has(id) && own.some((a) => a.length)) mine.push({ id, name: (S.items.get(id) || B.items.get(id))?.name || String(id), blocks: [0, 4, 8, 12, 16, 20].map((b) => tmean(own.slice(b, b + 4).flat())) });
      timing.progress = ++done / ids.length;
    }
    // own order-book tracking: units sold on the sell house per hour of day
    let sold = null;
    try {
      const { hk } = await homeHk(sell);
      const byH = Array.from({ length: 24 }, () => ({ n: 0, sold: 0 }));
      for (const r of db.prepare('SELECT s.scan, s.gap, (SELECT SUM(sold) FROM bz_flow f WHERE f.hk = s.hk AND f.scan = s.scan) sold FROM bz_scans s WHERE s.hk = ? AND s.classified = 1 AND s.gap BETWEEN 1800 AND 5400').all(hk)) {
        const h = new Date((r.scan - r.gap / 2) * 1000).getHours(); byH[h].n++; byH[h].sold += (r.sold || 0) * 3600 / r.gap;
      }
      sold = byH.map((x) => (x.n ? { n: x.n, perHour: Math.round(x.sold / x.n) } : null));
    } catch { /* not tracked */ }
    timing.data = {
      at: Date.now(), region, set, label: s.label, buy, sell, cut, hourlyItems: ids.length, dailyItems: nDaily, dailyDays: HS.days.length,
      hours: hod.map((o, h) => ({ h, sell: tmean(o.sell), buy: tmean(o.buy), margin: median(o.margin), sellUp: o.sn ? o.su / o.sn : null, sellDown: o.sn ? o.sd / o.sn : null, buyUp: o.bn ? o.bu / o.bn : null, buyDown: o.bn ? o.bd / o.bn : null })),
      days: dow.map((d, i) => ({ d: i, sell: tmean(d.sell), buy: tmean(d.buy), spread: tmean(d.spread), n: d.sell.length })),
      daily: HS.days.map((t, i) => ({ t, sell: tmean(perDay[i].sell), buy: tmean(perDay[i].buy) })),
      hourDays: [...byDate].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([date, hs]) => ({ date, sell: hs.map((x) => tmean(x.sell)), buy: hs.map((x) => tmean(x.buy)) })),
      mine, sold,
    };
    fs.writeFileSync(timingFile(sell), JSON.stringify(timing.data));
    timing.status = 'ready';
    console.log(`[timing] patterns recomputed from ${ids.length} items (hourly) and ${nDaily} items (daily)`);
  } catch (e) { timing.status = timing.data ? 'ready' : 'idle'; timing.error = e.message; console.error(`[timing] ${e.message}`); }
}
const timingStale = (sell) => { const d = timingOf(sell).data; return !d || Date.now() - d.at > 12 * 3600e3 || d.buy !== [cfg.buy, cfg.sell].find((h) => h !== sell) || d.sell !== sell || d.set !== cfg.home.set || d.region !== cfg.home.region; };
// both selling houses, one after the other: they share the same price histories
async function refreshTimings() { for (const h of [cfg.sell, cfg.buy]) if (timingStale(h)) await computeTiming(h); }

// ---------- more like your picks ----------
// Every item with its lowest price on both houses and the sales seen there: what similar.js looks through.
async function marketNow() {
  const { region, set } = cfg.home, { buy, sell } = cfg;
  const [B0, S0] = await Promise.all([houseItems(region, set, buy), houseItems(region, set, sell)]);
  const B = withLive(B0, region, set, buy, S0), S = withLive(S0, region, set, sell, B0);
  const hkS = (await homeHk(sell)).hk, week = bzStats(hkS, 168), late = bzStats(hkS, 72), want = bzStats((await homeHk(buy)).hk, 168);
  const vp = vendorMap(), gear = gearIds();
  const out = [];
  for (const id of new Set([...B.items.keys(), ...S.items.keys()])) {
    const b = B.items.get(id), s = S.items.get(id), w = week.byId.get(id), l = late.byId.get(id), wanted = want.byId.get(id)?.sold || 0, v = vp.get(id);
    // deposits lost before one sells: failed auctions per sale x the 2-hour deposit (gear on neutral costs 5x), as in scan()
    const lost = v == null ? 0 : Math.round(Math.max(1, v * depositRate(sell, 2) * (sell === 'neutral' && gear.has(id) ? 5 : 1)) * (w?.expired || 0) / Math.max(w?.sold || 0, 0.5));
    out.push({ id, name: (b || s).name, h: b?.minp ?? null, s: s?.minp ?? null, avg: l?.sold ? Math.round(l.value / l.sold) : null, soldDay: late.hours >= 1 ? (l?.sold || 0) / (late.hours / 24) : 0,
      sold: w?.sold || 0, days: week.hours / 24, wanted, wantDay: want.hours >= 1 ? wanted / (want.hours / 24) : 0, lost });
  }
  return out;
}
const itemLimit = () => purse(db.prepare(`SELECT * FROM trades WHERE ${NOT_OWN}`).all()).limit;
const cameBackUnseen = require('./returned.js');
const history = require('./history.js')({ db, home: HOME, files: [CFG_FILE, path.join(DIR, 'profiles', 'profiles.json')] }); // what is kept for good, and the backup
const ownSales = require('./likely.js')(db); // what most likely sold, by the hourly scans
const similar = require('./similar.js')({ db, getCfg: () => cfg, saveCfg, bzToken, market: marketNow, vendorMap, itemLimit });

// ---------- http ----------
// ---------- in-game item icons ----------
// Blizzard's item media gives the icon address; the picture is fetched once and kept in data/icons, so the page
// loads icons from this server only. A few lookups at a time; an item Blizzard has no icon for is retried after a day.
const ICONS = path.join(DATA, 'icons');
fs.mkdirSync(ICONS, { recursive: true });
const iconBusy = new Map(), iconMiss = new Map(), iconQueue = [];
let iconActive = 0;
function iconSlot() { // at most 4 icon lookups run at once
  if (iconActive < 4) { iconActive++; return Promise.resolve(); }
  return new Promise((ok) => iconQueue.push(ok));
}
function iconDone() { const next = iconQueue.shift(); if (next) next(); else iconActive--; }
async function fetchIcon(id, file) {
  await iconSlot();
  try {
    const t = await bzToken(), region = cfg.home.region;
    for (const ns of [`static-forever-${region}`, `static-classic1x-${region}`]) {
      let r;
      for (let attempt = 0; attempt < 3; attempt++) {
        r = await fetchFor(20, `https://${region}.api.blizzard.com/data/wow/media/item/${id}?namespace=${ns}&locale=en_US`, { headers: { Authorization: 'Bearer ' + t } });
        if (r.status !== 429) break;
        await new Promise((ok) => setTimeout(ok, 2000));
      }
      if (!r.ok) continue;
      const url = ((await r.json()).assets || []).find((a) => a.key === 'icon')?.value;
      if (!url || !/^https:\/\/render\.worldofwarcraft\.com\//.test(url)) continue;
      const img = await fetchFor(20, url);
      if (!img.ok) continue;
      const buf = Buffer.from(await img.arrayBuffer());
      if (buf.length < 100 || buf.length > 200000) continue;
      fs.writeFileSync(file + '.tmp', buf); fs.renameSync(file + '.tmp', file);
      return true;
    }
    return false;
  } finally { iconDone(); }
}
async function sendIcon(res, id) {
  const file = path.join(ICONS, id + '.jpg');
  if (!fs.existsSync(file)) {
    if ((iconMiss.get(id) || 0) > Date.now()) { res.writeHead(404, { 'Cache-Control': 'max-age=3600' }); return res.end(); }
    if (!iconBusy.has(id)) iconBusy.set(id, fetchIcon(id, file).catch(() => false).finally(() => iconBusy.delete(id)));
    if (!(await iconBusy.get(id))) { iconMiss.set(id, Date.now() + 24 * 3600e3); res.writeHead(404, { 'Cache-Control': 'max-age=3600' }); return res.end(); }
  }
  res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=2592000, immutable' });
  res.end(fs.readFileSync(file));
}
const send = (res, code, body, type = 'application/json', ready = false) => { // ready: body is JSON text already
  res.writeHead(code, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(type === 'application/json' && !ready ? JSON.stringify(body) : body);
};
const readBody = (req) => new Promise((ok) => { let d = ''; req.on('data', (c) => (d += c)); req.on('end', () => { try { ok(JSON.parse(d || '{}')); } catch { ok({}); } }); });
const FACTIONS = ['alliance', 'horde', 'neutral'];
const PORT = +(process.argv[process.argv.indexOf('--port') + 1] || 0) || process.env.PORT || cfg.port;

// Where the page answers: only this computer, unless "host" in config.json says otherwise.
const HOST = process.env.AUCTIONEER_HOME ? '127.0.0.1' : cfg.host || '127.0.0.1'; // behind gateway.js: only this computer
// The page has no login, so other websites open in the same browser must not be able to use it. Requests are taken only
// under this machine's own names and addresses (or a name listed in "allowedHosts"), and changes only from the page itself.
function refused(req) {
  let name;
  try { name = new URL('http://' + req.headers.host).hostname.toLowerCase(); } catch { return 'bad host name'; }
  const known = net.isIP(name.replace(/^\[|\]$/g, '')) || !name.includes('.') || /\.(local|lan|home\.arpa|ts\.net)$/.test(name)
    || name === os.hostname().toLowerCase() || (cfg.allowedHosts || []).some((h) => String(h).toLowerCase() === name);
  if (!known) return `"${name}" is not in allowedHosts in config.json`;
  if (req.method !== 'GET' && req.headers.origin) {
    let from;
    try { from = new URL(req.headers.origin).host; } catch { /* "null" and other odd origins */ }
    if (from !== req.headers.host.toLowerCase()) return 'this change did not come from the page itself';
  }
  return null;
}

const server = http.createServer(async (req, res) => {
  const no = refused(req);
  if (no) return send(res, 403, { error: no });
  const u = new URL(req.url, 'http://x');
  const q = u.searchParams;
  try {
    if (u.pathname === '/') return send(res, 200, fs.readFileSync(path.join(DIR, 'index.html'), 'utf8'), 'text/html');
    const im = /^\/icon\/(\d{1,9})$/.exec(u.pathname);
    if (im) return await sendIcon(res, +im[1]);
    if (u.pathname === '/api/state') {
      const realms = {};
      for (const r of cfg.regions) realms[r] = (await houses(r)).sets.filter((s) => !s.empty).map((s) => ({ set: s.set, label: s.label }));
      const { hk } = await homeHk();
      const ages = await scanAges();
      const own = bzStats(hk, 168);
      return send(res, 200, {
        rev: stateRev(ages), cfg, realms, blizzard: bzStatus(), lastPoll, lastPollError, nextPoll: lastPoll + cfg.pollMinutes * 60e3,
        watch: cfg.watch.map((w) => ({ ...w, rows: watchRows(w.id, true), book: bzBook(hk, w.id), flow: own.byId.get(w.id) || null })),
        ownHours: own.hours, ages,
      });
    }
    if (u.pathname === '/api/version') return send(res, 200, await version());
    if (u.pathname === '/api/blizzard' && req.method === 'POST') {
      const b = await readBody(req);
      if (b.clear) { bz = null; bzTok = null; fs.rmSync(BZ_FILE, { force: true }); return send(res, 200, bzStatus()); }
      const id = String(b.id || '').trim(), secret = String(b.secret || '').trim();
      if (id && secret) { bz = { id, secret }; bzTok = null; fs.writeFileSync(BZ_FILE, JSON.stringify(bz)); }
      if (!bz) return send(res, 400, { error: 'Enter both the client ID and the secret.' });
      await probeBlizzard();
      collectBlizzardAll();
      return send(res, 200, bzStatus());
    }
    if (u.pathname === '/api/rescan' && req.method === 'POST') { // drop cached house lists and check everything now
      for (const k of [...cache.keys()]) if (/^(houses|items|hist|h1):/.test(k)) cache.delete(k);
      polledStamp = null;
      await pollWatch();
      return send(res, 200, { ok: true, error: lastPollError });
    }
    if (u.pathname === '/api/live' && req.method === 'POST') { // the price scan copied out of the addon
      const r = await saveLive((await readBody(req)).text);
      return send(res, r.error ? 400 : 200, r);
    }
    if (u.pathname === '/api/ahlog' && req.method === 'POST') { // the log copied out of the addon
      const b = await readBody(req);
      if (b.resolve) { db.prepare("UPDATE ah_events SET result = 'settled' WHERE uid = ? AND result = 'open'").run(String(b.resolve)); return send(res, 200, { ok: true }); }
      const r = b.undo ? undoAhLog(+b.undo) : await importAhLog(b.text);
      if (!r.error && !b.undo) db.prepare('INSERT OR REPLACE INTO ah_checked VALUES(1, ?)').run(Date.now());
      return send(res, r.error ? 400 : 200, r);
    }
    if (u.pathname === '/api/ahlog') return send(res, 200, { // open events, or all of them with ?all=1
      events: db.prepare(`SELECT * FROM ah_events ${q.get('all') ? '' : "WHERE result = 'open'"} ORDER BY t DESC, seq DESC LIMIT 1000`).all().map((r) => ({ ...r, data: JSON.parse(r.data), rows: JSON.parse(r.rows) })),
      imports: db.prepare('SELECT id, t, log_start, undone FROM ah_imports ORDER BY id DESC LIMIT 20').all(),
    });
    if (u.pathname === '/api/activity') return send(res, 200, { list: +q.get('id') ? activity(3650, +q.get('id')) : activity(14) });
    if (u.pathname === '/api/trades' && req.method === 'GET') return send(res, 200, await tradesText(), 'application/json', true);
    if (u.pathname === '/api/third') { // the house of the other faction: its lowest prices now, or one item's last 7 days
      const f = FACTIONS.find((x) => x !== cfg.buy && x !== cfg.sell), id = +q.get('id'), { region, set } = cfg.home;
      if (!f) return send(res, 200, { house: null });
      if (id) {
        const si = await setInfo(region, set), j = await cached(`h1:${id}:${region}:${si.houses[f]}`, 15 * 60e3, () => api(`/history/${id}?region=${region}&house=${si.houses[f]}&period=7d`));
        return send(res, 200, { house: f, points: (j.points || []).map((x) => ({ ts: x[0], minp: x[1] })) });
      }
      const b = await nowItems(region, set, f);
      return send(res, 200, { house: f, prices: Object.fromEntries([...b.items].filter(([, v]) => v.minp > 0).map(([k, v]) => [k, v.minp])) });
    }
    if (u.pathname === '/api/sparks') { // small price lines for the phone lists: lowest price on the selling house, 28 steps of 6 hours
      const ids = [...new Set((q.get('ids') || '').split(',').map(Number).filter((n) => n > 0))].slice(0, 200), t0 = Math.floor(Date.now() / 1000) - 7 * 86400, items = {};
      if (ids.length) for (const r of db.prepare(`SELECT p.item_id id, s.scanned t, p.minp v FROM scans s JOIN prices p ON p.scan_id = s.id AND p.item_id IN (${ids.map(() => '?')})
        WHERE s.region = ? AND s.realm = ? AND s.faction = ? AND s.scanned >= ? AND p.minp > 0 ORDER BY s.scanned`).all(...ids, cfg.home.region, cfg.home.set, cfg.sell, t0)) (items[r.id] ||= Array(28).fill(null))[Math.min(27, Math.floor((r.t - t0) / 21600))] = r.v;
      return send(res, 200, { house: cfg.sell, items });
    }
    if (u.pathname === '/api/pricelist') { // lowest price now of every traded and watched item on both houses, for the downloads
      const ids = [...new Set([...cfg.watch.map((w) => w.id), ...db.prepare('SELECT DISTINCT item_id FROM trades WHERE item_id IS NOT NULL').all().map((r) => r.item_id)])], houses = {};
      for (const f of new Set([cfg.buy, cfg.sell])) { const b = await nowItems(cfg.home.region, cfg.home.set, f).catch(() => null); houses[f] = Object.fromEntries(ids.map((id) => [id, b?.items?.get(id)?.minp ?? null])); }
      return send(res, 200, { houses });
    }
    if (u.pathname === '/api/deposit') { // vendor price (saved or looked up) and the deposit it gives for this house and length
      const id = +q.get('id') || null, name = q.get('name') || '', house = q.get('house'), hours = +q.get('hours') || 24;
      const v = await vendorInfo(id, name).catch(() => ({ price: null, src: null }));
      return send(res, 200, { vendor: v.price, src: v.src, rate: depositRate(house, hours), deposit: await depositFor(id, house, hours, name) });
    }
    if (u.pathname === '/api/fees') return send(res, 200, await listFees(+q.get('id') || null, ''));
    if (u.pathname === '/api/gold' && req.method === 'POST') { // gold put in or taken out, for the Portfolio section
      const b = await readBody(req), a = b.add;
      if (a) {
        if (!Number.isSafeInteger(a.amount) || !a.amount || Math.abs(a.amount) > 1e11) return send(res, 400, { error: 'Type an amount of gold.' });
        const t = Number.isFinite(a.t) && a.t > 0 && a.t <= Date.now() + 86400e3 ? Math.round(a.t) : Date.now();
        db.prepare('INSERT INTO gold_moves(t, amount, note) VALUES(?, ?, ?)').run(t, a.amount, String(a.note ?? '').trim().slice(0, 100));
        shiftGold(t, a.amount);
      }
      if (b.due) {
        if (!Number.isSafeInteger(b.due.amount) || b.due.amount <= 0 || b.due.amount > 1e11) return send(res, 400, { error: 'Type an amount of gold.' });
        db.prepare('INSERT INTO gold_due(t, amount, note) VALUES(?, ?, ?)').run(Date.now(), b.due.amount, String(b.due.note ?? '').trim().slice(0, 100));
      }
      const due = Number.isInteger(b.paid) && db.prepare('SELECT * FROM gold_due WHERE id = ?').get(b.paid);
      const paid = due ? b.amount ?? due.amount : 0; // all of it, or a part: the rest stays to pay
      if (due && (!Number.isSafeInteger(paid) || paid <= 0 || paid > due.amount)) return send(res, 400, { error: 'Type an amount up to what is still to pay.' });
      if (due) { // paid now: from here on it is gold taken out
        const t = Date.now();
        db.prepare('INSERT INTO gold_moves(t, amount, note) VALUES(?, ?, ?)').run(t, -paid, due.note ? `${due.note}, paid` : '');
        shiftGold(t, -paid);
      }
      if (due && paid < due.amount) db.prepare('UPDATE gold_due SET amount = amount - ? WHERE id = ?').run(paid, due.id);
      else if (due || Number.isInteger(b.dueDelete)) db.prepare('DELETE FROM gold_due WHERE id = ?').run(due ? due.id : b.dueDelete);
      const gone = Number.isInteger(b.delete) && db.prepare('SELECT * FROM gold_moves WHERE id = ?').get(b.delete);
      if (gone) { db.prepare('DELETE FROM gold_moves WHERE id = ?').run(gone.id); shiftGold(gone.t, -gone.amount); }
      if (Array.isArray(b.capital)) { // the characters whose gold is the trading capital
        cfg.capital = [...new Set(b.capital.filter((n) => typeof n === 'string' && n && n.length <= 60))].slice(0, 50);
        saveCfg();
        if (!cfg.capital.length) db.exec('DELETE FROM gold_seen');
        settleGold();
      }
      tradesRev++;
      return send(res, 200, await listTrades());
    }
    if (u.pathname === '/api/trades' && req.method === 'POST') {
      const b = await readBody(req);
      tradesRev++; // here too, in case something below fails halfway
      if (b.add) {
        const t = cleanTrade(b.add, false);
        if (!t.item) return send(res, 400, { error: 'Item name is needed.' });
        typedVendor(b.add, t.item_id, t.item);
        if (t.deposit == null && t.sell_house) t.deposit = await depositFor(t.item_id, t.sell_house, t.hours ?? 24, t.item);
        const n = Math.min(50, Math.max(1, Math.round(+b.copies) || 1)); // one row per auction
        const ins = db.prepare('INSERT INTO trades(created, item_id, item, qty, buy_house, buy_price, sell_house, list_price, deposit, status, note, hours) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)');
        for (let i = 0; i < n; i++) ins.run(Date.now(), t.item_id ?? null, t.item, t.qty, t.buy_house ?? null, t.buy_price ?? null, t.sell_house ?? null, t.list_price ?? null, t.deposit ?? null, t.status, t.note ?? '', t.hours ?? null);
      }
      if (b.update && Number.isInteger(b.update.id)) {
        const t = cleanTrade(b.update, true);
        if (t.status) t.closed = ['sold', 'expired', 'cancelled'].includes(t.status) ? Date.now() : null; // when it succeeded or failed
        const keys = Object.keys(t);
        if (keys.length) db.prepare(`UPDATE trades SET ${keys.map((k) => k + ' = ?').join(', ')} WHERE id = ?`).run(...keys.map((k) => t[k]), b.update.id);
      }
      if (b.listHolding) { // put every held copy of one item up at the same price
        const t = cleanTrade(b.listHolding, true);
        if (!t.item || !t.list_price) return send(res, 400, { error: 'An item and a listing price are needed.' });
        const house = t.sell_house || 'neutral';
        const held = db.prepare("SELECT id, item_id FROM trades WHERE status = 'holding' AND item = ?").all(t.item);
        if (held[0]) typedVendor(b.listHolding, held[0].item_id, t.item);
        const hours = t.hours ?? 24;
        const up = db.prepare(`UPDATE trades SET status = 'listed', closed = NULL, seen_scan = NULL, listed_at = ${Date.now()}, sell_house = ?, list_price = ?, hours = ?, deposit = COALESCE(?, deposit) WHERE id = ?`);
        for (const r of held) up.run(house, t.list_price, hours, t.deposit ?? await depositFor(r.item_id, house, hours, t.item), r.id);
      }
      if (b.listIds) { // put exactly these pieces up: held ones, and failed auctions that are still mine
        const t = cleanTrade(b.listIds, true), house = t.sell_house || 'neutral', hours = t.hours ?? 24;
        if (!t.list_price || !Array.isArray(b.listIds.ids)) return send(res, 400, { error: 'A listing price is needed.' });
        for (const id of b.listIds.ids.slice(0, 500)) {
          let o = Number.isInteger(id) && db.prepare("SELECT * FROM trades WHERE id = ? AND (status = 'holding' OR (status IN ('expired', 'cancelled') AND relisted IS NOT 1 AND relisted IS NOT 2))").get(id);
          if (!o) continue;
          if (o.status !== 'holding') { // the failed auction stays in the log, a fresh row goes up
            const n = db.prepare("INSERT INTO trades(created, item_id, item, qty, buy_house, buy_price, sell_house, status, note, hours) VALUES(?,?,?,?,?,?,?,'holding','',?)").run(Date.now(), o.item_id, o.item, o.qty, o.buy_house, o.buy_price, house, hours);
            db.prepare('UPDATE trades SET relisted = 1 WHERE id = ?').run(o.id);
            o = { ...o, id: Number(n.lastInsertRowid) };
          }
          db.prepare("UPDATE trades SET status = 'listed', closed = NULL, seen_scan = NULL, listed_at = ?, sell_house = ?, list_price = ?, hours = ?, deposit = COALESCE(?, deposit) WHERE id = ?")
            .run(Date.now(), house, t.list_price, hours, t.deposit ?? await depositFor(o.item_id, house, hours, o.item), o.id);
        }
      }
      if (Number.isInteger(b.relist)) { // a failed auction goes back up: a fresh held row for the item, and the failed row stops counting as stock
        const o = db.prepare("SELECT * FROM trades WHERE id = ? AND status IN ('expired', 'cancelled')").get(b.relist);
        if (o && !o.relisted) {
          db.prepare('INSERT INTO trades(created, item_id, item, qty, buy_house, buy_price, sell_house, list_price, deposit, status, note, hours) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
            .run(Date.now(), o.item_id, o.item, o.qty, o.buy_house, o.buy_price, o.sell_house, null, null, 'holding', '', o.hours);
          db.prepare('UPDATE trades SET relisted = 1 WHERE id = ?').run(o.id);
        }
      }
      if (Array.isArray(b.markIds) && ['sold', 'expired', 'cancelled'].includes(b.status)) { // mark exactly these live rows
        const up = db.prepare("UPDATE trades SET status = ?, closed = ? WHERE id = ? AND status = 'listed'");
        for (const id of b.markIds.slice(0, 500)) if (Number.isInteger(id)) up.run(b.status, Date.now(), id);
      }
      if (b.bulk) { // mark the oldest N live auctions of one item (at one price, if given) as sold or failed in one go
        const t = cleanTrade(b.bulk, true), n = Math.max(1, Math.min(500, Math.round(+b.bulk.count) || 0));
        if (!t.item || !['sold', 'expired', 'cancelled'].includes(t.status)) return send(res, 400, { error: 'An item and an outcome are needed.' });
        const live = db.prepare(`SELECT id FROM trades WHERE status = 'listed' AND ${NOT_OWN} AND item = ? ${t.list_price != null ? 'AND list_price = ?' : ''} ORDER BY created, id LIMIT ?`)
          .all(...[t.item, ...(t.list_price != null ? [t.list_price] : []), n]);
        const up = db.prepare('UPDATE trades SET status = ?, closed = ? WHERE id = ?');
        for (const r of live) up.run(t.status, Date.now(), r.id);
      }
      if (b.vendorSale) { try { vendorSale(b.vendorSale); } catch (e) { return send(res, 400, { error: e.message }); } }
      if (Array.isArray(b.undoVendorSale)) undoVendorSale(b.undoVendorSale);
      if (b.keep) keepItem(b.keep);
      if (Array.isArray(b.own)) markOwn(b.own, true);
      if (Array.isArray(b.disown)) markOwn(b.disown, false);
      if (b.adoptOwn) { try { adoptOwn(b.adoptOwn); } catch (e) { return send(res, 400, { error: e.message }); } }
      if (b.own || b.disown || b.adoptOwn) settleGold();
      for (const id of Array.isArray(b.unkeep) ? b.unkeep.slice(0, 10000) : [b.unkeep]) if (Number.isInteger(id)) unkeepItem(id);
      if (Number.isInteger(b.delete)) db.prepare('DELETE FROM trades WHERE id = ?').run(b.delete);
      tradesRev++;
      watchListed().catch((e) => console.error(`[watch] ${e.message}`)); // in the background, the answer does not wait for prices
      return send(res, 200, await listTrades());
    }
    if (u.pathname === '/api/recipes') return send(res, 200, await recipeList());
    if (u.pathname === '/api/craftprices') {
      const ids = [...new Set((q.get('ids') || '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 250);
      return send(res, 200, await craftPrices(ids));
    }
    if (u.pathname === '/api/crafts') {
      const prof = q.get('profession') || 'tailoring';
      if (!/^[a-z-]+$/.test(prof)) return send(res, 400, { error: 'bad profession' });
      return send(res, 200, await crafts(prof));
    }
    if (u.pathname === '/api/flow') { // sales seen on the sell house in the last 3 days, per item: a day, and the average price they went for
      const st = bzStats((await homeHk(cfg.sell)).hk, 72), out = {};
      if (st.hours >= 1) for (const [id, f] of st.byId) if (f.sold) out[id] = { soldDay: f.sold / (st.hours / 24), avgSold: Math.round(f.value / f.sold) };
      return send(res, 200, out);
    }
    if (u.pathname === '/api/busy') {
      const s = await setInfo(cfg.home.region, cfg.home.set), out = {};
      for (const f of [cfg.sell, cfg.buy]) out[f] = { ...history.busy(s.houses[f]), prices: history.weekdays(s.houses[f]) };
      return send(res, 200, out);
    }
    if (u.pathname === '/api/hours') { const id = +q.get('id'); return send(res, 200, id ? await hoursOne(id) : await hoursAll()); }
    if (u.pathname === '/api/book') {
      const id = +q.get('id');
      const out = { name: await itemName(id), cut: cfg.cuts[cfg.sell] ?? 0.05, houses: [] };
      for (const f of [cfg.buy, cfg.sell]) out.houses.push({ faction: f, ...bzDepth((await homeHk(f)).hk, id) });
      return send(res, 200, out);
    }
    if (u.pathname === '/api/quality') { // 0 poor, 1 common, 2 uncommon, 3 rare, 4 epic, 5 legendary, for the colour of item names; Blizzard's item data wins over the price list
      const Q = ['poor', 'common', 'uncommon', 'rare', 'epic', 'legendary'], by = new Map();
      for (const f of new Set([cfg.buy, cfg.sell])) { const h = await houseItems(cfg.home.region, cfg.home.set, f).catch(() => null); for (const i of h?.items.values() || []) if (i.q >= 0 && i.q <= 5) by.set(i.id, i.q); }
      for (const t of ['item_facts', 'item_info']) { try { for (const r of db.prepare(`SELECT id, quality FROM ${t}`).all()) { const q = Q.indexOf(String(r.quality || '').toLowerCase()); if (q >= 0) by.set(r.id, q); } } catch { /* this table is made on first use */ } }
      const out = {}; for (const [id, q] of by) (out[q] ||= []).push(id);
      return send(res, 200, out);
    }
    if (u.pathname === '/api/categories') { // the game's own class and type of every item, for the category filter: { 'Armor>Leather': [ids] }
      const by = new Map(), out = {};
      for (const t of ['item_info', 'item_facts']) { try { for (const r of db.prepare(`SELECT id, cls, sub FROM ${t} WHERE cls <> ''`).all()) by.set(r.id, r.sub && r.sub !== r.cls ? r.cls + '>' + r.sub : r.cls); } catch { /* this table is made on first use */ } }
      for (const [id, k] of by) (out[k] ||= []).push(id);
      // items not described yet are asked from Blizzard in the background, once each
      const ids = [...new Set([...cfg.watch.map((w) => w.id), ...db.prepare('SELECT DISTINCT item_id id FROM trades WHERE item_id IS NOT NULL').all().map((r) => r.id), ...db.prepare('SELECT id FROM items').all().map((r) => r.id)])];
      if (bz) similar.describe(ids);
      return send(res, 200, { cats: out, left: bz ? ids.filter((id) => !by.has(id)).length : 0 });
    }
    if (u.pathname === '/api/search') {
      const term = (q.get('q') || '').trim().slice(0, 60);
      if (term.length < 2) return send(res, 200, { items: [] });
      const j = await cached(`search:${term.toLowerCase()}`, 10 * 60e3, () => api(`/search?q=${encodeURIComponent(term)}&limit=12`));
      return send(res, 200, { items: (j.items || []).map((i) => ({ id: i.id, name: i.name, q: i.q ?? i.quality })) });
    }
    if (u.pathname === '/api/watch/history') return send(res, 200, await watchHistory(+q.get('id'), q.get('region'), q.get('set')));
    if (u.pathname === '/api/bookhistory') return send(res, 200, await bookHistory(+q.get('id')));
    if (u.pathname === '/api/reset') {
      const house = FACTIONS.includes(q.get('house')) ? q.get('house') : cfg.sell;
      return send(res, 200, await resetScan(house, Math.max(1, +q.get('budget') || 500000), Math.max(0, +q.get('minProfit') || 0), +q.get('id') || 0));
    }
    if (u.pathname === '/api/timing') {
      const sell = [cfg.buy, cfg.sell].includes(q.get('sell')) ? q.get('sell') : cfg.sell, timing = timingOf(sell);
      if ((q.get('refresh') || timingStale(sell)) && timing.status !== 'running') computeTiming(sell);
      return send(res, 200, { status: timing.status, progress: timing.progress, error: timing.error, stale: timingStale(sell), data: timing.data });
    }
    if (u.pathname === '/api/whereto') { // one item on both houses of this profile, to choose where to sell it
      const name = q.get('name') || '', id = +q.get('id') || db.prepare('SELECT id FROM items WHERE name = ? COLLATE NOCASE').get(name)?.id || null, out = [];
      for (const f of [cfg.buy, cfg.sell].sort((a, b) => (a === 'neutral') - (b === 'neutral'))) { const i = id && (await nowItems(cfg.home.region, cfg.home.set, f)).items.get(id); out.push({ house: f, low: i?.minp ?? null, listed: i?.qty ?? 0, spd: i?.spd ?? null, cut: cfg.cuts[f] ?? 0.05 }); }
      return send(res, 200, { id, houses: out });
    }
    if (u.pathname === '/api/deals') {
      const sell = q.get('sell') || 'best';
      if (sell !== 'best' && sell !== cfg.buy && sell !== cfg.sell) return send(res, 400, { error: 'bad house' });
      return send(res, 200, await deals(sell, Math.max(0, +q.get('minNet') || 0), Math.max(0, +q.get('minSpd') || 0)));
    }
    if (u.pathname === '/api/lows') { // items at their lowest price in ?days= days on one house
      const house = q.get('house') || cfg.buy;
      if (house !== cfg.buy && house !== cfg.sell) return send(res, 400, { error: 'bad house' });
      return send(res, 200, await lows(house, Math.max(1, Math.min(90, Math.round(+q.get('days')) || 7))));
    }
    if (u.pathname === '/api/similar') return send(res, 200, req.method === 'POST' ? similar.answer(await readBody(req)) : await similar.list()); // more like your picks: similar.js
    if (u.pathname === '/api/scan') {
      const buy = q.get('buy') || cfg.buy, sell = q.get('sell') || cfg.sell;
      if (!FACTIONS.includes(buy) || !FACTIONS.includes(sell) || buy === sell) return send(res, 400, { error: 'bad factions' });
      return send(res, 200, await scan({
        region: q.get('region') || cfg.home.region, set: q.get('set') || cfg.home.set, buy, sell,
        days: Math.max(3, Math.min(90, +q.get('days') || 14)), minMargin: (+q.get('minMargin') || 15) / 100,
      }));
    }
    if (u.pathname === '/api/config' && req.method === 'POST') {
      const b = await readBody(req);
      if (b.home && cfg.regions.includes(b.home.region) && /^[A-E]$/.test(b.home.set)) cfg.home = { region: b.home.region, set: b.home.set };
      if (FACTIONS.includes(b.buy) && FACTIONS.includes(b.sell) && b.buy !== b.sell) { cfg.buy = b.buy; cfg.sell = b.sell; }
      if (b.itemLimit === null) delete cfg.itemLimit; else if (Number.isInteger(b.itemLimit) && b.itemLimit > 0) cfg.itemLimit = b.itemLimit; // most gold to have in one item, in copper
      if (b.cuts) for (const f of FACTIONS) { const v = +b.cuts[f]; if (v >= 0 && v < 1) cfg.cuts[f] = v; }
      if (b.addWatch && Number.isInteger(b.addWatch.id)) { // newest pick goes to the top
        const name = (await itemName(b.addWatch.id, b.addWatch.name)).slice(0, 80), isNew = !cfg.watch.some((w) => w.id === b.addWatch.id);
        cfg.unwatched = (cfg.unwatched || []).filter((id) => id !== b.addWatch.id);
        cfg.watch = [{ id: b.addWatch.id, name }, ...cfg.watch.filter((w) => w.id !== b.addWatch.id)];
        saveCfg();
        if (isNew) await pollWatch().catch(() => {});
      }
      if (b.skill && /^[a-z-]+$/.test(b.skill.profession) && b.skill.level >= 1 && b.skill.level <= 450) {
        cfg.skill = { ...(cfg.skill || {}), [b.skill.profession]: Math.round(b.skill.level) };
      }
      if (Number.isInteger(b.toggleFav)) {
        const favs = cfg.favorites || [];
        cfg.favorites = favs.includes(b.toggleFav) ? favs.filter((x) => x !== b.toggleFav) : [...favs, b.toggleFav];
      }
      if (b.setTags && typeof b.setTags === 'object') { // group per watched item: { id: tag }, null takes it off
        const tags = { ...(cfg.tags || {}) };
        for (const [id, t] of Object.entries(b.setTags)) { if (!/^\d{1,9}$/.test(id)) continue; if (TAGS.includes(t)) tags[id] = t; else delete tags[id]; }
        cfg.tags = tags;
      }
      if (Number.isInteger(b.removeWatch)) {
        if (cfg.tags) delete cfg.tags[b.removeWatch];
        cfg.watch = cfg.watch.filter((w) => w.id !== b.removeWatch);
        cfg.unwatched = [...new Set([...(cfg.unwatched || []), b.removeWatch])]; // watchListed forgets it once it is not on auction
      }
      if (Array.isArray(b.orderWatch) && b.orderWatch.every(Number.isInteger)) { // drag-to-rearrange: ids not named keep their place at the end
        const pos = (w) => { const i = b.orderWatch.indexOf(w.id); return i < 0 ? Infinity : i; };
        cfg.watch = cfg.watch.map((w, i) => [w, i]).sort((x, y) => (pos(x[0]) - pos(y[0])) || (x[1] - y[1])).map((x) => x[0]);
      }
      saveCfg();
      return send(res, 200, { ok: true });
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    console.error(e.message);
    send(res, 502, { error: e.message });
  }
}).listen(PORT, HOST, () => {
  console.log(process.env.AUCTIONEER_HOME ? 'ready' : `WoWF Auctioneer: http://localhost:${PORT}  (checks every ${cfg.pollMinutes} min)`);
  if (HOST !== '127.0.0.1') console.log(`Also answering other devices (host ${HOST}). The page has no login.`);
  if (process.argv.includes('--no-poll')) return; // test copy: serve pages only, leave collecting to the main one
  const fill = () => fillVendorPrices().catch((e) => console.error(`[vendor] ${e.message}`)).then(() => logBooksNow()).catch((e) => console.error(`[book log] ${e.message}`));
  setTimeout(() => pollWatch().catch((e) => console.error(e.message)).then(fill).then(refreshTimings).then(fillHoursAll), +process.env.AUCTIONEER_DELAY || 0);
  setInterval(() => refreshTimings().then(fillHoursAll), 3600e3);
  setTimeout(backupNow, 60e3); setInterval(backupNow, 3600e3);
  setInterval(() => pollWatch().catch((e) => console.error(e.message)).then(fill), cfg.pollMinutes * 60e3);
  // Every 2 minutes ask Blizzard whether a newer scan exists (a tiny "not modified" answer when it does not)
  // and collect at once when it does, instead of waiting for the next 15-minute check.
  setInterval(async () => {
    try {
      if (await bzChanged(cfg.sell) || await bzChanged(cfg.buy)) { console.log('[blizzard] new scan published, collecting now'); await pollWatch(); }
      else if (polledStamp && await scanStamp() !== polledStamp) { console.log('[prices] new scan published, collecting now'); await pollWatch(); }
    } catch (e) { console.error(`[blizzard] scan check: ${e.message}`); }
  }, 2 * 60e3);
});

// ---------- Tailscale ----------
// With "tailscale": true in config.json the page also answers on this machine's Tailscale address (100.64.0.0/10),
// so the user's other tailnet devices can open it. Never bound to the LAN or the internet. The page has no login:
// anyone on the tailnet can read it and edit the trade log. Blizzard credentials are never sent out by any route.
const tsServers = new Map();
function bindTailscale() {
  if (!cfg.tailscale || process.env.AUCTIONEER_HOME) return; // gateway.js does it for all profiles
  const addrs = Object.values(os.networkInterfaces()).flat().filter((a) => {
    if (!a || a.family !== 'IPv4' || a.internal) return false;
    const [x, y] = a.address.split('.').map(Number);
    return x === 100 && y >= 64 && y <= 127;
  }).map((a) => a.address);
  for (const [addr, s] of tsServers) if (!addrs.includes(addr)) { s.close(); tsServers.delete(addr); } // Tailscale went down or changed address
  for (const addr of addrs) {
    if (tsServers.has(addr)) continue;
    const s = http.createServer((req, res) => server.emit('request', req, res));
    s.on('error', (e) => { tsServers.delete(addr); console.error(`[tailscale] cannot listen on ${addr}:${PORT}: ${e.message}`); });
    s.listen(PORT, addr, () => console.log(`[tailscale] also reachable at http://${addr}:${PORT}`));
    tsServers.set(addr, s);
  }
}
bindTailscale();
setInterval(bindTailscale, 60e3);
