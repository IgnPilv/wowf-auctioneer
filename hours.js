// Best hours to buy and sell, worked out for every item on its own from hourly lowest prices.
// A best hour always exists in random data too, so each one is tested: the hours are picked from all days but one,
// and then checked on the day left out. "held" of "days" and "edge" come from that test, not from the picked hours.
const H = 3600, info = new Map(); // unix hour -> { day, hod } in this computer's time zone
const hourInfo = (h) => { let x = info.get(h); if (!x) { const d = new Date(h * H * 1000); x = { day: d.getFullYear() * 400 + d.getMonth() * 32 + d.getDate(), hod: d.getHours() }; info.set(h, x); } return x; };
const mid = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), i = s.length >> 1; return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2; };
const mean = (a) => { let n = 0, s = 0; for (const v of a) if (v != null) { n++; s += v; } return n ? s / n : null; };

// Leave one group (a day, a week) out, pick the best slot from the others, see how that slot did in the one left out.
function tested(rows, hi) { // rows: [{ v: [value per slot], base }]
  const n = rows[0].v.length, sum = new Array(n).fill(0), cnt = new Array(n).fill(0);
  const rel = rows.map((r) => r.v.map((x) => (x == null ? null : x / r.base - 1)));
  for (const r of rel) r.forEach((x, i) => { if (x != null) { sum[i] += x; cnt[i]++; } });
  const pick = (s, c) => { let b = -1, bv = 0; for (let i = 0; i < n; i++) { if (!c[i]) continue; const x = s[i] / c[i] * (hi ? 1 : -1); if (b < 0 || x > bv) { b = i; bv = x; } } return b; };
  const best = pick(sum, cnt), gains = [];
  if (rows.length > 1) for (const r of rel) {
    const b = pick(sum.map((x, i) => x - (r[i] ?? 0)), cnt.map((x, i) => x - (r[i] == null ? 0 : 1)));
    if (b >= 0 && r[b] != null) gains.push(r[b] * (hi ? 1 : -1));
  }
  return { best, avg: sum.map((x, i) => (cnt[i] ? x / cnt[i] : null)), edge: mid(gains), held: gains.filter((x) => x > 0).length, of: gains.length };
}
const level = (t, need, clear) => { const k = t.of ? t.held / t.of : 0; return t.of < need ? -1 : t.of >= clear && t.edge >= 0.03 && k >= (clear < 6 ? 1 : 0.85) ? 2 : t.edge >= 0.015 && k >= 0.75 ? 1 : 0; }; // limits set so that prices moving at random pass as clear in about 3% of cases

// pts: Map(unix hour -> lowest price). hi: true for the selling house (dear is good), false for the buying one.
// level: 2 clear pattern, 1 hint, 0 tested and no pattern, -1 too few days yet.
function hourPattern(pts, hi) {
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
  const rows = [];
  for (const d of days.values()) {
    if (d.filter((x) => x != null).length < 16) continue; // half a day cannot say which half was better
    rows.push({ v: d.map((_, h) => { const w = [d[h], d[(h + 1) % 24], d[(h + 2) % 24]].filter((x) => x != null); return w.length >= 2 ? w.reduce((p, q) => p + q, 0) / w.length : null; }), base: mean(d), d });
  }
  const last = hs.at(-1), day = mid(hs.map((h, i) => (h > last - 24 ? v[i] : null)).filter((x) => x != null)), now = day ? v.at(-1) / day - 1 : null;
  if (!rows.length) return { from: null, days: 0, held: 0, of: 0, edge: null, lvl: -1, now };
  const t = tested(rows, hi), hod = Array.from({ length: 24 }, (_, h) => { const m = mean(rows.map((r) => (r.d[h] == null ? null : r.d[h] / r.base))); return m == null ? null : m - 1; });
  return { from: t.best, typ: t.avg[t.best], days: rows.length, held: t.held, of: t.of, edge: t.edge, lvl: level(t, 4, 6), now, hod };
}

// days: unix times, vals: market price each day. Same test, one week left out at a time.
function dayPattern(days, vals, hi) {
  const weeks = new Map();
  days.forEach((t, i) => {
    if (!(vals[i] > 0) || i < 2 || i > days.length - 3) return;
    const w = []; for (let j = Math.max(0, i - 3); j <= Math.min(days.length - 1, i + 3); j++) if (vals[j] > 0) w.push(vals[j]);
    if (w.length < 5) return;
    const k = Math.floor((t / 86400 + 3) / 7); if (!weeks.has(k)) weeks.set(k, new Array(7).fill(null));
    weeks.get(k)[new Date(t * 1000).getUTCDay()] = Math.min(2, Math.max(0.5, vals[i] / mid(w)));
  });
  const rows = [...weeks.values()].filter((w) => w.filter((x) => x != null).length >= 5).map((w) => ({ v: w, base: mean(w) }));
  if (rows.length < 2) return null;
  const t = tested(rows, hi);
  return { day: t.best, typ: t.avg[t.best], held: t.held, of: t.of, edge: t.edge, lvl: level(t, 4, 5), all: t.avg };
}
module.exports = { hourPattern, dayPattern };
