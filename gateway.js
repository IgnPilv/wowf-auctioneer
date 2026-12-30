'use strict';
// WoWF Auctioneer with profiles: one page, and a separate realm, trade log and watchlist per profile. Start this file.
// It runs one server.js per profile (answering only on this computer) and puts the profile switcher in front of them.
// Settings and data of a profile: profiles/<id>/. Which character belongs to which profile: profiles/profiles.json.
const http = require('http'), net = require('net'), os = require('os'), zlib = require('zlib'), fs = require('fs'), path = require('path');
const { spawn } = require('child_process');
const worklist = require('./worklist.js'), savedFile = require('./saved-file.js');
const DIR = path.join(__dirname, 'profiles'), FILE = path.join(DIR, 'profiles.json'), CFG = path.join(__dirname, 'config.json');
const PROFILES = {
  pve: { name: 'PvE Horde', color: '#2f6fb3' },
  ally: { name: 'PvE Alliance', color: '#6d4fc2' },
  pvp: { name: 'PvP Horde', color: '#b42318' },
  pvpa: { name: 'PvP Alliance', color: '#a83a7a' },
};
const HOMES = { pve: ['B', 'horde'], ally: ['B', 'alliance'], pvp: ['A', 'horde'], pvpa: ['A', 'alliance'] }; // realm type and own faction

// ---- settings: config.json beside this file ----
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; console.error(`${f} cannot be read (${e.message}). Fix it, then start again.`); process.exit(1); } };
let first = readJson(CFG);
if (first?.home && !fs.existsSync(DIR)) { // from the version without profiles: its settings and data become the profile they fit
  const own = [first.buy, first.sell].includes('alliance') && ![first.buy, first.sell].includes('horde') ? 'alliance' : 'horde';
  const id = Object.keys(HOMES).find((k) => HOMES[k][0] === ({ D: 'B', E: 'A' }[first.home.set] || first.home.set) && HOMES[k][1] === own) || 'pve';
  fs.mkdirSync(path.join(DIR, id), { recursive: true });
  if (fs.existsSync(path.join(__dirname, 'data'))) fs.renameSync(path.join(__dirname, 'data'), path.join(DIR, id, 'data'));
  fs.renameSync(CFG, path.join(DIR, id, 'config.json'));
  console.log(`Your settings and trades are now in the profile ${PROFILES[id].name}.`);
  const { port, host, tailscale, allowedHosts, home } = first;
  first = { port, host, tailscale, allowedHosts, region: home.region, roleplay: 'DE'.includes(home.set) };
}
first = { port: 8787, region: 'eu', roleplay: false, profiles: Object.keys(PROFILES), ...first };
fs.writeFileSync(CFG, JSON.stringify(first, null, 2));
const argPort = process.argv.indexOf('--port');
const PORT = (argPort > 0 && +process.argv[argPort + 1]) || +process.env.PORT || +first.port || 8787;
if (first.roleplay) for (const p of Object.values(PROFILES)) p.name = p.name.replace('PvE', 'Roleplay').replace('PvP', 'Roleplay PvP');
Object.keys(PROFILES).forEach((id, i) => { PROFILES[id].port = PORT + 10000 + i; });
// A profile left out of "profiles" is not started or shown, and its data stays.
const OFF = {}, on = Object.keys(PROFILES).filter((id) => first.profiles.includes(id));
if (on.length) for (const id of Object.keys(PROFILES)) if (!on.includes(id)) { OFF[id] = PROFILES[id]; delete PROFILES[id]; }
const IDS = Object.keys(PROFILES), FIRST = IDS[0];
for (const id of IDS) { // region and realm type come from config.json, everything else in a profile is changed on the page
  const f = path.join(DIR, id, 'config.json'), [set, own] = HOMES[id], c = readJson(f) || { buy: own, sell: 'neutral', keepDays: 14 };
  c.home = { region: first.region === 'us' ? 'us' : 'eu', set: first.roleplay ? { B: 'D', A: 'E' }[set] : set };
  fs.mkdirSync(path.join(DIR, id), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(c, null, 2));
}
let meta = { lastSeq: 0, chars: {} }; // chars: { character: profile }
try { meta = { ...meta, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch { /* first run */ }
const save = () => { fs.writeFileSync(FILE + '.tmp', JSON.stringify(meta, null, 2)); fs.renameSync(FILE + '.tmp', FILE); };

// ---- one server per profile ----
let stopping = false;
const kids = new Map();
fs.rmSync(path.join(DIR, '.collecting'), { force: true });
function start(id, delay = 0) {
  const k = spawn(process.execPath, [path.join(__dirname, 'server.js'), ...(process.argv.includes('--no-poll') ? ['--no-poll'] : [])], { cwd: __dirname, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PORT: String(PROFILES[id].port), AUCTIONEER_HOME: path.join(DIR, id), AUCTIONEER_DELAY: String(delay) } });
  for (const [from, to] of [[k.stdout, process.stdout], [k.stderr, process.stderr]]) { from.setEncoding('utf8'); from.on('data', (d) => to.write(d.replace(/^(?=.)/gm, id + ' '))); }
  kids.set(id, k);
  k.on('exit', (code) => { if (stopping) return; console.error(`${id} stopped (${code}), starting it again`); setTimeout(() => start(id), 5000); });
}
IDS.forEach((id, i) => start(id, i * 20e3)); // the first price checks one after the other, not all at once
process.on('exit', () => { for (const k of kids.values()) k.kill(); }); // never leave the profiles running on their own
for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => { stopping = true; for (const k of kids.values()) k.kill(); process.exit(0); });

