'use strict';
// Reads what the addon's "Export to file" saved, when the game is on the same computer as this app, and adds it to the page.
// The game writes that file on /reload, logout and exit: <game>/WTF/Account/<account>/SavedVariables/WoWFItemChecker.lua
// Only that one file is read. Nothing in the game's folder is ever changed, the running game is not touched, and what is
// read stays in this app. "gameFolder" in config.json: a path if the game is not found by itself, false to switch this off.
const fs = require('fs'), os = require('os'), path = require('path');
const { execFile } = require('child_process');
const GAME = '_forever_', FILE = 'WoWFItemChecker.lua';
const EVERY = 3000, SEARCH = 60e3, SCAN_AGE = 20 * 3600; // look every 3 seconds; the page takes no prices older than a day

// ---- where the game is ----
// The folder may be given as the game's own (_forever_) or as the one above it (World of Warcraft).
const variants = (p) => [p, path.join(p, GAME), path.join(path.dirname(p), GAME)];
// The answer of: reg query <key> /v InstallPath
const fromRegistry = (out) => /InstallPath\s+REG_SZ\s+(.+?)\s*$/m.exec(out)?.[1] || null;
const registry = () => Promise.all(['HKLM\\SOFTWARE\\WOW6432Node', 'HKLM\\SOFTWARE'].map((k) => new Promise((ok) => {
  execFile('reg', ['query', k + '\\Blizzard Entertainment\\World of Warcraft', '/v', 'InstallPath'], { windowsHide: true, timeout: 5000 }, (e, out) => ok(e ? null : fromRegistry(out)));
})));
async function places(own) {
  if (own) return variants(own);
  const W = 'World of Warcraft', home = os.homedir();
  if (process.platform === 'win32') {
    const usual = ['C', 'D', 'E', 'F', 'G', 'H'].flatMap((d) => ['Program Files (x86)', 'Program Files', 'Games', ''].map((f) => path.join(d + ':\\', f, W)));
    return [...(await registry()).filter(Boolean), ...usual].flatMap(variants);
  }
  if (process.platform === 'darwin') return variants(path.join('/Applications', W));
  return ['.wine', 'Games/battlenet', 'Games/battle-net'].flatMap((p) => variants(path.join(home, p, 'drive_c/Program Files (x86)', W)));
}
const isFolder = (p) => fs.promises.stat(p).then((s) => s.isDirectory(), () => false);
async function findGame(own) {
  for (const p of new Set(await places(own))) if (path.basename(p) === GAME && await isFolder(p)) return p;
  return null;
}
// The addon's saved file of every game account.
async function savedFiles(game) {
  const dir = path.join(game, 'WTF', 'Account'), out = [];
  for (const n of await fs.promises.readdir(dir).catch(() => [])) {
    const f = path.join(dir, n, 'SavedVariables', FILE), s = await fs.promises.stat(f).catch(() => null);
    if (s?.isFile()) out.push({ f, stamp: `${s.size} ${Math.round(s.mtimeMs)}`, t: s.mtimeMs });
  }
  return out;
}

// ---- what is in it ----
// The log as one text, like /wfc all gives, and the price scans. The text saved for the export holds the last three days,
// the addon's own list the rest, so nothing is missing after days without this app. The page never adds an entry twice.
function texts(lua, now = Date.now() / 1000) {
  const strings = [...lua.matchAll(/"((?:[^"\\]|\\[^])*)"/g)].map((m) => m[1].replace(/\\([^])/g, '$1'));
  const whole = (kind) => [...new Set(strings.filter((s) => s.startsWith(kind) && /;END\d+$/.test(s)))];
  const events = new Map(), have = [];
  const add = (l) => { const m = /^(\d+):([0-9a-z]+\.\d+):\d{9,11}:/.exec(l); if (m) events.set(m[2], [+m[1], l]); return !!m; };
  for (const s of strings) if (!s.includes(';')) add(s);
  const log = whole('WFA1;').at(-1);
  if (log) for (const l of log.split(';').slice(2, -1)) if (!add(l)) have.push(l); // what each character has, sold, listed, and its gold
  const start = log?.split(';')[1] || /\["logStart"\]\s*=\s*(\d+)/.exec(lua)?.[1], lines = [...[...events.values()].sort((a, b) => a[0] - b[0]).map((e) => e[1]), ...have];
  return { log: start && lines.length ? `WFA1;${start};${lines.join(';')};END${lines.length}` : null, scans: whole('WFP1;').filter((s) => now - s.split(';')[3] < SCAN_AGE) };
}

// ---- keep looking ----
// routeLog, routeScan: the same doors a pasted text goes through. done: { file: stamp }, kept by the caller through save().
module.exports = ({ folder, routeLog, routeScan, known, done, save }) => {
  if (folder === false) return { status: () => ({ state: 'off' }) };
  const seen = new Map(), waiting = new Map(), sent = new Set(); // waiting: files whose characters have no profile yet
  let game = null, searched = 0, files = 0, busy = false, last = null, problem = null, told = '';
  const say = (s) => { if (s !== told) console.log('[game] ' + (told = s)); };

  async function read({ f, stamp, t }) {
    const { log, scans } = texts(await fs.promises.readFile(f, 'utf8'));
    let fresh = 0, prices = 0;
    const errors = [];
    if (log) {
      const r = await routeLog(log);
      if (r.needs) { waiting.set(f, r.needs); return; } // asked on the page, then read again
      for (const x of r.error ? [r] : Object.values(r.results)) if (x.error) errors.push(x.error); else fresh += x.fresh || 0;
    }
    for (const s of scans) if (!sent.has(s)) {
      const r = await routeScan(s);
      if (r.needs) { waiting.set(f, r.needs); return; }
      if (r.error) errors.push(r.error); else { sent.add(s); prices += r.n || 0; }
    }
    waiting.delete(f);
    done[f] = stamp; save();
    problem = errors[0] || null;
    last = { at: Date.now(), saved: t, fresh, prices };
    say(problem || `read the export of ${new Date(t).toLocaleString()}: ${fresh} new in the log${prices ? `, ${prices} prices` : ''}`);
  }
  async function look() {
    if (busy) return;
    busy = true;
    try {
      if (!game && Date.now() - searched > SEARCH) {
        searched = Date.now(); game = await findGame(folder);
        say(game ? `reading exports from ${game}` : folder ? `no ${GAME} folder in ${folder}, see "gameFolder" in config.json` : 'the game was not found on this computer. Paste exports into the page, or set "gameFolder" in config.json');
      }
      if (!game) return;
      const list = await savedFiles(game);
      files = list.length;
      for (const x of list) {
        const before = seen.get(x.f);
        seen.set(x.f, x.stamp);
        if (before !== x.stamp || done[x.f] === x.stamp) continue; // changed just now: wait until the game has finished writing
        if (waiting.get(x.f)?.some((c) => !known(c))) continue;
        try { await read(x); } catch (e) { if (!/fetch failed/.test(e.message)) say(`${x.f}: ${e.message}. Trying again.`); } // a profile that is still starting, or a file in use
      }
      for (const f of waiting.keys()) if (!list.some((x) => x.f === f)) waiting.delete(f);
    } finally { busy = false; }
  }
  const run = () => look().catch((e) => say(e.message));
  run(); setInterval(run, EVERY).unref();
  return { status: () => ({ state: !game ? 'nogame' : !files ? 'nofile' : 'on', game, last, problem, needs: [...new Set([...waiting.values()].flat())].filter((c) => !known(c)) }) };
};
Object.assign(module.exports, { texts, variants, fromRegistry, findGame });
