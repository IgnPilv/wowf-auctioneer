// Computer layout in the style of the phone (screens over 860 px): big profit and day bars, two-line rows, round controls.
// Loaded after desk-phone.js and before desk-more.js. Drawn with desk-wide.css. WD() is true when this layout is on.
// Everything on one screen in three columns: profit, figures and activity; the lists; the open item. (Chosen 2026-12-30.)
const WD=()=>!mob();
document.documentElement.classList.add('w');
function wShow(v){if(v==='item')return;const D=$('desk').dataset;D.v=document.body.dataset.v=v;chart()}
function wTop(){$('mtop').innerHTML=(PF?profBox():'<b>Auctioneer</b>')+`<button class="mage" data-do="age" title="How old the prices are">${ageHtml()}</button><div class="wr">${bookBad()?`<button class="b" data-do="game">${bookLine()}</button>`:''}<button class="b go" data-do="paste">Paste log</button><button class="b" data-do="add0">Add trade</button><button class="b" data-do="more">More</button></div>`}

// ---- lists: two lines for each item, so what to do and what you have stand under the name and fewer columns are needed ----
const WPAIR={net:'mg',edge:'mg',mine:'end',pl:'win',h:'bq',low:'sn',mn:'mm',gd:'hg',hs:'hse',hb:'hbe',os:'bs',dp:'vn',as:'spd',units:'lv',cost:'avg',rl:'rise',pr:'roi',spd:'dy',rf:'sl',rs:'dp',pn:'aq'};
function wCols(K){const by=k=>K.find(c=>c[0]===k),top=[K[0],...['sg','qty','fav'].map(by).filter(c=>c&&c!==K[0])],R=K.filter(c=>!top.includes(c)),sub=new Map();for(const c of R){const p=by(WPAIR[c[0]]);if(p&&R.includes(p))sub.set(c,p)}
 const S2=new Set(sub.values());return{top,cols:R.filter(c=>!S2.has(c)).map(c=>[c,sub.get(c)])}}
function wTable(L,A2,K,s,live){const{top,cols:C}=wCols(K),n=C.length+1,hb=c=>{const on=live&&s.k===c[0],t=mHead(c);return live?`<button data-sort="${c[0]}" class="${on?'on':''}" title="${esc(c[5])}">${t}${on?(s.d>0?' ↑':' ↓'):''}</button>`:`<span>${t}</span>`},on=(...c)=>live&&c.some(c=>c&&c[0]===s.k)?`aria-sort="${s.d>0?'ascending':'descending'}"`:'';
 const row=(x,i)=>{const h=K.some(c=>c[0]==='qty')?have(x):'–',l2=[K.some(c=>c[0]==='sg')?sgT(x):'',h==='–'?'':h,x.note?esc(x.note):''].filter(Boolean);
  return(live?gHead(x,i,L,A2,{length:n},s):'')+`<tr data-id="${x.id}" class="${sel===x.id?'sel':''}"><td><div class="wi">${K.some(c=>c[0]==='fav')?K.find(c=>c[0]==='fav')[4](x)[0]:''}<img src="/icon/${x.id}" alt="" loading="lazy" onerror="this.style.visibility='hidden'"><div><div class="wn"><span class="${qc(x.id)}" title="${esc(x.n)}">${esc(x.n)}</span>${wi(x.id)}${TN[tagOf(x.id)]?`<em>${TN[tagOf(x.id)]}</em>`:''}</div>${l2.length?`<div class="w2">${l2.map(t=>`<span>${t}</span>`).join('')}</div>`:''}</div></div></td>${C.map(([c,p])=>{const a=c[4](x),b=p?p[4](x):null;return`<td class="${a[1]||''}"${a[2]?` title="${esc(a[2])}"`:''}>${a[0]}${b&&b[0]!=='–'?`<small class="${b[1]||'m'}">${b[0]}</small>`:''}</td>`}).join('')}</tr>`};
 return{n,head:`<thead><tr><th ${on(...top)}><div class="wth">${top.map(hb).join('')}</div></th>${C.map(([c,p])=>`<th ${on(c,p)}><div class="wth">${hb(c)}${p?hb(p):''}</div></th>`).join('')}</tr></thead>`,rows:L.map(row).join('')}}
function wBody(L,A2,more,K,s,busy,ql){const t=wTable(L,A2,K,s,1),full=h=>`<tr class="wno"><td colspan="${t.n}">${h}</td></tr>`;
 $('grid').innerHTML=t.head+'<tbody>'+(t.rows||full(busy?(scErr||'Loading…'):gOn()?'Nothing in this list matches the filters. <button class="b" data-do="gClear">Clear filters</button>':ql?'Nothing in this list has that name.':'Nothing here now.'))
  +(A2.length>200?full(`The first 200 of ${A2.length}. Type a name or tighten the filters to see the rest.`):'')
  +(more.length?`<tr class="grp"><td colspan="${t.n}"><b>Other items</b></td></tr>`+more.map(i=>`<tr data-id="${i.id}" data-nm="${esc(i.name)}"><td colspan="${t.n}"><div class="wi"><img src="/icon/${i.id}" alt="" loading="lazy" onerror="this.style.visibility='hidden'"><div class="wn"><span class="${qc(i.id)}">${esc(i.name)}</span>${wh(i.id)}</div></div></td></tr>`).join(''):'')+'</tbody>'}

