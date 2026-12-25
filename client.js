// Put in front of the app's page by gateway.js: sends its requests to the chosen profile and shows the switcher.
(() => {
  const D = window.AUCTIONEER, cur = D.current, P = D.profiles, real = window.fetch.bind(window);
  const el = (tag, props, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
  const post = async (url, body) => (await real(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) })).json();
  const color = P[cur]?.color || '#6b6861';

  if (P[cur]) {
    // what the page remembers in the browser (gold to spend, open boxes) is kept per profile
    for (const k of ['getItem', 'setItem', 'removeItem']) { const f = Storage.prototype[k]; Storage.prototype[k] = function (key, ...a) { const v = f.call(this, `${cur}:${key}`, ...a); return k === 'getItem' && v === null && cur === D.first ? f.call(this, key) : v; }; } // the first profile starts with what the page remembered before there were profiles
    window.fetch = async (url, opts) => {
      if (url === '/api/ahlog' && opts?.method === 'POST') { const b = JSON.parse(opts.body); if (b.text) return new Response(JSON.stringify(await addLog(b.text))); }
      if (url === '/api/live' && opts?.method === 'POST') return new Response(JSON.stringify(await addScan(JSON.parse(opts.body).text)));
      return real(String(url).startsWith('/api/') ? `/p/${cur}${url}` : url, opts);
    };
  }

  // ---- pasted logs: each entry goes to its character's profile, whatever profile is open ----
  // One export can hold the log and price scans behind it, with a space between them.
  async function addLog(all) {
    const [text, ...scans] = String(all).trim().split(/\s+(?=WFP1;)/), r = await addLogOnly(text);
    if (r.error) return r;
    for (const s of scans) {
      const p = await addScan(s), box = document.getElementById('logMsg');
      if (box) setTimeout(() => box.append(el('div', { textContent: p.error || `Prices of ${p.n} items on the ${p.house} house ${p.used ? 'loaded' : 'are older than the last hourly scan, so that one stays in use'}.` })), 250); // after the page has written its own answer
    }
    return r;
  }
  async function addLogOnly(text) {
    let r = await post('/profiles/ahlog', { text });
    if (r.needs) { if (!await askProfiles(r.needs)) return { error: 'Nothing was added. Paste it again when you know which profile it belongs to.' }; r = await post('/profiles/ahlog', { text }); }
    if (r.error) return r;
    const others = Object.entries(r.results).filter(([id]) => id !== cur), mine = r.results[cur];
    if (others.length) setTimeout(() => showOthers(others, !!mine), 200); // after the page has written its own answer
    return mine || { total: 0, fresh: 0, counted: 0, done: {}, open: [], gap: false };
  }
  async function addScan(text) {
    let r = await post('/profiles/live', { text });
    if (r.needs) { if (!await askProfiles(r.needs)) return { error: 'Nothing was added. Paste it again when you know which profile it belongs to.' }; r = await post('/profiles/live', { text }); }
    return r.error || r.profile === cur ? r : { ...r, elsewhere: P[r.profile].name };
  }
  function showOthers(others, keep) {
    const box = document.getElementById('logMsg');
    if (!keep) box.textContent = '';
    for (const [id, r] of others) {
      const what = r.error || (r.fresh ? Object.entries(r.done).filter(([, n]) => n).map(([k, n]) => `${n} ${k}`).join(', ') || 'no changes' : r.counted ? 'inventory and incoming gold updated' : 'nothing new');
      const line = el('div', { className: 'routed' }, el('b', { textContent: `Added to ${P[id].name}` }), ` because ${r.who.join(', ')} plays there: ${what}. `, el('a', { href: `/?profile=${id}`, textContent: `Open ${P[id].name}` }));
      line.style.cssText = `border-left:4px solid ${P[id].color};padding:6px 10px;margin-top:6px;color:var(--ink);font-size:14px`;
      if (r.importId) {
        const u = el('button', { textContent: 'Undo' });
        u.style.marginLeft = '10px';
        u.onclick = async () => { const x = await post(`/p/${id}/api/ahlog`, { undo: r.importId }); line.textContent = x.error || `Undone. ${P[id].name} is as it was before this log.`; };
        line.append(u);
      }
      box.append(line);
    }
    box.scrollIntoView({ block: 'nearest' });
  }
  function askProfiles(names) {
    return new Promise((done) => {
      const dlg = el('dialog', { className: 'askprof' }), picks = names.map((n) => {
        const s = el('select', { name: n }, el('option', { value: '', textContent: 'Choose…' }), ...Object.entries(P).map(([id, p]) => el('option', { value: id, textContent: p.name })));
        return [n, s];
      });
      const ok = el('button', { textContent: 'Add', disabled: true }), no = el('button', { textContent: 'Cancel' });
      dlg.append(el('h2', { textContent: names.length === 1 ? 'New character' : 'New characters' }), el('p', { textContent: 'Which profile does this belong to? You are asked once per character.' }),
        ...picks.map(([n, s]) => el('label', {}, n, s)), el('div', { className: 'bar' }, ok, no));
      dlg.onchange = () => { ok.disabled = picks.some(([, s]) => !s.value); };
      let yes = false;
      ok.onclick = async () => { await post('/profiles/assign', Object.fromEntries(picks.map(([n, s]) => [n, s.value]))); yes = true; dlg.close(); };
      no.onclick = () => dlg.close();
      dlg.onclose = () => { dlg.remove(); done(yes); };
      document.body.append(dlg); dlg.showModal();
    });
  }

  document.head.append(el('style', { textContent: `
    #top { border-bottom:3px solid ${color}; }
    #profiles { display:flex; gap:0; border:1px solid var(--line); border-radius:8px; overflow:hidden; }
    #profiles a { padding:6px 14px; text-decoration:none; color:var(--mute); white-space:nowrap; } #profiles a + a { border-left:1px solid var(--line); }
    #profiles a:hover { color:var(--ink); } #profiles a:focus-visible { outline:2px solid var(--ink); outline-offset:-2px; }
    #profiles a[aria-current] { background:${color}; color:#fff; font-weight:600; }
    .askprof { background:var(--card); color:var(--ink); border:1px solid var(--line); border-radius:10px; padding:18px; max-width:min(420px,90vw); } .askprof label { margin:10px 0; font-size:14px; color:var(--ink); } .askprof .bar { margin-top:14px; }
    @media (max-width:700px) { #profiles { width:100%; } #profiles a { flex:1; text-align:center; padding:6px 4px; white-space:normal; font-size:13px; line-height:1.2; } }` }));

  document.addEventListener('DOMContentLoaded', () => {
    const nav = el('nav', { id: 'profiles' }, ...[...Object.entries(P).map(([id, p]) => [id, p.name]), ['all', 'All profiles']].map(([id, name]) => el('a', { href: `/?profile=${id}`, textContent: name })));
    nav.setAttribute('aria-label', 'Profile');
    nav.append(el('a', { href: `/${cur === 'all' ? '' : `?profile=${cur}`}`, textContent: 'New page' }));
    nav.querySelector(`[href$="=${cur}"]`).setAttribute('aria-current', 'page');
    document.querySelector('#top h1').after(nav);
  });
})();
