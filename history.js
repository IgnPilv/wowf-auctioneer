'use strict';
// What is kept for good, and the automatic backup.
// The hourly prices and sales are dropped after 45 days (KEEP_DAYS), and the price service forgets days after 90. Before that
// happens each full day is summed up here, small enough to keep for years. Days are UTC days (unix time / 86400); turn them into
// local time only when drawing. house = Blizzard's house number.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { DatabaseSync } = require('node:sqlite');

const SUMS = ['price_day', 'flow_day', 'market_scan', 'auction_end', 'service_day', 'demand_day', 'day_done'];
// Not in the backup: big, and either fetched again by itself or only good for the last weeks.
const SKIP = new Set([...SUMS, 'scans', 'prices', 'bz_live', 'bz_scans', 'bz_flow', 'book_log', 'book_marks', 'hist_fill', 'watch_log', 'ah_imports', 'live_prices']);
const soon = () => new Promise((ok) => setImmediate(ok));
const today = () => Math.floor(Date.now() / 86400e3);

module.exports = ({ db, home, files }) => {
  db.exec(`CREATE TABLE IF NOT EXISTS price_day(house INTEGER, day INTEGER, item_id INTEGER, lo INTEGER, p25 INTEGER, med INTEGER, p75 INTEGER, hi INTEGER, close INTEGER, qty INTEGER, scans INTEGER, PRIMARY KEY(house, day, item_id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS flow_day(house INTEGER, day INTEGER, item_id INTEGER, sold INTEGER, value INTEGER, cancelled INTEGER, expired INTEGER, added INTEGER, PRIMARY KEY(house, day, item_id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS market_scan(house INTEGER, scan INTEGER, gap INTEGER, auctions INTEGER, sold INTEGER, value INTEGER, items INTEGER, cancelled INTEGER, expired INTEGER, added INTEGER, rule INTEGER, PRIMARY KEY(house, scan)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS auction_end(house INTEGER, day INTEGER, item_id INTEGER, age INTEGER, how TEXT, n INTEGER, qty INTEGER, PRIMARY KEY(house, day, item_id, age, how)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS service_day(house INTEGER, day INTEGER, item_id INTEGER, minp INTEGER, mkt INTEGER, med INTEGER, qty INTEGER, PRIMARY KEY(house, day, item_id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS demand_day(day INTEGER, item_id INTEGER, sold_per_day REAL, avg_sale INTEGER, PRIMARY KEY(day, item_id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS day_done(kind TEXT, house INTEGER, day INTEGER, PRIMARY KEY(kind, house, day)) WITHOUT ROWID;`);
  const isDone = db.prepare('SELECT 1 FROM day_done WHERE kind = ? AND house = ? AND day = ?'), mark = db.prepare('INSERT OR REPLACE INTO day_done VALUES(?,?,?)');
  const whole = (fn) => { db.exec('BEGIN'); try { fn(); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; } };

  // Prices of one finished day from this app's own hourly scans. at: q = 0..1 of the day's hourly lowest prices.
  async function priceDay(house, day, scans) {
    const get = db.prepare('SELECT item_id id, minp p, qty q FROM prices WHERE scan_id = ? AND minp > 0'), m = new Map();
    for (const s of scans) {
      for (const r of get.all(s.id)) { const x = m.get(r.id) || m.set(r.id, { p: [], q: 0 }).get(r.id); x.p.push(r.p); x.q = r.q; }
      await soon(); // other requests get their turn
    }
    const put = db.prepare('INSERT OR REPLACE INTO price_day VALUES(?,?,?,?,?,?,?,?,?,?,?)'), at = (a, k) => a[Math.min(a.length - 1, Math.round((a.length - 1) * k))];
    whole(() => {
      for (const [id, x] of m) { const close = x.p.at(-1), a = x.p.sort((c, d) => c - d); put.run(house, day, id, a[0], at(a, 0.25), at(a, 0.5), at(a, 0.75), a.at(-1), close, x.q, a.length); }
      mark.run('price', house, day);
    });
  }
  // list: [{ house, hk, region, realm, faction, history: () => daily history of the price service, items: () => its newest scan }]
  async function sumUp(list) {
    const now = today();
    for (const h of list) {
      const by = new Map();
      for (const s of db.prepare('SELECT id, scanned FROM scans WHERE region = ? AND realm = ? AND faction = ? AND scanned < ? ORDER BY scanned').all(h.region, h.realm, h.faction, now * 86400)) {
        const d = Math.floor(s.scanned / 86400); (by.get(d) || by.set(d, []).get(d)).push(s);
      }
      for (const [d, scans] of by) if (!isDone.get('price', h.house, d)) await priceDay(h.house, d, scans);
      for (const { d } of db.prepare('SELECT DISTINCT scan / 86400 d FROM bz_scans WHERE hk = ? AND scan < ?').all(h.hk, now * 86400)) {
        if (isDone.get('flow', h.house, d)) continue;
        whole(() => {
          db.prepare(`INSERT OR REPLACE INTO flow_day SELECT ?, ?, item_id, SUM(sold), SUM(sold_value), SUM(cancelled), SUM(expired), SUM(added)
            FROM bz_flow WHERE hk = ? AND scan >= ? AND scan < ? GROUP BY item_id`).run(h.house, d, h.hk, d * 86400, (d + 1) * 86400);
          mark.run('flow', h.house, d);
        });
        await soon();
      }
      // the whole house, one line per scan: how much gold was spent when
      const last = db.prepare('SELECT MAX(scan) m FROM market_scan WHERE house = ?').get(h.house).m || 0;
      const sum = db.prepare(`INSERT OR IGNORE INTO market_scan SELECT ?, ?, ?, ?, COALESCE(SUM(sold), 0), COALESCE(SUM(sold_value), 0), COALESCE(SUM(sold > 0), 0), COALESCE(SUM(cancelled), 0), COALESCE(SUM(expired), 0), COALESCE(SUM(added), 0), ?
        FROM bz_flow WHERE hk = ? AND scan = ?`);
      for (const s of db.prepare('SELECT scan, gap, auctions, rule FROM bz_scans WHERE hk = ? AND scan > ? AND classified = 1 ORDER BY scan').all(h.hk, last)) { sum.run(h.house, s.scan, s.gap, s.auctions, s.rule ?? 1, h.hk, s.scan); await soon(); }
      if (!isDone.get('service', h.house, now - 1)) await serviceDays(h, now).catch((e) => console.error(`[history] ${h.faction}: ${e.message}`));
    }
    if (list.length && !isDone.get('demand', 0, now)) { // sales a day in the whole region, by the price service: not to be had later
      const H = await list[0].items().catch(() => null), put = db.prepare('INSERT OR REPLACE INTO demand_day VALUES(?,?,?,?)');
      if (H) whole(() => { for (const x of H.items.values()) if (x.spd > 0) put.run(now, x.id, x.spd, x.avgSale ?? null); mark.run('demand', 0, now); });
    }
  }
  async function serviceDays(h, now) {
    const j = await h.history(), ix = Object.fromEntries(j.fields.map((n, i) => [n, i])), days = j.days.map((t) => Math.floor(t / 86400));
    const todo = days.map((d, i) => [d, i]).filter(([d]) => d < now && !isDone.get('service', h.house, d));
    const put = db.prepare('INSERT OR REPLACE INTO service_day VALUES(?,?,?,?,?,?,?)'), items = Object.entries(j.items);
    for (const [d, i] of todo) {
      whole(() => {
        for (const [id, x] of items) { const v = x[i]; if (v) put.run(h.house, d, +id, v[ix.minp] ?? null, v[ix.mkt] ?? null, v[ix.med] ?? null, v[ix.qty] ?? null); }
        mark.run('service', h.house, d);
      });
      await soon();
    }
    if (todo.length) console.log(`[history] ${h.faction}: ${todo.length} day${todo.length > 1 ? 's' : ''} of the price service kept`);
  }
  // Every auction that left the book: how long it had been up, and how it ended. ends: [{ item, first, how, qty }]
  function keepEnds(house, scan, ends) {
    const put = db.prepare('INSERT INTO auction_end VALUES(?,?,?,?,?,1,?) ON CONFLICT DO UPDATE SET n = n + 1, qty = qty + excluded.qty');
    for (const e of ends) put.run(house, Math.floor(scan / 86400), e.item, Math.max(0, Math.round((scan - e.first) / 3600)), e.how, e.qty);
  }

  // ---- when the market is busy ----
  // Gold spent an hour against the usual hour (1 = usual), for each weekday and hour of this computer's time zone. n: on how many days
  // that hour was seen. Measured against scans of the same rule, since the newer rule sees more sales (server.js, bz_scans).
  function busy(house) {
    const at = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => [])), hour = Array.from({ length: 24 }, () => []), days = new Set();
    const all = db.prepare('SELECT scan, gap, value, rule FROM market_scan WHERE house = ? AND gap BETWEEN 1800 AND 5400 ORDER BY scan').all(house), usual = {};
    for (const k of new Set(all.map((r) => r.rule))) { const a = all.filter((r) => r.rule === k); usual[k] = a.length < 24 ? 0 : a.reduce((s, r) => s + r.value * 3600 / r.gap, 0) / a.length; }
    for (const r of all) {
      if (!usual[r.rule]) continue; // under a day of it: no usual hour yet
      const d = new Date((r.scan - r.gap / 2) * 1000), v = r.value * 3600 / r.gap / usual[r.rule];
      at[d.getDay()][d.getHours()].push(v); hour[d.getHours()].push(v); days.add(d.toDateString());
    }
    const mid = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), i = s.length >> 1; return +(s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2).toFixed(2); }; // the middle, so one very dear sale does not make an hour
    return { days: days.size, hours: hour.map(mid), week: at.map((w) => w.map((a) => ({ v: mid(a), n: a.length }))) };
  }
  // The price level of the whole house by weekday: each item's daily price against the middle of its 7 days around, then the middle item.
  let week = new Map();
  function weekdays(house) {
    const key = db.prepare('SELECT MAX(day) m, COUNT(DISTINCT day) n FROM day_done WHERE kind = \'service\' AND house = ?').get(house), was = week.get(house);
    if (was && was.key === `${key.m}:${key.n}`) return was.out;
    const rows = db.prepare('SELECT item_id id, day, mkt FROM service_day WHERE house = ? AND qty >= 5 AND mkt > 0 ORDER BY item_id, day').all(house);
    const by = new Map(), mid = (a) => { const s = a.sort((x, y) => x - y), i = s.length >> 1; return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2; };
    for (let i = 3; i < rows.length - 3; i++) {
      const a = rows[i - 3], b = rows[i + 3], r = rows[i];
      if (a.id !== r.id || b.id !== r.id || b.day - a.day !== 6) continue;
      const v = r.mkt / mid([rows[i - 3].mkt, rows[i - 2].mkt, rows[i - 1].mkt, r.mkt, rows[i + 1].mkt, rows[i + 2].mkt, rows[i + 3].mkt]);
      (by.get(r.day) || by.set(r.day, []).get(r.day)).push(v);
    }
    const wd = Array.from({ length: 7 }, () => []);
    for (const [day, a] of by) if (a.length >= 200) wd[new Date(day * 86400e3).getUTCDay()].push(a.reduce((x, y) => x + Math.min(2, Math.max(0.5, y)), 0) / a.length);
    const all = wd.flat(), base = all.length ? mid([...all]) : 1, out = wd.map((a) => ({ n: a.length, v: a.length ? mid([...a]) / base - 1 : null, up: a.filter((x) => x > base).length }));
    week.set(house, { key: `${key.m}:${key.n}`, out });
    return out;
  }

  // ---- backup ----
  // The trade log, the addon's log, gold, vendor prices, tests and settings go into one small packed file: after every change,
  // at most once an hour. The last 48 are kept, and one of each day for 60 days. The Blizzard sign-in is left out.
  const DIR = path.join(home, 'backups');
  function backup() {
    fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
    const name = new Date().toISOString().slice(0, 16).replace(':', ''), tmp = path.join(DIR, 'making.db'), out = path.join(DIR, name + '.db.gz');
    for (const x of ['', '-journal', '-wal', '-shm']) fs.rmSync(tmp + x, { force: true });
    const tables = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().filter((t) => !SKIP.has(t.name));
    const b = new DatabaseSync(tmp);
    b.exec('PRAGMA journal_mode=OFF; CREATE TABLE backup_files(name TEXT PRIMARY KEY, body TEXT)');
    for (const t of tables) b.exec(t.sql);
    for (const f of files) if (fs.existsSync(f)) b.prepare('INSERT INTO backup_files VALUES(?,?)').run(path.basename(f), fs.readFileSync(f, 'utf8'));
    b.close();
    db.prepare('ATTACH ? AS bak').run(tmp);
    try { whole(() => { for (const t of tables) db.exec(`INSERT INTO bak."${t.name}" SELECT * FROM main."${t.name}"`); }); } finally { db.exec('DETACH bak'); }
    return new Promise((ok, no) => fs.readFile(tmp, (e, raw) => (e ? no(e) : zlib.gzip(raw, (e2, gz) => {
      if (e2) return no(e2);
      fs.writeFileSync(out + '.new', gz, { mode: 0o600 }); fs.renameSync(out + '.new', out); fs.rmSync(tmp, { force: true });
      tidy(); ok({ file: out, bytes: gz.length, tables: tables.length });
    }))));
  }
  function tidy() {
    const all = fs.readdirSync(DIR).filter((f) => /^\d{4}-\d\d-\d\dT\d{4}\.db\.gz$/.test(f)).sort().reverse(), daily = new Set(), old = new Date(Date.now() - 60 * 86400e3).toISOString().slice(0, 10);
    all.forEach((f, i) => { const d = f.slice(0, 10), first = !daily.has(d); daily.add(d); if (i >= 48 && (!first || d < old)) fs.rmSync(path.join(DIR, f)); });
  }
  let made = null, busyNow = false;
  async function backupIfChanged(key) {
    if (key === made || busyNow) return;
    busyNow = true;
    try { const r = await backup(); made = key; console.log(`[backup] ${path.basename(r.file)}: ${r.tables} tables, ${(r.bytes / 1e6).toFixed(1)} MB`); } finally { busyNow = false; }
  }
  return { sumUp, keepEnds, busy, weekdays, backup, backupIfChanged };
};

