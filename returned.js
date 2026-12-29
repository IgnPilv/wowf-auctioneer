// Pieces that came back unseen. When goods are cancelled and listed again quickly, the addon's log can miss or misname a
// cancel. The old auction then stays "listed" for ever, and the same pieces, listed again, have no buy price. Both sides are
// matched here after every import: the old auction is closed and its buy price goes to the piece that was listed again.
'use strict';
module.exports = (db, set, now = Date.now()) => {
  const up = new Set(db.prepare('SELECT items FROM ah_up').all().flatMap((u) => JSON.parse(u.items).map((i) => i[3])).filter(Boolean));
  const paid = new Set(db.prepare('SELECT auction FROM ah_pending').all().map((r) => r.auction)); // sold, perhaps with the mail still to come
  const ends = (r) => (r.listed_at || r.created) + (r.hours || 24) * 3600e3;
  const out = [];
  for (const { id } of db.prepare("SELECT DISTINCT item_id id FROM trades WHERE buy_price IS NULL AND own IS NULL AND COALESCE(relisted, 0) = 0 AND item_id IS NOT NULL AND auction_id IS NOT NULL AND status IN ('listed', 'sold', 'expired', 'cancelled')").all()) {
    const rows = db.prepare("SELECT * FROM trades WHERE item_id = ? AND own IS NULL AND COALESCE(qty, 1) = 1 AND COALESCE(relisted, 0) = 0 AND auction_id IS NOT NULL AND status IN ('listed', 'sold', 'expired', 'cancelled') ORDER BY COALESCE(listed_at, created), id").all(id);
    const sold = new Map(); // pieces of an auction the game showed as sold: as many of its rows may still wait for their mail
    for (const p of db.prepare('SELECT auction, qty FROM ah_pending WHERE item_id = ?').all(id)) sold.set(p.auction, (sold.get(p.auction) || 0) + p.qty);
    for (const r of db.prepare("SELECT auction_id a, COUNT(*) n FROM trades WHERE item_id = ? AND status = 'sold' AND auction_id IS NOT NULL GROUP BY 1").all(id)) if (sold.has(r.a)) sold.set(r.a, sold.get(r.a) - r.n);
    const gone = rows.filter((r) => {
      if (r.status !== 'listed' || up.has(r.auction_id) || ends(r) > now) return false;
      if ((sold.get(r.auction_id) || 0) > 0) { sold.set(r.auction_id, sold.get(r.auction_id) - 1); return false; }
      return true;
    });
    const left = new Set(gone), bare = rows.filter((r) => r.buy_price == null && !left.has(r));
    let n = 0;
    const close = (r, t) => { set(r, { status: 'cancelled', relisted: 1, closed: Math.min(ends(r), Math.max(t, r.listed_at || r.created)) }); left.delete(r); n++; };
    for (const b of bare) { // the oldest auction that was up before this piece was listed again
      const from = gone.find((r) => left.has(r) && r.buy_price != null && (r.listed_at || r.created) < (b.listed_at || b.created));
      if (!from) continue;
      set(b, { buy_price: from.buy_price, buy_house: from.buy_house, note: b.note === 'buy price unknown' ? '' : b.note });
      close(from, b.listed_at || b.created);
    }
    // what never had a buy price is such a piece itself, listed once more since
    if (n) for (const r of gone) if (left.has(r) && r.buy_price == null) close(r, ends(r));
    if (!n) continue;
    const whole = !left.size && !db.prepare("SELECT 1 FROM trades WHERE item_id = ? AND own IS NULL AND buy_price IS NULL AND COALESCE(relisted, 0) = 0 AND status <> 'ignored' LIMIT 1").get(id);
    out.push({ item_id: id, item: rows[0].item, closed: n, whole });
  }
  return out;
};
