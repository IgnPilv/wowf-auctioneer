// Colors every amount of money on the page like the game: gold yellow, silver grey, copper orange.
// It colors the finished text (CSS highlights) without changing elements, except in charts, where highlights don't show. Amounts are written the same way everywhere
// and stay plain text in tooltips, where no color is possible. A browser without CSS highlights shows the old plain text.
(() => {
  if (!window.Highlight || !CSS.highlights) return;
  // On a light background (the old page in light mode) the game's colors can't be read, so darker ones are used there.
  const css = document.createElement('style');
  css.textContent = `:root{--coin-g:#ffd700;--coin-s:#c7c7cf;--coin-c:#eda55f}
    ${document.getElementById('desk') ? '' : '@media (prefers-color-scheme:light){:root{--coin-g:#8f6a00;--coin-s:#6b7078;--coin-c:#a4531c}}'}
    ${['g', 's', 'c'].map((k) => `::highlight(coin-${k}){color:var(--coin-${k})}.coin-${k}{fill:var(--coin-${k})}`).join('')}`;
  document.head.append(css);

  const HL = {};
  for (const k of ['g', 's', 'c']) CSS.highlights.set('coin-' + k, HL[k] = new Highlight());
  const AMOUNT = /(?<![\w.,#])\d[\d,.]*[gsc](?:\s?\d[\d,.]*[gsc])*(?!\w)/g, PART = /\d[\d,.]*([gsc])/g;
  const SKIP = 'script,style,textarea,select,#toast'; // the toast is dark text on a light box
  let due = 0;
  function paint() {
    due = 0;
    for (const k in HL) HL[k].clear();
    const chart = [];
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n; (n = walk.nextNode());) {
      const s = n.data;
      if (s.length < 2 || !/\d[gsc]/.test(s) || n.parentElement.closest(SKIP) || n.parentElement.classList.contains('dn')) continue; // a loss stays red
      if (n.parentElement.localName === 'text') { chart.push(n); continue; }
      for (const a of s.matchAll(AMOUNT)) for (const p of a[0].matchAll(PART)) {
        const from = a.index + p.index;
        HL[p[1]].add(new StaticRange({ startContainer: n, startOffset: from, endContainer: n, endOffset: from + p[0].length }));
      }
    }
    for (const n of chart) {
      const s = n.data, out = document.createDocumentFragment();
      let at = 0;
      for (const a of s.matchAll(AMOUNT)) for (const p of a[0].matchAll(PART)) {
        const from = a.index + p.index, t = document.createElementNS('http://www.w3.org/2000/svg', 'tspan');
        t.setAttribute('class', 'coin-' + p[1]); t.textContent = p[0];
        out.append(s.slice(at, from), t); at = from + p[0].length;
      }
      if (at) { out.append(s.slice(at)); n.replaceWith(out); }
    }
  }
  const soon = () => { due ||= requestAnimationFrame(paint); };
  const start = () => { new MutationObserver(soon).observe(document.body, { subtree: true, childList: true, characterData: true }); soon(); };
  document.body ? start() : addEventListener('DOMContentLoaded', start);
})();
