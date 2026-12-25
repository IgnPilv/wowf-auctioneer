'use strict';
// The work list for the addon: what the desk page calls signals (Collect, Reprice, List, Buy, Stop), with everything
// needed to act on one in game: which house to buy on and up to what price, where to list and at what price.
// The rules are the ones of the desk page (desk.html: build, sig, buyable). Change them there and here together.
// Nothing here acts in the game. The list is only shown by the addon, and reaches it only if something outside this
// project carries it there (see README, "Work list in game").

const ORDER = { Collect: 0, Reprice: 1, List: 2, Buy: 3, Stop: 4 };
const units = (a) => a.reduce((n, t) => n + (t.qty || 1), 0);

// S: /api/state, T: /api/trades, F: /api/flow of one profile. Returns the rows of that profile.
function rows(S, T, F) {
  const c = S.cfg, m = new Map(), now = Date.now(), flow = new Map(Object.entries(F || {}).map(([k, v]) => [+k, v]));
  const cut = (h) => T.cuts?.[h] ?? 0.05, ends = (t) => (t.listed_at || t.created) + (t.hours || 24) * 36e5;
  const at = (id, n) => m.get(id) || m.set(id, { id, n, live: [], over: [], bag: [], sold: 0, fail: 0, paid: null, h: null, s: null, spd: null, hours: null }).get(id);
  for (const w of S.watch || []) {
    const r = (w.rows || []).find((r) => r.region === c.home.region && r.set === c.home.set) || {}, x = at(w.id, w.name);
    x.h = r.buy?.minp ?? null; x.s = r.sell?.minp ?? null; x.spd = r.tsm?.sold_per_day ?? null; x.tag = c.tags?.[w.id] || '';
  }
  for (const t of T.trades || []) {
    if (!t.item_id) continue;
    const x = at(t.item_id, t.item), k = t.qty || 1, f = t.status === 'expired' || t.status === 'cancelled';
    if (t.buy_price != null) x.paid = t.buy_price;
    if (t.hours) x.hours = t.hours; // the length this item was last listed for
    if (t.status === 'sold') x.sold += k;
    else if (t.pending) continue;
    else {
      if (f) x.fail += k;
      if (t.status === 'listed') {
        (ends(t) < now ? x.over : x.live).push(t);
        if (t.sell_house === c.sell && x.s == null) x.s = t.sellLow;
        if (t.backHouse === c.buy && x.h == null) x.h = t.backPrice;
      } else if (t.status === 'holding' || (f && !t.relisted)) x.bag.push(t);
    }
  }
  const out = [], tied = new Map();
  for (const t of T.trades || []) if (t.item_id && t.status !== 'sold' && t.status !== 'kept' && !t.pending && !t.relisted) tied.set(t.item_id, (tied.get(t.item_id) || 0) + (t.buy_price || 0) * (t.qty || 1));
  for (const x of m.values()) {
    x.test = T.tests?.[x.id];
    x.h ??= T.houseNow?.[c.buy]?.[x.id] ?? null; x.s ??= T.houseNow?.[c.sell]?.[x.id] ?? null;
    const r = signal(x, c, cut, flow.get(x.id));
    if (r) out.push({ id: x.id, name: x.n, hours: x.hours, ...r });
  }
  out.sort((a, b) => ORDER[a.action] - ORDER[b.action] || (b.test || 0) - (a.test || 0) || (b.value || 0) - (a.value || 0));
  const list = afford(out, T.purse, tied);
  return Object.assign(list.slice(0, 200), { left: out.length - list.length }); // left: buys there is no gold for
}

// Buys are cut to the gold there is and to the limit per item. Tests you approved come first, then the biggest profit.
// Prices move between the list and the game, so gold is set aside for the "up to" price, at most 15% and 5 silver over the lowest.
function afford(out, purse, tied) {
  if (purse?.free == null) return out; // no gold entered or read yet: nothing to divide
  let left = Math.max(0, purse.free);
  return out.filter((r) => {
    if (r.action !== 'Buy') return true;
    const room = Math.min(left, purse.limit == null ? Infinity : purse.limit - (tied.get(r.id) || 0)), each = Math.max(0, r.value / r.qty);
    r.qty = Math.min(r.qty, Math.floor(room / r.buyNow));
    if (!(r.qty >= 1)) return false;
    r.buyMax = Math.min(r.buyMax, Math.max(r.buyNow, Math.floor(r.buyNow * 1.15) + 500), Math.floor(room / r.qty));
    r.value = each * r.qty;
    left -= r.buyMax * r.qty;
    return true;
  });
}