// ---- home: profit today, a bar for each day, the figures ----
function wHome(){if(!T||!ACC.figs)return;const days=worthDays(),fl=days.slice(0,-1).slice(-7),avg=fl.length?fl.reduce((a,x)=>a+x.p,0)/fl.length:null,x=days.at(-1),F=[...ACC.figs.filter(f=>f[0]==='Worth'),...ACC.figs.filter(f=>f[0]!=='Worth'&&f[0]!=='Profit today')];
 let h=`<div class="wtop"><section class="whero"><span class="m">Profit today</span><button class="mwn" data-fig="Profit today" title="See the items"><span class="${cl(ACC.td)}">${ACC.td>0?'+':''}${g(ACC.td)}</span></button><p id="mday">${x?`<span>${x.sold} sold, ${x.failed} unsold</span>`:''}${avg!=null?`<span>${g(avg)} a day over the last ${fl.length} full day${fl.length===1?'':'s'}</span>`:''}</p>${mBars()}${days.length>7?`<div class="mp">${[[7,'7 days'],[14,'14 days']].map(([d,n])=>`<button data-do="mRange" data-d="${d}" class="${d===mDays?'on':''}">${n}</button>`).join('')}</div>`:''}</section>
 <section class="wfig">${F.map(k=>`<button data-fig="${k[0]}" title="${esc(FT[k[0]])} Press to see what makes it up."><span>${k[0]}${k[2]||''}</span><b>${k[1]}</b></button>`).join('')}</section></div>`;
 $('mhome').innerHTML=h}

// ---- the open item ----
function wPanel(x,b,kv,lv,c){const f=(S.cfg.favorites||[]).includes(x.id),m=mk(x),v=i=>kv[i]?.[1]??'–',cell=k=>`<div><span>${k[0]}</span><b>${k[1]}</b>${k[2]?`<small>${k[2]}</small>`:''}</div>`,side=(k,h,p,cls,l,s)=>`<div><span>${k} <b class="${cls}">${esc(Up(h))}</b></span><strong>${gc(p)}</strong><small>${kv[l]?.[2]||'– listed'}, ${v(s)} sold a day</small></div>`;
 return`<div class="sc"><div class="it"><div class="nm"><img src="/icon/${x.id}" alt="" onerror="this.style.visibility='hidden'"><h1 class="${qc(x.id)}">${esc(x.n)}</h1></div></div>
 <div class="mq">${side('Buy on',c.buy,x.h,'hh',0,7)}${side('Sell on',c.sell,x.s??x.low,'nn',1,4)}</div>
 <p class="mnet">${m.net==null?'<span class="m">No price on one of the houses now</span>':`<span><b class="${cl(m.net)}">${m.net>0?'+':''}${g(m.net)}</b> each after the cut${m.rev?', the reverse way':''}</span>${mPill(m.mg==null?'–':pct(m.mg),cl(m.net))}`}</p>
 <p class="why w-${x.sg||'no'}">${x.sg?`<span class="sg ${x.sg}">${x.sg}${x.tgt?' '+gc(x.tgt):''}</span> `:''}${esc(x.why)}${x.qty&&!x.ck?` <span class="m">${esc(restock(x,c))}</span>`:''}</p>${actBar(x)}
 <div class="wch"><div class="mrd" id="rd"><span class="nn">${esc(Up(c.sell))}</span> <span class="hh">${esc(Up(c.buy))}</span>${third?` <span style="color:${T3C}">${Up(thirdH())}</span>`:''}</div><div class="mp">${[2,7,14].map(d=>`<button data-days="${d}" class="${d===days?'on':''}">${d}d</button>`).join('')}<button data-do="third" class="${third?'on':''}" aria-pressed="${third}" title="Show the lowest price on ${thirdH()} too: a line here for the last 7 days, and a column in the lists">+ ${Up(thirdH())}</button></div></div><div id="ch"></div>
 ${kv.length>12?`<h2>Yours</h2><div class="kv">${kv.slice(12).map(cell).join('')}</div>`:''}
 <h2>Market</h2><div class="kv k2">${[kv[5],kv[6]].map(cell).join('')}</div><p class="fl">Listing fee <b>${v(9)}</b> for 2 h, <b>${v(10)}</b> for 8 h, <b>${v(11)}</b> for 24 h. Vendor pays <b>${v(8)}</b>.</p>${feeNote(x)}
 <h2>Order book <button data-do="book" data-id="${x.id}">Every price and changes</button></h2><div class="bk">${lv(c.sell)}${lv(c.buy)}</div>${depth(x,b)}<div id="hb">${hoursBox(x)}</div><div id="hist">${histBox(x)}</div></div>`}