// Putting a backup back:  node history.js restore <backup.db.gz> <prices.db>   Stop the app first. Tables that are in the backup are
// replaced, everything else stays. Settings are written next to the database's folder as <name>.from-backup, for you to look at.
if (require.main === module) {
  const [, , cmd, from, to] = process.argv;
  if (cmd !== 'restore' || !from || !to) { console.log('node history.js restore <backup.db.gz> <prices.db>   (stop the app first)'); process.exit(1); }
  const tmp = to + '.restoring', q = (s) => `"${s}"`;
  fs.writeFileSync(tmp, zlib.gunzipSync(fs.readFileSync(from)), { mode: 0o600 });
  const d = new DatabaseSync(to);
  d.prepare('ATTACH ? AS bak').run(tmp);
  const list = d.prepare("SELECT name, sql FROM bak.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().filter((t) => t.name !== 'backup_files');
  d.exec('BEGIN');
  for (const t of list) {
    if (!d.prepare("SELECT 1 FROM main.sqlite_master WHERE type = 'table' AND name = ?").get(t.name)) d.exec(t.sql);
    const cols = d.prepare(`SELECT name FROM pragma_table_info(?, 'bak')`).all(t.name).map((c) => q(c.name)).join(', ');
    d.exec(`DELETE FROM main.${q(t.name)}; INSERT INTO main.${q(t.name)}(${cols}) SELECT ${cols} FROM bak.${q(t.name)}`);
    console.log(`${t.name}: ${d.prepare(`SELECT COUNT(*) c FROM main.${q(t.name)}`).get().c} rows`);
  }
  d.exec('COMMIT');
  for (const f of d.prepare('SELECT name, body FROM bak.backup_files').all()) fs.writeFileSync(path.join(path.dirname(path.dirname(path.resolve(to))), f.name + '.from-backup'), f.body, { mode: 0o600 });
  d.exec('DETACH bak'); d.close(); fs.rmSync(tmp, { force: true });
}
