'use strict';
// "More like your picks": you pick, this looks for more of the same, and small test buys decide.
// Nothing is watched, tagged or bought by itself: an item is only tested after you press Test.
//
// 1. Every item you traded is a pick, weighted by the real profit it made (after the cut and lost deposits). Items that
//    lost, or failed again and again without a sale, count against.
// 2. Each item is described by what Blizzard's own item data says (kind, needed for one class, begins a quest, you can
//    carry only one, vendor price, ...) and by how much it is wanted on the buying house. What counts is what sets your
//    good picks apart from the market as a whole: a trait many of them share and few other items have weighs a lot.
// 3. That is combined with the real profit a day: the lower of today's lowest price and what it really sold for, after
//    the cut and the deposits lost before one sells. Items that cost next to nothing to list again come first.
// 4. A test buys 1 or 2. Two profitable sales make it a winner; 36 hours on sale without one, or a loss, drops it.
//
// It finds more of what you already do well, not new kinds of trade.
const DAY = 86400e3;
const TEST = { sales: 2, hours: 36, wait: 7 }; // sales that settle a test, hours on sale without one, days to wait for a buy
const SMALL = 1; // vendor price in copper up to which listing again is practically free
const LOW = 30; // buyers on the neutral house are rarely below this level: per sale on Horde, gear for levels 1 to 29 sells there about a third as often as gear from 30 up
const WORTH = 2500; // least profit for one, in copper, that makes a test worth the trouble
const WEIGHTS = { family: 1.5, kind: 1.5, one: 1, who: 1, quest: 1, free: 1, want: 1, worth: 1, price: 1, quality: 0.5, level: 0.5, wear: 0.5 };
const SAY = {
  family: (v) => `name starts with "${v}"`, kind: (v) => v.split(' › ')[1] === v.split(' › ')[0] ? `${v.split(' › ')[0].toLowerCase()} item` : v.replace(' › ', ', ').toLowerCase(),
  one: (v) => v === 'yes' && 'you can carry only one', who: (v) => v === 'class' && 'needed by one class', quest: (v) => v === 'yes' && 'begins a quest',
  free: (v) => v === 'yes' && 'next to free to list again', want: (v) => ({ 2: 'bought steadily', 3: 'bought often', 4: 'bought all the time' })[v],
};
const band = (v, steps) => { if (v == null) return ''; let i = 0; while (i < steps.length && v >= steps[i]) i++; return String(i); };
// "Formula: Enchant Boots - Speed" is formula, "Scroll of Agility" is scroll, "Large Blue Sack" is large blue.
const family = (name) => {
  const n = String(name || '').replace(/^(the|a|an)\s+/i, '').toLowerCase();
  if (n.includes(':')) return n.split(':')[0].trim();
  const w = n.split(/\s+/);
  return w.length < 2 ? '' : w[1] === 'of' ? w[0] : w.length >= 3 ? w[0] + ' ' + w[1] : '';
};
// Items that belong together for "Not for me": two of one group turned down hide the rest of it.
const group = (name, fact) => (fact?.deck ? 'Darkmoon cards' : family(name));
function features(name, x, f, vendor) {
  const yn = (v) => (v == null ? '' : v ? 'yes' : 'no'), d = x?.wantDay, v = f?.vendor ?? vendor;
  return {
    family: family(name), kind: f?.cls ? `${f.cls} › ${f.sub}` : '', quality: f?.quality || '', level: f?.cls ? band(f.req ?? 0, [1, 20, 40, 55]) : '',
    one: yn(f?.one), who: f?.who == null ? '' : f.who ? 'class' : 'any', quest: yn(f?.quest), wear: yn(f?.wear), free: v == null ? '' : v <= SMALL ? 'yes' : 'no',
    price: band(x?.h, [100, 1000, 1e4, 1e5, 1e6]), want: x ? band(d, [1, 5, 20, 100]) : '', worth: x && x.h ? band(d * x.h, [1e4, 1e5, 5e5, 2e6]) : '',
  };
}
// market: [{ id, name, h, s, avg, sold, days, wantDay, wanted, lost }], prices in copper. picks: { good, bad } with a weight w.
// Returns every item that would make a profit, best match first.
function rank(market, picks, { fact, cut, skip = () => false }) {
  const both = market.filter((x) => x.h && x.s && x.name), by = new Map(market.map((x) => [x.id, x]));
  const F = (id, name, x) => features(name, x, fact(id), x?.vendor);
  for (const x of both) x.f = F(x.id, x.name, x);
  const set = (l) => l.map((p) => ({ ...p, f: F(p.id, p.name, by.get(p.id)) })), good = set(picks.good), bad = set(picks.bad);
  const share = (l) => {
    const m = {}, all = l.reduce((a, p) => a + (p.w ?? 1), 0) || 1;
    for (const k in WEIGHTS) { m[k] = new Map(); for (const p of l) if (p.f[k]) m[k].set(p.f[k], (m[k].get(p.f[k]) || 0) + (p.w ?? 1) / all); }
    return m;
  };
  const G = share(good), B = share(bad), U = share(both.map((x) => ({ f: x.f })));
  // how much more common a trait is among these picks than on the market; the 0.03 keeps one single pick from deciding
  const lift = (m, k, v) => Math.log2(((m[k].get(v) || 0) + 0.03) / ((U[k].get(v) || 0) + 0.03));
  // Few sales are seen on the selling house, so an item's own count is mixed with what its sales on the buying house suggest.
  const ratio = both.reduce((a, x) => a + x.sold, 0) / Math.max(1, both.reduce((a, x) => a + x.wanted, 0));
  const out = [];
  for (const x of both) {
    if (skip(x)) continue;
    const real = x.avg ? Math.min(x.s, x.avg) : x.s, gross = real * (1 - cut) - x.h, each = gross - (x.lost || 0);
    if (gross <= 0 || each <= 0) continue;
    let like = 0;
    const why = [];
    for (const k in WEIGHTS) {
      const v = x.f[k];
      if (!v) continue;
      const d = WEIGHTS[k] * (lift(G, k, v) - Math.max(0, lift(B, k, v)) / 2);
      like += d;
      const say = d > 0.5 && SAY[k]?.(v);
      if (say) why.push([d, say]);
    }
    const perDay = Math.min(3, (x.sold + 2 * ratio * x.wantDay) / (x.days + 2));
    const near = good.map((p) => { let n = 0; for (const k in WEIGHTS) if (p.f[k] && p.f[k] === x.f[k]) n += WEIGHTS[k] * Math.max(0, lift(G, k, p.f[k])); return [n, p]; }).sort((a, b) => b[0] - a[0] || b[1].w - a[1].w);
    out.push({ x, real, each: Math.round(each), like, score: like + 1.5 * Math.log2(Math.max(1, each * perDay / 100)), why: why.sort((a, b) => b[0] - a[0]).slice(0, 4).map((w) => w[1]), near: near.slice(0, 2).map((n) => n[1].name) });
  }
  return out.sort((a, b) => b.score - a.score);
}