function signal(x, c, cut, F) {
  const nl = units(x.live), nb = units(x.bag), no = units(x.over), win = x.sold + x.fail ? x.sold / (x.sold + x.fail) : null;
  const mine = x.live.length ? Math.min(...x.live.map((t) => t.list_price)) : null, L = x.live.filter((t) => t.list_price === mine), t = L[0];
  const hs = t ? t.sell_house : c.sell, low = t ? t.sellLow ?? x.s : x.s, net = (p) => p * (1 - cut(hs));
  const flip = x.h != null && x.s != null ? x.s * (1 - cut(c.sell)) - x.h : null;
  if (no && !nl) return { action: 'Collect', qty: no, sellHouse: x.over[0].sell_house || c.sell, value: x.over.reduce((a, t) => a + (t.list_price || 0) * (t.qty || 1), 0), note: `${no} auction${no > 1 ? 's' : ''} ran out. Collect the mail.` };
  if (nl) {
    const under = low != null && low < mine, p = low - 1, gain = L.reduce((a, t) => a + (net(p) - (t.buy_price || 0)) * (t.qty || 1), 0), dep = L.reduce((a, t) => a + (t.deposit || 0), 0);
    if (!x.sold && x.fail >= 20) return { action: 'Stop', qty: nl, sellHouse: hs, yours: mine, value: x.live.reduce((a, t) => a + (t.buy_price || 0) * (t.qty || 1), 0), note: `None sold in ${x.fail} tries. Sell what is left and buy no more.` };
    if (under && gain > 0 && dep <= gain / 3) return { action: 'Reprice', qty: units(L), sellHouse: hs, yours: mine, lowest: low, sellAt: p, each: Math.round(gain / units(L)), cost: dep, value: gain - dep, note: 'Undercut. Cancel and list again just under the lowest.' };
    return null; // hold: nothing to do
  }
  if (nb) {
    const floor = (x.bag[0].buy_price || 0) / (1 - cut(c.sell)), stop = !x.sold && x.fail >= 20, tgt = x.s != null && x.s - 1 > floor ? x.s - 1 : null;
    const each = x.s != null ? Math.round(x.s * (1 - cut(c.sell)) - (x.bag[0].buy_price || 0)) : null;
    if (stop) return { action: 'Stop', qty: nb, sellHouse: c.sell, sellAt: tgt, value: 0, note: `In your bags. None sold in ${x.fail} tries, so buy no more.` };
    if (tgt) return { action: 'List', qty: nb, sellHouse: c.sell, sellAt: tgt, lowest: x.s, each, value: Math.max(0, each || 0) * nb, note: 'In your bags. List just under the lowest.' };
    return null; // the market is below the floor: wait
  }
  if (!(flip > 0) || x.tag === 'stop' || (x.fail >= 20 && win < 0.05) || !(x.sold > 0 || (x.spd || 0) >= 1 || x.test)) return null;
  if (!F || !(F.soldDay >= 0.3) || !F.avgSold) return null; // hardly any sales seen on the sell house
  const k = 1 - cut(c.sell), p = Math.min(x.s, F.avgSold), edge = p * k - x.h, buyMax = p * k / 1.15;
  if (edge <= 0 || buyMax < x.h) return null; // too thin
  if (x.sold && x.paid && x.h > x.paid * 1.5) return null; // the price jumped since the last buy
  if (x.test && !x.test.left) return null;
  const qty = x.test ? x.test.left : Math.min(5, Math.max(1, Math.ceil(F.soldDay * 0.3)));
  return { action: 'Buy', qty, buyHouse: c.buy, buyNow: x.h, buyMax: Math.floor(buyMax), sellHouse: c.sell, sellAt: Math.round(p), each: Math.round(edge), value: edge * qty, ...(x.test ? { test: 1 } : {}), note: `${x.test ? 'Test buy. ' : ''}Sells about ${F.soldDay.toFixed(1)} a day on ${c.sell}.` };
}