const call = async (id, p, body) => {
  const r = await fetch(`http://127.0.0.1:${PROFILES[id].port}${p}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  return r.json();
};

// ---- a pasted log goes to the profile of the character that made each entry ----
const offMsg = (c) => `${c} plays on ${OFF[meta.chars[c]].name}, which is switched off, so nothing was added. Add "${meta.chars[c]}" to "profiles" in config.json, or give ${c} another profile under All profiles.`;
let routing = Promise.resolve();
const routeLog = (text) => (routing = routing.catch(() => {}).then(() => routeNow(text))); // one log at a time
async function routeNow(text) {
  const m = /^WFA1;(\d{9,11});(.*);END(\d+)$/.exec(String(text || '').replace(/[\r\n]+/g, '').trim());
  if (!m) return { error: 'That is not a complete log from the addon. Press Export to clipboard in game and copy it again.' };
  const by = new Map(), lines = m[2].split(';');
  if (lines.length !== +m[3]) return { error: 'The log is not complete. Copy it again from the addon.' };
  for (const l of lines) {
    const p = l.split(':'), who = /^[IPAG]$/.test(p[0]) ? p[1] : p[3]; // I, P, A and G: what a character has, has sold, has on auction, and its gold
    if (!who) return { error: 'The log is damaged. Copy it again from the addon.' };
    if (!by.has(who)) by.set(who, []);
    by.get(who).push(l);
  }
  const needs = [...by.keys()].filter((c) => !Object.hasOwn(meta.chars, c));
  if (needs.length) return { needs };
  for (const c of by.keys()) if (OFF[meta.chars[c]]) return { error: offMsg(c) };
  const parts = {}, seqs = lines.filter((l) => !/^[IPAG]:/.test(l)).map((l) => +l.split(':')[0]);
  for (const [who, l] of by) { const x = (parts[meta.chars[who]] ||= { who: [], lines: [] }); x.who.push(who); x.lines.push(...l); }
  for (const id of Object.keys(parts)) await call(id, '/api/version'); // all of them answer, or nothing is added
  const results = {};
  for (const [id, x] of Object.entries(parts)) {
    const r = await call(id, '/api/ahlog', { text: `WFA1;${m[1]};${x.lines.join(';')};END${x.lines.length}` });
    // Each profile sees only its own entries, so "entries are missing" can only be judged over the whole log.
    if (!r.error) r.gap = r.fresh > 0 && Math.min(...seqs) > meta.lastSeq + 1;
    results[id] = { ...r, who: x.who };
  }
  if (seqs.length && !Object.values(results).some((r) => r.error)) { meta.lastSeq = Math.max(meta.lastSeq, ...seqs); save(); }
  return { results };
}
// A pasted price scan names the character that made it, and goes to that character's profile.
async function routeScan(text) {
  const who = /^\s*WFP1;([^;]+);/.exec(String(text || ''))?.[1];
  if (!who) return { error: 'That is not a price scan from the addon.' };
  if (!Object.hasOwn(meta.chars, who)) return { needs: [who] };
  const id = meta.chars[who];
  if (OFF[id]) return { error: offMsg(who) };
  return { ...await call(id, '/api/live', { text }), who, profile: id };
}

// ---- what "Export to file" saved in game, when the game is on this computer: saved-file.js ----
// With a single profile there is nothing to ask: new characters belong to it.
const only = (route) => async (text) => {
  let r = await route(text);
  if (r.needs && IDS.length === 1) { for (const c of r.needs) meta.chars[c] = FIRST; save(); r = await route(text); }
  return r;
};
const file = savedFile({ folder: first.gameFolder, routeLog: only(routeLog), routeScan: only(routeScan), known: (c) => Object.hasOwn(meta.chars, c), done: (meta.files ||= {}), save });

// ---- figures of every profile side by side (worked out like the header of the page) ----
async function totals() {
  const out = await Promise.all(IDS.map(async (id) => {
    const p = PROFILES[id], d = await call(id, '/api/trades'), dues = (d.pending || []).reduce((a, p) => a + (p.net || 0), 0), f = { id, name: p.name, color: p.color, done: 0, coming: dues, onSale: 0, open: 0, nSold: 0, nFail: 0, nOpen: 0, stock: 0 };
    for (const t of d.trades) {
      const q = t.qty || 1, cut = d.cuts[t.sell_house] ?? 0.05;
      const net = t.list_price != null && t.buy_price != null ? Math.round((t.list_price * (1 - cut) - t.buy_price) * q) : 0;
      if (t.status === 'sold') { f.done += net; f.nSold += q; }
      else if (t.status === 'expired' || t.status === 'cancelled') { f.done -= t.deposit || 0; f.nFail += q; if (!t.relisted) f.stock += (t.buy_price || 0) * q; }
      else if (t.pending) f.nSold += q; // sold, gold on its way: in coming
      else if (t.status === 'listed') { if ((t.listed_at || t.created) + (t.hours || 24) * 3600e3 >= Date.now()) f.onSale += (t.list_price || 0) * q; f.open += net; f.nOpen++; if (!t.relisted) f.stock += (t.buy_price || 0) * q; }
      else f.stock += (t.buy_price || 0) * q;
    }
    return f;
  }));
  return { profiles: out, chars: meta.chars, off: Object.fromEntries(Object.entries(OFF).map(([id, p]) => [id, p.name])) };
}

// What happened lately in every profile, newest first.
const allActivity = async () => ({ list: (await Promise.all(IDS.map(async (id) => (await call(id, '/api/activity')).list.map((e) => ({ ...e, profile: id, name: PROFILES[id].name, color: PROFILES[id].color }))))).flat().sort((a, b) => b.t - a.t) });

// ---- http ----
// The page has no login, so other websites open in the same browser must not be able to use it: same rules as server.js.
function refused(req) {
  let name;
  try { name = new URL('http://' + req.headers.host).hostname.toLowerCase(); } catch { return 'bad host name'; }
  const known = net.isIP(name.replace(/^\[|\]$/g, '')) || !name.includes('.') || /\.(local|lan|home\.arpa|ts\.net)$/.test(name)
    || name === os.hostname().toLowerCase() || (first.allowedHosts || []).some((h) => String(h).toLowerCase() === name);
  if (!known) return `"${name}" is not in allowedHosts in config.json`;
  if (req.method !== 'GET' && req.headers.origin) {
    let from; try { from = new URL(req.headers.origin).host; } catch { /* "null" and other odd origins */ }
    if (from !== req.headers.host.toLowerCase()) return 'this change did not come from the page itself';
  }
  return null;
}
const STARTING = { error: 'This profile is still starting. Try again in a moment.' };
// Large answers are sent compressed: about a tenth of the size, which is what counts on a phone or over Tailscale.
const wantsGzip = (req) => /\bgzip\b/.test(req.headers['accept-encoding'] || '');
const GZIP = { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' };
const send = (res, code, body, type = 'application/json') => {
  const text = type === 'application/json' ? JSON.stringify(body) : body, head = { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store' };
  if (text.length < 2000 || !wantsGzip(res.req)) { res.writeHead(code, head); return res.end(text); }
  zlib.gzip(text, { level: 5 }, (e, z) => { res.writeHead(code, e ? head : { ...head, ...GZIP }); res.end(e ? text : z); });
};
const readBody = (req) => new Promise((ok) => { let d = ''; req.on('data', (c) => (d += c)); req.on('end', () => { try { ok(JSON.parse(d || '{}')); } catch { ok({}); } }); });
function page(id) {
  const file = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');
  const info = JSON.stringify({ current: id, first: FIRST, profiles: Object.fromEntries(IDS.map((k) => [k, { name: PROFILES[k].name, color: PROFILES[k].color }])) });
  const head = `<script>window.AUCTIONEER=${info}</script><script>${file('client.js')}</script><script src="/money-colors.js"></script>`;
  if (id === 'all') return file('all.html').replace('<!--profiles-->', () => head).replace('/*activity*/', () => file('index.html').split('// <activity>')[1].split('// </activity>')[0].replace(/^.*/, ''));
  return file('index.html').replace('<title>AH margin monitor</title>', () => `<title>${PROFILES[id].name}: AH margin monitor</title>${head}`);
}
function proxy(id, target, req, res) {
  const r = http.request({ host: '127.0.0.1', port: PROFILES[id].port, path: target, method: req.method, headers: { 'content-type': req.headers['content-type'] || 'application/json' } }, (a) => {
    if (!wantsGzip(req) || !/json|text/.test(a.headers['content-type'] || '') || +a.headers['content-length'] < 2000) { res.writeHead(a.statusCode, a.headers); return a.pipe(res); }
    const { 'content-length': _size, ...head } = a.headers;
    res.writeHead(a.statusCode, { ...head, ...GZIP });
    a.pipe(zlib.createGzip({ level: 5 })).pipe(res);
  });
  r.on('error', () => { if (!res.headersSent) send(res, 502, STARTING); else res.end(); });
  req.pipe(r);
}
async function handle(req, res) {
  const no = refused(req);
  if (no) return send(res, 403, { error: no });
  const u = new URL(req.url, 'http://x');
  try {
    if (req.method === 'GET' && (u.pathname === '/' || u.pathname === '/desk' || u.pathname === '/new')) return send(res, 200, fs.readFileSync(path.join(__dirname, 'desk.html'), 'utf8').replace("'pve',api=", () => `'${FIRST}',api=`), 'text/html'); // the workstation
    if (u.pathname === '/old') { const p = u.searchParams.get('profile'); return send(res, 200, page(p === 'all' || Object.hasOwn(PROFILES, p) ? p : FIRST).replaceAll('/?profile=', '/old?profile='), 'text/html'); }
    if (req.method === 'GET' && u.pathname === '/money-colors.js') return send(res, 200, fs.readFileSync(path.join(__dirname, 'money-colors.js'), 'utf8'), 'text/javascript');
    if (req.method === 'GET' && u.pathname === '/desk-craft.js') return send(res, 200, fs.readFileSync(path.join(__dirname, 'desk-craft.js'), 'utf8'), 'text/javascript');
    if (req.method === 'GET' && u.pathname === '/desk-phone.js') return send(res, 200, fs.readFileSync(path.join(__dirname, 'desk-phone.js'), 'utf8'), 'text/javascript');
    if (req.method === 'GET' && u.pathname === '/desk-wide.js') return send(res, 200, fs.readFileSync(path.join(__dirname, 'desk-wide.js'), 'utf8'), 'text/javascript');
    if (req.method === 'GET' && u.pathname === '/desk-wide.css') return send(res, 200, fs.readFileSync(path.join(__dirname, 'desk-wide.css'), 'utf8'), 'text/css');
    if (req.method === 'GET' && u.pathname === '/desk-file.js') return send(res, 200, fs.readFileSync(path.join(__dirname, 'desk-file.js'), 'utf8'), 'text/javascript');
    if (req.method === 'GET' && u.pathname === '/profiles/savedfile') return send(res, 200, file.status());
    if (req.method === 'GET' && u.pathname === '/desk-more.js') return send(res, 200, fs.readFileSync(path.join(__dirname, 'desk-more.js'), 'utf8'), 'text/javascript');
    if (u.pathname === '/profiles/activity') return send(res, 200, await allActivity());
    if (u.pathname === '/profiles/totals') return send(res, 200, await totals());
    if (req.method === 'GET' && u.pathname === '/profiles/buys') return send(res, 200, await worklist.make(IDS, PROFILES, meta.chars, call)); // how many to buy, for the page: worklist.js
    // the watched items for the addon's price scan, for a program that puts them in its Inbox.lua; pasting them by hand works too
    if (req.method === 'GET' && u.pathname === '/profiles/worklist.lua') return send(res, 200, worklist.lua(await worklist.make(IDS, PROFILES, meta.chars, call)), 'text/plain');
    if (req.method === 'POST' && u.pathname === '/profiles/ahlog') return send(res, 200, await routeLog((await readBody(req)).text));
    if (req.method === 'POST' && u.pathname === '/profiles/live') return send(res, 200, await routeScan((await readBody(req)).text));
    if (req.method === 'POST' && u.pathname === '/profiles/assign') { // { character: profile, or null to forget it }
      for (const [c, p] of Object.entries(await readBody(req))) {
        const name = c.replace(/[:;|\s]+/g, ' ').trim().slice(0, 40);
        if (p === null) delete meta.chars[name];
        else if (name && Object.hasOwn(PROFILES, p)) meta.chars[name] = p;
      }
      save();
      return send(res, 200, { ok: true });
    }
    // /p/<profile>/api/... ; a plain /api/... is the first profile
    const m = /^(?:\/p\/(\w+))?(\/api\/[\w/]+)$/.exec(u.pathname), id = m && (m[1] || FIRST);
    if (m && Object.hasOwn(PROFILES, id)) {
      if (m[2] === '/api/blizzard' && req.method === 'POST') { // one set of credentials for all profiles
        const b = await readBody(req), out = {};
        for (const k of IDS) out[k] = await call(k, '/api/blizzard', b).catch(() => STARTING);
        return send(res, out[id].error ? 400 : 200, out[id]);
      }
      return proxy(id, m[2] + u.search, req, res);
    }
    if (/^\/icon\/\d{1,9}$/.test(u.pathname)) return proxy(FIRST, u.pathname, req, res);
    return send(res, 404, { error: 'not found' });
  } catch (e) { console.error(e.message); if (!res.headersSent) send(res, 502, STARTING); }
}
const HOST = first.host || '127.0.0.1';
http.createServer(handle).on('error', (e) => {
  console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is already in use. Is the app already running? If not, start with --port and another number.` : e.message);
  stopping = true; process.exit(1);
}).listen(PORT, HOST, () => {
  console.log(`WoWF Auctioneer: http://localhost:${PORT}`);
  if (HOST !== '127.0.0.1') console.log(`Also answering other devices (host ${HOST}). The page has no login.`);
});
// With "tailscale": true in config.json also on this machine's Tailscale address (100.64.0.0/10), never on the LAN.
const ts = new Map();
function bind() {
  if (!first.tailscale || HOST === '0.0.0.0') return;
  const addrs = Object.values(os.networkInterfaces()).flat().filter((a) => { const [x, y] = a.address.split('.').map(Number); return a.family === 'IPv4' && !a.internal && x === 100 && y >= 64 && y <= 127; }).map((a) => a.address);
  for (const [a, s] of ts) if (!addrs.includes(a)) { s.close(); ts.delete(a); }
  for (const a of addrs) if (!ts.has(a)) { const s = http.createServer(handle); s.on('error', (e) => { ts.delete(a); console.error(`[tailscale] ${e.message}`); }); s.listen(PORT, a, () => console.log(`[tailscale] also reachable at http://${a}:${PORT}`)); ts.set(a, s); }
}
bind(); setInterval(bind, 60e3);