module.exports = ({ db, getCfg, saveCfg, bzToken, market, vendorMap, itemLimit }) => {
  db.exec('CREATE TABLE IF NOT EXISTS item_facts(id INTEGER PRIMARY KEY, cls TEXT, sub TEXT, quality TEXT, req INTEGER, one INTEGER, who TEXT, quest INTEGER, wear INTEGER, vendor INTEGER, deck INTEGER, fetched INTEGER)');
  db.exec('CREATE TABLE IF NOT EXISTS similar_no(id INTEGER PRIMARY KEY, t INTEGER)');
  // state: testing, winner, small (sells, but for little), dropped, unbought, stopped (ended by hand)
  db.exec('CREATE TABLE IF NOT EXISTS item_tests(id INTEGER PRIMARY KEY, name TEXT, started INTEGER, state TEXT, ended INTEGER, note TEXT, added INTEGER)');
  const factGet = db.prepare('SELECT * FROM item_facts WHERE id = ?'), factPut = db.prepare('INSERT OR REPLACE INTO item_facts VALUES(?,?,?,?,?,?,?,?,?,?,?,?)');

  // Blizzard's description of one item. Forever's own data first, then Classic Era's.
  async function fetchFact(id) {
    const t = await bzToken(), region = getCfg().home.region;
    for (const ns of [`static-forever-${region}`, `static-classic1x-${region}`]) {
      for (let attempt = 0; ; attempt++) {
        const r = await fetch(`https://${region}.api.blizzard.com/data/wow/item/${id}?namespace=${ns}&locale=en_US`, { headers: { Authorization: 'Bearer ' + t }, signal: AbortSignal.timeout(15e3) });
        if (r.status === 429 && attempt < 3) { await new Promise((ok) => setTimeout(ok, 2000)); continue; }
        if (r.status === 404) break;
        if (!r.ok) throw new Error(`Blizzard answered ${r.status} for item ${id}`);
        const j = await r.json(), p = j.preview_item || {}, text = (p.spells || []).map((s) => s.description || '').join(' ');
        return [j.item_class?.name || '', j.item_subclass?.name || '', (j.quality?.type || '').toLowerCase(), j.required_level ?? 0, j.max_count === 1 ? 1 : 0,
          String(p.requirements?.playable_classes?.display_string || '').replace(/^Classes:\s*/, ''), p.item_starts_quest ? 1 : 0, j.is_equippable ? 1 : 0, j.sell_price ?? null, /Ace through Eight/i.test(text) ? 1 : 0];
      }
    }
    return ['', '', '', null, null, null, null, null, null, null]; // Blizzard does not know it: do not ask again
  }
  const fill = { running: false, done: 0, total: 0 };
  function fillFacts(ids) {
    if (fill.running) return;
    const todo = ids.filter((id) => !factGet.get(id));
    if (!todo.length) return;
    Object.assign(fill, { running: true, done: 0, total: todo.length });
    let next = 0, failed = 0;
    const worker = async () => {
      while (next < todo.length && failed < 50) { // no credentials, or Blizzard is down: try again the next time
        const id = todo[next++];
        try { factPut.run(id, ...await fetchFact(id), Math.floor(Date.now() / 1000)); } catch { failed++; }
        fill.done++;
      }
    };
    Promise.all(Array.from({ length: 6 }, worker)).finally(() => { fill.running = false; });
  }

  const net = (t) => ((t.list_price || 0) * (1 - (getCfg().cuts[t.sell_house] ?? 0.05)) - (t.buy_price || 0)) * (t.qty || 1);
  const failedOne = (t) => t.status === 'expired' || t.status === 'cancelled';
  // your picks and how each went
  function yours() {
    const cfg = getCfg(), m = new Map(), at = (id, name) => m.get(id) || m.set(id, { id, name, sold: 0, fail: 0, profit: 0, fa: new Set() }).get(id);
    for (const w of cfg.watch) at(w.id, w.name);
    for (const t of db.prepare('SELECT item_id, item, qty, status, list_price, buy_price, sell_house, deposit, auction_id, closed FROM trades WHERE item_id IS NOT NULL AND own IS NOT 1').all()) {
      const p = at(t.item_id, t.item), k = t.qty || 1;
      if (t.status === 'sold') { if (t.sell_house !== 'vendor') p.sold += k; if (t.buy_price != null) p.profit += net(t); } else if (failedOne(t)) { p.fail += k; p.profit -= t.deposit || 0; p.fa.add(t.auction_id || 'h' + t.closed); }
    }
    for (const p of m.values()) { p.tries = p.fa.size; delete p.fa; }
    const good = [], bad = [];
    for (const p of m.values()) {
      const tag = cfg.tags?.[p.id];
      if (tag === 'stop' || (!p.sold && p.tries >= 10) || (p.profit < 0 && p.sold + p.fail >= 10)) bad.push({ ...p, w: 1 });
      else if (p.sold && p.profit > 0) good.push({ ...p, w: Math.max(tag === 'winner' ? 2 : 0, Math.min(3, 2 * Math.log10(1 + p.profit / 1e4))) });
      else if (tag === 'winner') good.push({ ...p, w: 1 });
    }
    return { all: m, good, bad };
  }

  // ---- tests ----
  // What came of a test so far, from the trade log alone.
  function progress(test) {
    const rows = db.prepare('SELECT * FROM trades WHERE item_id = ? AND created >= ? AND own IS NOT 1 ORDER BY created').all(test.id, test.started), now = Date.now();
    const r = { sold: 0, open: 0, profit: 0, hours: 0 }, up = [];
    let lastSale = 0;
    for (const t of rows) {
      const k = t.qty || 1;
      if (t.status === 'sold' && t.sell_house === 'vendor') r.profit += net(t);
      else if (t.status === 'sold') { r.sold += k; r.profit += net(t); lastSale = Math.max(lastSale, t.closed || 0); }
      else if (failedOne(t)) { r.profit -= t.deposit || 0; if (!t.relisted) r.open += k; }
      else if (t.status !== 'kept') r.open += k;
      if (t.status !== 'holding' && t.status !== 'kept' && t.sell_house !== 'vendor' && t.list_price) up.push([t.listed_at || t.created, Math.min(t.closed || now, (t.listed_at || t.created) + (t.hours || 24) * 36e5)]);
    }
    let end = lastSale; // hours with at least one of them on sale since the last sale, overlaps counted once
    for (const [a, b] of up.sort((x, y) => x[0] - y[0])) { const s = Math.max(a, end); if (b > s) { r.hours += (b - s) / 36e5; end = b; } }
    return { ...r, bought: r.sold + r.open, left: Math.max(0, TEST.sales - r.sold - r.open) };
  }
  const tests = (state) => db.prepare(`SELECT * FROM item_tests ${state ? "WHERE state = 'testing'" : ''} ORDER BY started DESC`).all();
  const gold = (c) => { const a = Math.abs(Math.round(c)), G = Math.floor(a / 1e4), S = Math.floor(a / 100) % 100; return (c < 0 ? 'minus ' : '') + (G ? `${G}g ${S}s` : S ? `${S}s` : `${a}c`); };
  // Settles the tests whose result is in, and sets the item's group. Called whenever the page or the work list reads the state.
  function settle() {
    const cfg = getCfg();
    let changed = false;
    for (const t of tests(true)) {
      const p = progress(t), tag = cfg.tags?.[t.id], away = !cfg.watch.some((w) => w.id === t.id);
      let state, note, to;
      if (away || tag !== 'experimental') { state = 'stopped'; note = 'You ended the test yourself.'; }
      else if (p.sold >= TEST.sales) {
        const each = p.profit / p.sold;
        if (each <= 0) { state = 'dropped'; to = 'stop'; note = `${p.sold} sold, but at a loss of ${gold(-p.profit)}.`; }
        else if (each >= 1e4) { state = 'winner'; to = 'winner'; note = `${p.sold} sold for ${gold(p.profit)} profit.`; }
        else { state = 'small'; to = 'slow'; note = `${p.sold} sold, but for only ${gold(p.profit)} profit.`; }
      } else if (p.hours >= TEST.hours) { state = 'dropped'; to = 'stop'; note = `On sale for ${Math.round(p.hours)} hours without a${p.sold ? ' second' : ''} sale.`; }
      else if (!p.bought && Date.now() - t.started > TEST.wait * DAY) { state = 'unbought'; to = null; note = `Not bought within ${TEST.wait} days.`; }
      if (!state) continue;
      db.prepare('UPDATE item_tests SET state = ?, ended = ?, note = ? WHERE id = ?').run(state, Date.now(), note, t.id);
      if (to !== undefined) { const tags = { ...cfg.tags }; if (to) tags[t.id] = to; else delete tags[t.id]; cfg.tags = tags; changed = true; }
      if (state === 'unbought' && t.added) { cfg.watch = cfg.watch.filter((w) => w.id !== t.id); changed = true; } // it was only watched for the test
      console.log(`[test] ${t.name}: ${state}. ${note}`);
    }
    if (changed) saveCfg();
  }
  // For the signals and the work list: { id: { left, sold, open } } of the tests that run.
  function running() { settle(); return Object.fromEntries(tests(true).map((t) => { const { left, sold, open } = progress(t); return [t.id, { left, sold, open }]; })); }

  // ---- the list ----
  const noIds = () => db.prepare('SELECT id FROM similar_no').all().map((r) => r.id);
  async function list() {
    settle();
    const cfg = getCfg(), M = await market(), P = yours(), cut = cfg.cuts[cfg.sell] ?? 0.05, vp = vendorMap(), facts = new Map();
    for (const x of M) x.vendor = vp.get(x.id);
    fillFacts([...new Set([...P.all.keys(), ...M.filter((x) => x.h && x.s && x.name).map((x) => x.id)])]); // in the background
    const fact = (id) => { if (!facts.has(id)) facts.set(id, factGet.get(id)); return facts.get(id); };
    const name = new Map(M.map((x) => [x.id, x.name])), no = noIds(), turned = new Map();
    for (const id of no) { const k = group(name.get(id), fact(id)); if (k) turned.set(k, (turned.get(k) || 0) + 1); }
    const liked = new Set(P.good.map((p) => group(p.name, fact(p.id)))), hiddenGroup = (k) => turned.get(k) >= 2 && !liked.has(k), out = new Set([...no, ...(cfg.unwatched || [])]);
    const tried = new Set(tests().filter((t) => t.state !== 'unbought').map((t) => t.id));
    const lost = new Set(P.bad.map((p) => p.name)); // another item of the same name, such as the next volume of a book that did not sell
    const R = rank(M, P, { fact, cut, skip: (x) => lost.has(x.name) || P.all.has(x.id) || tried.has(x.id) || out.has(x.id) || hiddenGroup(group(x.name, fact(x.id))) });
    const low = (x) => { const f = fact(x.id); return cfg.sell === 'neutral' && f && f.req > 0 && f.req < LOW && (f.wear || f.cls === 'Quest'); };
    const limit = itemLimit();
    const items = R.filter(({ x, each, like }) => like > 0 && x.avg && x.soldDay >= 0.3 && each >= Math.max(WORTH, 0.15 * x.h) && !low(x)).map(({ x, real, each, why, near }) => {
      const maxPay = Math.floor((real * (1 - cut) - (x.lost || 0)) / 1.15);
      return { id: x.id, name: x.name, why, like: near, free: x.vendor != null && x.vendor <= SMALL, h: x.h, s: x.s, avg: x.avg, real, each, soldDay: x.soldDay, maxPay, over: limit != null && x.h > limit };
    });
    items.sort((a, b) => b.free - a.free); // stable: within each half the best match stays first
    return {
      buy: cfg.buy, sell: cfg.sell, rules: TEST, limit, picks: { good: P.good.length, bad: P.bad.length }, describing: fill.running ? { done: fill.done, total: fill.total } : null,
      items: [...items.filter((i) => i.free).slice(0, 20), ...items.filter((i) => !i.free).slice(0, 20)],
      hidden: no.map((id) => ({ id, name: name.get(id) || String(id) })), hiddenGroups: [...turned.keys()].filter(hiddenGroup),
      tests: tests().slice(0, 40).map((t) => ({ ...t, ...(t.state === 'testing' ? progress(t) : {}) })),
    };
  }

  function answer(b) {
    const cfg = getCfg();
    if (Number.isInteger(b?.no)) db.prepare('INSERT OR REPLACE INTO similar_no VALUES(?, ?)').run(b.no, Math.floor(Date.now() / 1000));
    if (Number.isInteger(b?.undo)) db.prepare('DELETE FROM similar_no WHERE id = ?').run(b.undo);
    if (b?.undoAll === true) db.prepare('DELETE FROM similar_no').run();
    if (Number.isInteger(b?.test?.id)) { // you approved it: watch it as experimental and let the work list say when to buy
      const { id } = b.test, name = String(b.test.name || id).slice(0, 80), added = !cfg.watch.some((w) => w.id === id);
      db.prepare("INSERT OR REPLACE INTO item_tests VALUES(?, ?, ?, 'testing', NULL, NULL, ?)").run(id, name, Date.now(), added ? 1 : 0);
      if (added) cfg.watch = [{ id, name }, ...cfg.watch];
      cfg.unwatched = (cfg.unwatched || []).filter((x) => x !== id);
      cfg.tags = { ...cfg.tags, [id]: 'experimental' };
      saveCfg();
      return { ok: true, added };
    }
    if (Number.isInteger(b?.stop)) { // end a test by hand; the item stays watched, without a group
      db.prepare("UPDATE item_tests SET state = 'stopped', ended = ?, note = 'You ended the test yourself.' WHERE id = ? AND state = 'testing'").run(Date.now(), b.stop);
      if (cfg.tags?.[b.stop] === 'experimental') { const tags = { ...cfg.tags }; delete tags[b.stop]; cfg.tags = tags; saveCfg(); }
    }
    return { ok: true };
  }
  return { list, answer, running, describe: fillFacts };
};
Object.assign(module.exports, { rank, features });