// One list per profile. get(id, path) answers a profile's own API; profiles: { id: { name } }; chars: { character: profile id }.
async function make(ids, profiles, chars, get) {
  const lists = [];
  for (const id of ids) {
    try {
      const [S, T, F] = await Promise.all([get(id, '/api/state'), get(id, '/api/trades'), get(id, '/api/flow')]);
      if (!S?.cfg || !T?.trades) continue;
      const pricesAt = {}; for (const a of S.ages || []) pricesAt[a.faction] = Math.max(a.prices || 0, a.liveAt || 0) || null;
      lists.push({ profile: profiles[id].name, id, buy: S.cfg.buy, sell: S.cfg.sell, chars: Object.keys(chars).filter((c) => chars[c] === id), pricesAt, ...((r) => ({ rows: r, left: r.left }))(rows(S, T, F)) });
    } catch { /* a profile that is still starting has no list yet */ }
  }
  return { v: 1, made: Math.floor(Date.now() / 1000), lists };
}

// The same list as a Lua file for the addon (WoWFItemChecker/Inbox.lua). Only numbers, plain strings and tables.
function lua(list) {
  const str = (s) => '"' + String(s).replace(/[\u0000-\u001f]/g, ' ').replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
  const val = (v) => v == null ? 'nil' : typeof v === 'number' ? (Number.isFinite(v) ? String(Math.round(v)) : 'nil') : Array.isArray(v) ? '{ ' + v.map(val).join(', ') + ' }'
    : typeof v === 'object' ? '{ ' + Object.entries(v).filter(([, x]) => x != null).map(([k, x]) => `[${str(k)}] = ${val(x)}`).join(', ') + ' }' : str(v);
  const L = (l) => `  { profile = ${str(l.profile)}, buy = ${str(l.buy)}, sell = ${str(l.sell)}, chars = ${val(l.chars)}, pricesAt = ${val(l.pricesAt)}, rows = {\n`
    + l.rows.map((r) => '    ' + val({ ...r, value: undefined, test: undefined })).join(',\n') + (l.rows.length ? '\n' : '') + '  } }';
  return '-- The work list from the WoWF Auctioneer page. This file is replaced from outside the game; do not edit it.\n'
    + `WoWFItemCheckerInbox = { v = ${list.v}, made = ${list.made}, lists = {\n${list.lists.map(L).join(',\n')}\n} }\n`;
}

// The same list as one line of text, to paste into the addon by hand (Copy work list on the page):
// WFW1;<made>;L~<profile>~<buy house>~<sell house>~<characters>~<house=time of its prices,...>;<row>;...;END<count>
// row: <action>~<id>~<number>~<buy house>~<lowest there>~<buy up to>~<sell house>~<yours>~<lowest>~<list at>~<profit each>~<cost>~<hours>~<name>~<note>
function text(list) {
  const c = (s) => String(s ?? '').replace(/[;~|,\r\n]/g, ' '), n = (v) => v == null || !Number.isFinite(+v) ? '' : String(Math.round(v)), out = [];
  for (const l of list.lists) {
    out.push(['L', c(l.profile), c(l.buy), c(l.sell), l.chars.map(c).join(','), Object.entries(l.pricesAt).filter(([, t]) => t).map(([h, t]) => `${c(h)}=${n(t)}`).join(',')].join('~'));
    for (const r of l.rows) out.push([c(r.action), n(r.id), n(r.qty), c(r.buyHouse), n(r.buyNow), n(r.buyMax), c(r.sellHouse), n(r.yours), n(r.lowest), n(r.sellAt), n(r.each), n(r.cost), n(r.hours), String(r.name ?? '').replace(/[;~|\r\n]/g, ' '), String(r.note ?? '').replace(/[;~|\r\n]/g, ' ')].join('~'));
  }
  return `WFW1;${list.made};${out.join(';')};END${out.length}`;
}

module.exports = { rows, make, lua, text };
