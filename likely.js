// What of your own auctions has most likely sold, worked out from Blizzard's hourly scans alone.
// The scans carry auction numbers, and the addon's log knows the numbers of your auctions. An auction only gets smaller, or
// leaves before its time is up, when it is bought or cancelled. Checked against finished auctions
// that left early or were never in a scan: none came back unsold, except big stacks up for 8 hours (see 'maybe'). Nothing here changes the trade log: the next log settles it.
'use strict';
module.exports = (db) => {
  // one line for each auction whenever its number of pieces changed; 0 = no longer in the scan
  db.exec(`CREATE TABLE IF NOT EXISTS own_track(id INTEGER, scan INTEGER, qty INTEGER, PRIMARY KEY(id, scan)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS likely_said(at INTEGER, auction_id INTEGER, item_id INTEGER, price INTEGER, sure INTEGER, qty INTEGER, PRIMARY KEY(at, auction_id, sure)) WITHOUT ROWID`);
  const lastScan = db.prepare('SELECT MAX(scan) m FROM bz_scans WHERE hk = ?');

  // Compare your auctions with the scan now in bz_live. Called before a new scan replaces it and again after, so an auction
  // that came into the log in between is known too.
  function track(hk, house) {
    const scan = lastScan.get(hk).m;
    if (!scan) return;
    const own = db.prepare("SELECT auction_id id, MIN(COALESCE(listed_at, created)) t FROM trades WHERE status = 'listed' AND auction_id > 0 AND sell_house = ? GROUP BY auction_id").all(house);
    const now = db.prepare('SELECT qty FROM bz_live WHERE hk = ? AND id = ?'), was = db.prepare('SELECT scan, qty FROM own_track WHERE id = ? ORDER BY scan DESC LIMIT 1');
    const put = db.prepare('INSERT OR IGNORE INTO own_track VALUES(?,?,?)');
    for (const a of own) {
      if (a.t > (scan - 300) * 1000) continue; // listed after this scan, or too shortly before it
      const q = now.get(hk, a.id)?.qty || 0, w = was.get(a.id);
      if (w ? w.scan < scan && w.qty !== q : true) put.run(a.id, scan, q); // not in its very first scan either: it was gone within the hour
    }
    db.prepare('DELETE FROM own_track WHERE scan < ?').run(scan - 45 * 86400);
  }

  // Marks listed rows with t.likely: 'sure' or 'maybe', and t.likelyAt: the scan that showed it.
  // byUnit = items sold by the unit, not as single pieces like gear.
  function mark(rows, byUnit) {
    const groups = new Map();
    for (const r of rows) if (r.status === 'listed' && !r.pending && r.auction_id && r.list_price) (groups.get(r.auction_id) || groups.set(r.auction_id, []).get(r.auction_id)).push(r);
    if (!groups.size) return;
    const steps = new Map(), inGame = new Map();
    for (const s of db.prepare('SELECT * FROM own_track ORDER BY id, scan').all()) if (groups.has(s.id)) (steps.get(s.id) || steps.set(s.id, []).get(s.id)).push(s);
    for (const u of db.prepare('SELECT t, items FROM ah_up').all()) for (const i of JSON.parse(u.items)) if (i[3]) inGame.set(i[3], { t: u.t, n: i[1] });
    // once the character emptied the mailbox after the scan, the log knows better: sold ones are in it, the rest came back
    const mail = new Map(db.prepare("SELECT who, MAX(t) t FROM ah_events WHERE kind IN ('S', 'E', 'X') GROUP BY who").all().map((e) => [e.who, e.t])), any = Math.max(0, ...mail.values());
    for (const [id, g] of groups) {
      const all = steps.get(id);
      if (!all) continue;
      const total = g.reduce((a, r) => a + (r.qty || 1), 0), end = ((g[0].listed_at || g[0].created) / 1000) + (g[0].hours || 24) * 3600;
      // still up in the game's own list with n pieces: an older scan that showed fewer was wrong
      const up = inGame.get(id), S = up ? all.map((s) => (s.scan <= up.t && s.qty < up.n ? { ...s, qty: up.n } : s)) : all;
      const units = []; // one entry for each piece that left: the scan and how certain
      let level = total;
      for (const s of S) {
        const q = Math.min(s.qty, total);
        if (q > level) units.length -= Math.min(units.length, q - level); // the scan had left it out, and it is back
        for (let n = level - q; n > 0; n--) {
          // Gone altogether: after its time was up it may just have run out. A big stack of goods up for 8 or 24 hours that had
          // sold in part is sometimes missing from the scans while it is still up, so that is only a maybe.
          const kind = s.qty > 0 ? 'sure' : end <= s.scan + 60 ? null : byUnit.has(g[0].item_id) && (g[0].hours || 24) > 2 && level < Math.max(total, ...all.map((x) => x.qty)) ? 'maybe' : 'sure';
          units.push({ at: s.scan, kind });
        }
        level = q;
      }
      let i = 0;
      for (const r of g) {
        const n = r.qty || 1, u = units.slice(i, i + n);
        if (u.length < n) break;
        i += n;
        if (u.some((x) => !x.kind)) continue;
        if ((r.who ? mail.get(r.who) || 0 : any) > Math.max(...u.map((x) => x.at))) continue;
        r.likely = u.every((x) => x.kind === 'sure') ? 'sure' : 'maybe';
        r.likelyAt = Math.max(...u.map((x) => x.at));
      }
    }
  }

  // Written down just before a log is added, so the estimate can be compared with what the log then says.
  function remember(rows) {
    const at = Math.floor(Date.now() / 1000), m = new Map();
    for (const r of rows) if (r.likely) { const k = r.auction_id + r.likely, e = m.get(k) || m.set(k, { r, n: 0 }).get(k); e.n += r.qty || 1; }
    const put = db.prepare('INSERT OR IGNORE INTO likely_said VALUES(?,?,?,?,?,?)');
    for (const { r, n } of m.values()) put.run(at, r.auction_id, r.item_id, r.list_price, r.likely === 'sure' ? 1 : 0, n);
  }
  return { track, mark, remember };
};
