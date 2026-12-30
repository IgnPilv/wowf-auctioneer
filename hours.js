// Best hours to buy and sell, worked out for every item on its own from hourly lowest prices.
// A best hour always exists in random data too, so each one is tested against chance: every day is turned by a random number of
// hours, which keeps the shape of the days and removes any fixed hour, and the best three hours of that are compared with the real
// ones (chance: how often random days did as well). Over a thousand items some still look good by luck: see confirm(). "held" of "of" and "edge" say how the hours picked from the other days did on a
// day left out.
const H = 3600, info = new Map(); // unix hour -> { day, hod } in this computer's time zone
const hourInfo = (h) => { let x = info.get(h); if (!x) { const d = new Date(h * H * 1000); x = { day: Math.floor((d.getTime() - d.getTimezoneOffset() * 60e3) / 86400e3), hod: d.getHours() }; info.set(h, x); } return x; };
const mid = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), i = s.length >> 1; return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2; };
const mean = (a) => { let n = 0, s = 0; for (const v of a) if (v != null) { n++; s += v; } return n ? s / n : null; };

// The best three hours in a row of all days together. sum, cnt: per hour of the day. 23 to 02 is a window like any other.
function best3(sum, cnt) {
  let from = -1, top = -Infinity;
  for (let h = 0; h < 24; h++) {
    const a = h, b = (h + 1) % 24, c = (h + 2) % 24, n = cnt[a] + cnt[b] + cnt[c];
    if (!cnt[a] || !cnt[b] || !cnt[c]) continue;
    const v = (sum[a] + sum[b] + sum[c]) / n;
    if (v > top) { top = v; from = h; }
  }
  return { from, top };
}
// rows: one array of 24 per day, sign already turned so that higher is better. Stops early when it is clearly chance.
function chance(rows, tries = 1999) {
  let seed = 12345; // always the same turns, so the answer only changes with the prices
  const rnd = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) % 24; };
  const at = (turn) => { const s = new Float64Array(24), c = new Int32Array(24); for (const d of rows) { const k = turn ? rnd() : 0; for (let h = 0; h < 24; h++) { const v = d[(h + k) % 24]; if (v != null) { s[h] += v; c[h]++; } } } return best3(s, c).top; };
  const real = at(false);
  let hit = 0, i = 0;
  while (i < tries) { i++; if (at(true) >= real) hit++; if (hit >= 15 && hit / i > 0.15) break; }
  return (hit + 1) / (i + 1);
}

// pts: Map(unix hour -> lowest price). hi: true for the selling house (dear is good), false for the buying one.
// lvl: 0 tested, -1 too few days yet; confirm() raises it to 1 or 2. now: the price now against the middle of its
// last 24 hours, null when nothing was listed in the newest hours or the price is no usual one.
function hourPattern(pts, hi, latest) {
  const hs = [...pts.keys()].sort((a, b) => a - b);
  if (hs.length < 24) return null;
  const v = hs.map((h) => pts.get(h)), days = new Map();
  let a = 0, b = 0;
  for (let i = 0; i < hs.length; i++) { // against the middle price of the 12 hours before and after, so a rising or falling price does not count as a pattern
    while (hs[a] < hs[i] - 12) a++;
    while (b < hs.length && hs[b] <= hs[i] + 12) b++;
    if (b - a < 8 || hs[i] - hs[0] < 6 || hs.at(-1) - hs[i] < 6) continue; // at either end only one side is known
    const r = Math.min(2, Math.max(0.5, v[i] / mid(v.slice(a, b)))), x = hourInfo(hs[i]);
    let d = days.get(x.day); if (!d) days.set(x.day, d = new Array(24).fill(null));
    d[x.hod] = r;
  }
  const last = hs.at(-1), near = hs.map((h, i) => (h > last - 24 ? v[i] : null)).filter((x) => x != null), day = near.length >= 6 ? mid(near) : null;
  let now = day && (latest == null || last >= latest - 3) ? v.at(-1) / day - 1 : null;
  if (now != null && (now > 2 || now < -0.75)) now = null; // one odd listing, no price to compare with
  const used = [...days.entries()].filter(([, d]) => d.filter((x) => x != null).length >= 16).sort((x, y) => x[0] - y[0]); // half a day cannot say which half was better
  if (!used.length) return { from: null, days: 0, held: 0, of: 0, edge: null, lvl: -1, now };
  const sign = hi ? 1 : -1, rows = used.map(([, d]) => { const m = mean(d); return d.map((x) => (x == null ? null : (x / m - 1) * sign)); });
  const sum = new Array(24).fill(0), cnt = new Array(24).fill(0);
  for (const d of rows) d.forEach((x, h) => { if (x != null) { sum[h] += x; cnt[h]++; } });
  const best = best3(sum, cnt), gains = [];
  if (rows.length > 1) used.forEach(([no], i) => {
    const d = rows[i], b = best3(sum.map((x, h) => x - (d[h] ?? 0)), cnt.map((x, h) => x - (d[h] == null ? 0 : 1)));
    if (b.from < 0) return;
    const next = used[i + 1]?.[0] === no + 1 ? rows[i + 1] : null; // a window over midnight ends on the next day
    const w = [0, 1, 2].map((k) => (b.from + k < 24 ? d[b.from + k] : next?.[b.from + k - 24])).filter((x) => x != null);
    if (w.length >= 2) gains.push(mean(w));
  });
  const hod = sum.map((s, h) => (cnt[h] ? s / cnt[h] * sign : null));
  return { from: best.from < 0 ? null : best.from, typ: best.from < 0 ? null : best.top * sign, days: rows.length, held: gains.filter((x) => x > 0).length, of: gains.length, edge: mid(gains),
    lvl: rows.length < 4 || best.from < 0 ? -1 : 0, p: rows.length < 4 || best.from < 0 ? null : chance(rows), now, hod };
}
// Which of many tested items are more than chance (Benjamini-Hochberg). lvl 2: about one in ten of them is luck; lvl 1: one in four.
// Only what also pays at least 1% on the days left out counts. Returns the two limits for p.
function confirm(list) {
  const s = list.filter((x) => x?.p != null).sort((a, b) => a.p - b.p), limit = [0, 0];
  s.forEach((x, i) => { for (const [k, q] of [[0, 0.1], [1, 0.25]]) if (x.p <= q * (i + 1) / s.length) limit[k] = x.p; });
  for (const x of s) x.lvl = grade(x, limit);
  return limit;
}
const grade = (x, limit) => (x.p == null || !(x.edge >= 0.01) ? 0 : x.p <= limit[0] ? 2 : x.p <= limit[1] ? 1 : 0);
module.exports = { hourPattern, confirm, grade };
