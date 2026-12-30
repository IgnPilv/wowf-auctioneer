// Phone layout of the workstation (screens up to 860 px wide): home, lists, item, activity, and windows as sheets from below.
// Loaded before desk-more.js, whose helpers it uses once the page runs. desk.html and desk-more.js ask mob() and hand over here.
const MQ=matchMedia('(max-width:860px)'),mob=()=>MQ.matches;
// The style chosen on 2026-12-30: c = big chart on top and dense tables. (r = roomy lists with price lines, i = figures first.)
const LOOK='c',mDense=LOOK!=='r';
const mSvg=(d,w=1.8)=>`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
const MT=[['home','Home','M4 11l8-7 8 7v9h-5v-6H9v6H4z'],['items','My items','M4 6h16M4 12h16M4 18h10'],['market','Market','M4 4v16h16M8 15l4-5 3 3 5-7'],['act','Activity','M12 7v5l3 2M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18'],['more','More','M5 12h.01M12 12h.01M19 12h.01']];
let mFrom='acct',mSkip=0,mDays=7,mFlt=false,mktV='mkt',mSpKey='';const mSc={},SP=new Map();
const mScr=v=>$({acct:'mscr',tape:'tape'}[v])||(v==='grid'?$('gridp').querySelector('.sc'):null);

// ---- moving between screens. The phone's own back button leaves an item, too. ----
document.documentElement.classList.add('look-'+LOOK);
function mShow(v,pop){if(WD())return wShow(v);const D=$('desk').dataset,o=D.v;
 if(v==='item'){if(o!=='item'){mFrom=o;mSc[o]=mScr(o)?.scrollTop||0;history.pushState({item:1},'')}}
 else if(o==='item'&&!pop&&history.state?.item){mSkip=1;history.back()}
 D.v=document.body.dataset.v=v;mTabs();
 if(v==='item'){const s=$('item').querySelector('.sc');if(s)s.scrollTop=0;chart()}else if(o==='item'&&mScr(v))mScr(v).scrollTop=mSc[v]||0;
 if(v==='acct')mHome()}
addEventListener('popstate',()=>{if(mSkip){mSkip=0;return}if(!mob())return;const it=$('desk').dataset.v==='item';if(DG.open){DG.close();if(it)history.pushState({item:1},'');return}if(it)mShow(mFrom,1)});
const mBase=()=>{const v=$('desk').dataset.v,b=v==='item'?mFrom:v;return b==='acct'?'home':b==='tape'?'act':isMine()?'items':'market'};
function mTabs(){const b=mBase();$('tabs').innerHTML=MT.map(([k,n,d])=>`<button data-do="${k==='more'?'more':'mTab'}" data-t="${k}" class="${k===b?'on':''}"${k===b?' aria-current="page"':''}>${mSvg(d,k==='more'?3.2:1.8)}<span>${n}</span></button>`).join('')}
function mGo(t){const D=$('desk').dataset;if(t===mBase()&&D.v!=='item'){mScr(D.v)?.scrollTo({top:0,behavior:'smooth'});return}
 if(t==='home')return mShow('acct');if(t==='act')return mShow('tape');
 if(isMine()!==(t==='items')){if(!isMine())mktV=view;goView(t==='items'?mineV:mktV)}mShow('grid')}
MQ.addEventListener('change',()=>{if(!S||!T)return;show(mob()?'acct':'grid');grid();tape();money();if(sel!=null)panel()});
function mTop(){if(WD())return wTop();$('mtop').innerHTML=(PF?profBox():'<b>Auctioneer</b>')+`<button class="mage" data-do="age" aria-label="How old the prices are">${ageHtml()}</button>`}

// ---- price lines in the lists: the last 7 days on the selling house ----
async function mSparks(ids){const k=(S.ages||[]).map(a=>a.prices).join();if(k!==mSpKey){mSpKey=k;SP.clear()}
 const w=[...new Set(ids)].filter(i=>i&&!SP.has(i)).slice(0,200);if(!w.length)return;for(const i of w)SP.set(i,null);
 const r=await get('/api/sparks?ids='+w).catch(()=>null);if(!r){for(const i of w)SP.delete(i);return}for(const i of w)SP.set(i,r.items[i]||null);
 document.querySelectorAll('[data-sp]').forEach(e=>{e.innerHTML=mSp(+e.dataset.sp)})}
function mSp(id){const a=SP.get(id),p=(a||[]).map((v,i)=>[i,v]).filter(q=>q[1]);if(p.length<2)return'';
 // one mad listing must not flatten the rest of the line
 const o=p.map(q=>q[1]).sort((x,y)=>x-y),mid=o[o.length>>1],hi=Math.min(o.at(-1),mid*3),lo=o[0],Y=v=>(22-(Math.min(v,hi)-lo)/(hi-lo||1)*20).toFixed(1),up=p.at(-1)[1]>=p[0][1];
 return`<svg viewBox="0 0 56 24" preserveAspectRatio="none" aria-hidden="true"><path d="M${p.map(q=>(q[0]/27*56).toFixed(1)+' '+Y(q[1])).join('L')}" fill="none" stroke="var(--${up?'up':'dn'})" stroke-width="1.6" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>`}

// ---- one line of a list: name, price line, price now, and in the box what the list is sorted by ----
const MSKIP={n:1,sg:1,low:1,qty:1,net:1,mg:1,edge:1,flip:1,fav:1,pr:1,roi:1,rl:1,bl:1,lw:1,pn:1,sn:1,ord:1};
const mPill=(v,c='',l='')=>`<span class="mpl ${c}">${l?`<small>${l}</small> `:''}${v}</span>`;
function mRow(x,K,s,mode){if(mDense&&mode!=='hours')return mDRow(x,K,s,mode);
 const c=s&&K?.find(c=>c[0]===s.k&&!MSKIP[c[0]]);let top=g(x.low),pill='',l2=[];const sold=v=>v==null?'':`${spd(v)} sold a day`;
 if(mode==='rs'){top='+'+g(x.i.profit);pill=mPill(Math.round(x.i.roi*100)+'%',cl(x.i.profit));l2=[`Buy ${x.i.units} for ${g(x.i.cost)}, relist at ${gc(x.i.relist)}`,x.i.days==null?'':`clears in ${x.i.days<.1?'<0.1':x.i.days.toFixed(1)} days`]}
 else if(mode==='low'){top=gc(x.lw.price);pill=mPill(Math.round(below(x.lw)*100)+'% below','up');l2=[sgT(x),`usually ${g(x.lw.usual)}`,`lowest in ${lowD(x.lw)}`]}
 else if(mode==='hours'){const a=x.hr?.sell,b=x.hr?.buy,n=a?.now;if(n!=null)pill=mPill('now '+pc(n),Math.abs(n)<.03?'':n>0?'up':'dn');l2=[win(a)?`<span class="nn">Sell ${win(a)}</span> ${pc(a.edge)}`:'',win(b)?`<span class="hh">Buy ${win(b)}</span> ${pc(-b.edge)}`:''].filter(Boolean);if(!l2.length)l2=[lvT(a||b)];top=x.low!=null?g(x.low):''}
 else{const i=mode==='mkt'&&x.i,m=i?{net:i.net,mg:i.margin}:mk(x),h=have(x);if(m.net!=null)pill=mPill(m.mg==null?g(m.net):(m.mg>0?'+':'')+pct(m.mg),cl(m.net));
  const own=h!=='–'&&(x.qty||x.over?.length||x.lk?.length||x.pend)?h+(x.mine?` at ${g(x.mine)}`:''):'';
  l2=[sgT(x),own,m.net>0&&!own?`<span class="up">+${g(m.net)}</span> each`:'',...(own&&!i?[]:[x.h!=null&&!i?'':x.h!=null?`buy at ${g(x.h)}${i?.buyOn&&i.buyOn!==S.cfg.buy?' on '+esc(i.buyOn):''}`:'',m.rev?'<span class="nn">reverse way</span>':'',sold(i?i.oSoldDay??soldDay(x):soldDay(x)),i?.dep24!=null?`fee ${gc(i.dep24)}`:''])]}
 if(c)pill=mPill(c[4](x)[0],c[4](x)[1]||'',typeof c[1]==='function'?c[1]():c[1]);else if(s?.k==='ord'&&K)pill=`<span class="mord">${K.find(c=>c[0]==='ord')[4](x)[0]}</span>`;
 return`<div class="mr${mode==='hours'?' mrh':''}"><img src="/icon/${x.id}" alt="" loading="lazy" onerror="this.style.visibility='hidden'"><div class="mrn"><span class="${qc(x.id)}">${esc(x.n)}</span>${TN[tagOf(x.id)]?` <em>${TN[tagOf(x.id)]}</em>`:''}</div>${mode==='hours'?'':`<div class="msp" data-sp="${x.id}">${mSp(x.id)}</div>`}<div class="mrv"><b>${top}</b>${pill}</div><div class="mr2">${l2.filter(Boolean).map(t=>`<span>${t}</span>`).join('')}${x.note?`<span>${esc(x.note)}</span>`:''}</div></div>`}
// The dense line: three columns of figures as in a trading app, what to do and what you have below the name.
const mDCols=(K,s,mode)=>{const c=s&&K?.find(c=>c[0]===s.k&&!MSKIP[c[0]]),l=c?mHead(c):null;return mode==='rs'?['Cost','Relist',l||'Profit']:mode==='low'?['Now','Usual',l||'Below']:[Up(S.cfg.buy),Up(S.cfg.sell),l||(s?.k==='ord'?'Order':'Profit')]};
const mDHead=(K,s,mode)=>mode==='hours'?'':`<div class="md mdh"><span>Item</span>${mDCols(K,s,mode).map(t=>`<span>${t}</span>`).join('')}</div>`;
function mDRow(x,K,s,mode){const c=s&&K?.find(c=>c[0]===s.k&&!MSKIP[c[0]]),i=x.i;let a,b,p,u='',k='',l2;
 if(mode==='rs'){a=g(i.cost);b=g(i.relist);p='+'+g(i.profit);u=Math.round(i.roi*100)+'%';k=cl(i.profit);l2=[`Buy ${i.units}`,i.days==null?'':`clears in ${i.days<.1?'<0.1':i.days.toFixed(1)} days`]}
 else if(mode==='low'){a=g(x.lw.price);b=g(x.lw.usual);p=Math.round(below(x.lw)*100)+'%';k='up';l2=[sgT(x),`lowest in ${lowD(x.lw)}`]}
 else{const m=mode==='mkt'&&i?{net:i.net,mg:i.margin}:mk(x),h=have(x),own=h!=='–'&&(x.qty||x.over?.length||x.lk?.length||x.pend);a=g(x.h);b=g(x.low);p=m.net==null?'–':(m.net>0?'+':'')+g(m.net);u=m.mg==null?'':pct(m.mg);k=cl(m.net);const sd=i?.oSoldDay??soldDay(x);l2=[sgT(x),own?h+(x.mine?` at ${g(x.mine)}`:''):'',m.rev?'<span class="nn">reverse way</span>':'',own?'':sd==null?'':`${spd(sd)}/day`,mode==='mkt'&&i?.dep24!=null?`fee ${gc(i.dep24)}`:'']}
 if(c){const v=c[4](x);p=v[0];k=v[1]||'';u=''}else if(s?.k==='ord'&&K){p=`<span class="mord">${K.find(c=>c[0]==='ord')[4](x)[0]}</span>`;u=''}
 return`<div class="md"><div class="mdn"><img src="/icon/${x.id}" alt="" loading="lazy" onerror="this.style.visibility='hidden'"><span class="${qc(x.id)}">${esc(x.n)}</span></div><b>${a}</b><b>${b}</b><b class="${k}">${p}${u?`<small class="${k}">${u}</small>`:''}</b><div class="md2">${l2.filter(Boolean).map(t=>`<span>${t}</span>`).join('')}${x.note?`<span>${esc(x.note)}</span>`:''}</div></div>`}
const mMode=()=>view==='rs'||view==='low'||view==='mkt'?view:hcol?'hours':'mine';
const mSortCol=()=>{const K=cols(),s=sort&&K.some(c=>c[0]===sort.k)?sort:dfl();return[K,s,K.find(c=>c[0]===s.k)]},mHead=c=>typeof c[1]==='function'?c[1]():c[1]==='★'?'Favourites':c[1];
function mBody(L,A2,more,K,s,busy,ql){const md=mMode();
 $('grid').innerHTML=(mDense&&L.length?`<thead><tr><th>${mDHead(K,s,md)}</th></tr></thead>`:'')+'<tbody>'+(L.map((x,i)=>gHead(x,i,L,A2,[0],s)+`<tr data-id="${x.id}"><td>${mRow(x,K,s,md)}</td></tr>`).join('')||`<tr><td class="m mno">${busy?(scErr||'Loading…'):gOn()?'Nothing in this list matches the filters.<br><button class="b" data-do="gClear">Clear filters</button>':ql?'Nothing in this list has that name.':'Nothing here now.'}</td></tr>`)
  +(A2.length>200?`<tr><td class="m mno">The first 200 of ${A2.length}. Type a name or tighten the filters to see the rest.</td></tr>`:'')
  +(more.length?`<tr class="grp"><td><b>Other items</b></td></tr>`+more.map(i=>`<tr data-id="${i.id}" data-nm="${esc(i.name)}"><td><div class="mr mrs"><img src="/icon/${i.id}" alt="" loading="lazy" onerror="this.style.visibility='hidden'"><div class="mrn"><span class="${qc(i.id)}">${esc(i.name)}</span></div></div></td></tr>`).join(''):'')+'</tbody>';
 const c=K.find(c=>c[0]===s.k);if($('msn'))$('msn').textContent=(c[0]==='sg'?'What to do':mHead(c))+(s.d>0?' ↑':' ↓');const n=G.tag.size+G.cat.size;if($('mfn'))$('mfn').textContent=n?` ${n}`:'';
 mSparks(L.map(x=>x.id))}
const mSeg=(l,on)=>`<div class="seg ms3" role="group">${l.map(([k,n,c])=>`<button data-view="${k}" class="${k===on?'on':''}" aria-pressed="${k===on}">${n}${c!=null?`<i>${c}</i>`:''}</button>`).join('')}</div>`;
function mBar(h){return(isMine()?mSeg(MYV.map(k=>[k,SN[k],rows.filter(VW[k][1]).length]),view):mSeg([['mkt','Market'],['low','New lows'],['rs','Buy out']],view))
 +`<div class="mbar"><button class="b" data-do="mSort"><small>Sort</small> <span id="msn"></span></button><button class="b${mFlt?' set':''}" data-do="mFlt" aria-expanded="${mFlt}">Filters<b id="mfn"></b></button>${isMine()?`<button class="b${hcol?' set':''}" data-hc="${hcol?0:1}" aria-pressed="${hcol}">Best hours</button>`:''}</div><div class="mf"${mFlt?'':' hidden'}>${h}${gBar()}</div>`}
function mSortDlg(){const[K,s]=mSortCol();dlg('Sort by',`<p class="m">The list also shows it on the right of each item.</p><div class="mso">${K.map(c=>`<button data-do="mSortBy" data-k="${c[0]}" class="${s.k===c[0]?'on':''}"><b>${c[0]==='sg'?'What to do':mHead(c)}${s.k===c[0]?(s.d>0?', low to high ↑':', high to low ↓'):''}</b>${c[5]&&c[0]!=='sg'?`<span>${esc(c[5])}</span>`:c[0]==='sg'?'<span>Collect, reprice, list and buy first, most gold on top</span>':''}</button>`).join('')}</div>`)}

// ---- home: profit today and day by day (a bar opens that day), the figures, the first signals ----
// The worth line that stood here first was not helpful enough; worth day by day is behind the Worth figure.
function mBars(){const all=worthDays(),L=all.slice(-mDays),mx=Math.max(1,...L.map(x=>Math.abs(x.p))),big=mDays<=7,G=v=>Math.abs(v)>=1e4?(v<0?'−':'')+Math.round(Math.abs(v)/1e4)+'g':g(v),td=dk(Date.now());
 return`<div class="mdb${big?'':' many'}" style="grid-template-columns:repeat(${L.length},minmax(0,1fr))">${L.map(x=>{const d=new Date(x.k+'T12:00');return`<button data-do="day" data-k="${x.k}" class="${x.k===td?'now':''}" aria-label="${dayN(x.k)}: ${g(x.p)} profit">${big?`<b class="${cl(x.p)}">${x.p?G(x.p):'–'}</b>`:''}<i style="height:${x.p?Math.max(3,Math.round(Math.abs(x.p)/mx*88)):2}px;background:var(--${x.p<0?'dn':x.p?'up':'line'})"></i><span>${big?(x.k===td?'Today':DN[d.getDay()]):d.getDate()}</span></button>`}).join('')}</div>`}
function mHome(){if(WD())return wHome();if(!mob()||!T||!ACC.figs)return;const days=worthDays(),full=days.slice(0,-1).slice(-7),avg=full.length?full.reduce((a,x)=>a+x.p,0)/full.length:null,x=days.at(-1),sig=rows.filter(VW.signals[1]).sort((a,b)=>ORDER[a.sg]-ORDER[b.sg]||b.val-a.val),F=[...ACC.figs.filter(f=>f[0]==='Worth'),...ACC.figs.filter(f=>f[0]!=='Worth'&&f[0]!=='Profit today')];
 $('mhome').innerHTML=`<div class="mwh"><span class="m">Profit today</span><button class="mwn" data-fig="Profit today"><span class="${cl(ACC.td)}">${ACC.td>0?'+':''}${g(ACC.td)}</span></button><p id="mday">${x?`<span>${x.sold} sold, ${x.failed} unsold</span>`:''}${avg!=null?`<span>${g(avg)} a day over the last ${full.length} full day${full.length===1?'':'s'}</span>`:''}</p></div>${mBars()}
 ${days.length>7?`<div class="mp">${[[7,'7 days'],[14,'14 days']].map(([d,n])=>`<button data-do="mRange" data-d="${d}" class="${d===mDays?'on':''}">${n}</button>`).join('')}</div>`:''}
 <div class="mac"><button class="b go" data-do="paste">Paste log</button><button class="b" data-do="add0">Add trade</button></div>${bookBad()?`<button class="mwarn" data-do="game">${bookLine()}</button>`:''}
 <div class="mfg">${F.map(k=>`<button data-fig="${k[0]}"><span>${k[0]}${k[2]||''}</span><b>${k[1]}</b></button>`).join('')}</div>
 ${sig.length?`<h2>Signals <button data-do="mAll">See all ${sig.length}</button></h2><table class="mtb">${mDense?`<thead><tr><th>${mDHead(null,null,'mine')}</th></tr></thead>`:''}<tbody>${sig.slice(0,6).map(x=>`<tr data-id="${x.id}"><td>${mRow(x,null,null,'mine')}</td></tr>`).join('')}</tbody></table>`:''}`;
 if(!mDense)mSparks(sig.slice(0,6).map(x=>x.id))}

// ---- the open item ----
function mPanel(x,b,kv,lv,c){const f=(S.cfg.favorites||[]).includes(x.id),m=mk(x),v=i=>kv[i]?.[1]??'–',cell=k=>`<div><span>${k[0]}</span><b>${k[1]}</b>${k[2]?`<small>${k[2]}</small>`:''}</div>`,side=(k,h,p,cls,l,s)=>`<div><span>${k} <b class="${cls}">${esc(Up(h))}</b></span><strong>${gc(p)}</strong><small>${kv[l]?.[2]||'– listed'}</small><small>${v(s)} sold a day</small></div>`;
 return`<div class="mhd"><button data-do="mBack" aria-label="Back">${mSvg('M15 5l-7 7 7 7',2.2)}</button><button class="mage" data-do="age">${ageHtml()}</button><button data-do="fav" data-id="${x.id}" aria-pressed="${f}" aria-label="Favourite"><span class="star">${f?'★':'☆'}</span></button></div>
 <div class="sc"><div class="it"><div class="nm"><img src="/icon/${x.id}" alt="" onerror="this.style.visibility='hidden'"><h1 class="${qc(x.id)}">${esc(x.n)}</h1></div></div>
 <div class="mq">${side('Buy on',c.buy,x.h,'hh',0,7)}${side('Sell on',c.sell,x.s??x.low,'nn',1,4)}</div>
 <p class="mnet">${m.net==null?'<span class="m">No price on one of the houses now</span>':`<span><b class="${cl(m.net)}">${m.net>0?'+':''}${g(m.net)}</b> each after the cut${m.rev?', the reverse way':''}</span>${mPill(m.mg==null?'–':pct(m.mg),cl(m.net))}`}</p>
 <p class="why w-${x.sg||'no'}">${x.sg?`<span class="sg ${x.sg}">${x.sg}${x.tgt?' '+gc(x.tgt):''}</span> `:''}${esc(x.why)}${x.qty&&!x.ck?` <span class="m">${esc(restock(x,c))}</span>`:''}</p>
 <div class="mrd" id="rd"><span class="nn">${esc(Up(c.sell))}</span> <span class="hh">${esc(Up(c.buy))}</span>${third?` <span style="color:${T3C}">${Up(thirdH())}</span>`:''}</div><div id="ch"></div>
 <div class="mp">${[2,7,14].map(d=>`<button data-days="${d}" class="${d===days?'on':''}">${d} days</button>`).join('')}<button data-do="third" class="${third?'on':''}" aria-pressed="${third}">+ ${Up(thirdH())}</button></div>
 ${kv.length>12?`<h2>Yours</h2><div class="kv">${kv.slice(12).map(cell).join('')}</div>`:''}
 <h2>Market</h2><div class="kv">${[kv[5],kv[6]].map(cell).join('')}</div><div class="kv k3">${[[ '2 h',9],['8 h',10],['24 h',11]].map(([t,i])=>`<div><span>Fee ${t}</span><b>${v(i)}</b></div>`).join('')}</div><p class="fl">Vendor pays <b>${v(8)}</b>.</p>${feeNote(x)}
 <h2>Order book <button data-do="book" data-id="${x.id}">Every price</button></h2><div class="bk">${lv(c.sell)}${lv(c.buy)}</div>${depth(x,b)}<div id="hb">${hoursBox(x)}</div><div id="hist">${histBox(x)}</div>
 <h2>More for this item</h2><div class="mab">${actBar(x)}</div></div>
 <div class="mft">${x.bag.length?`<button class="b go" data-lot="${x.bag.map(t=>t.id)}">Put on sale</button>`:''}<button class="b${x.bag.length?'':' go'}" data-do="add" data-id="${x.id}">Add trade</button></div>`}

// ---- activity, newest first, a heading for each day ----
function mTape(hd,un){const K={sold:'Sold',bought:'Bought',listed:'Listed',un:'Unsold',all:'All'},L=A.filter(e=>tv==='all'||e.kind===tv||tv==='un'&&un(e)).slice(0,150);let d='';
 $('tviews').innerHTML=`<div class="seg ms3">${Object.entries(K).map(([k,n])=>`<button data-tv="${k}" class="${k===tv?'on':''}">${n}</button>`).join('')}</div>`;
 $('tape').innerHTML=hd+(L.map(e=>{const k=dk(e.t),h=k===d?'':`<h2>${k===dk(Date.now())?'Today':dayN(k)}</h2>`;d=k;const s=e.kind==='sold';
  return h+`<div class="tp mr mrt" data-id="${e.id||''}"><img src="/icon/${e.id}" alt="" loading="lazy" onerror="this.style.visibility='hidden'"><div class="mrn">${qn(e.id,e.item)}</div><div class="mrv"><b class="${e.profit!=null?cl(e.profit):un(e)&&e.deposit?'dn':''}">${e.profit!=null?(e.profit>0?'+':'')+g(e.profit):un(e)?(e.deposit?'−'+g(e.deposit):'–'):e.kind==='bought'?'−'+g(e.total):g(e.total)}</b>${e.profit!=null&&s?'<small>profit</small>':un(e)&&e.deposit?'<small>fee lost</small>':''}</div><div class="mr2"><span><span class="${s?'up':e.kind==='bought'?'hh':e.kind==='listed'?'nn':''}">${Up(esc(e.kind))}</span> ${e.qty}${e.total?` at ${gc(e.total/e.qty)}`:''}</span><span>${hm(e.t)}</span></div></div>`}).join('')||'<p class="m mno">Nothing yet.</p>')}

// ---- windows: a table that is too wide for the screen becomes one block per line, each figure with its heading ----
function mFit(){if(!mob()||!DG.open)return;for(const t of DG.querySelectorAll('table:not(.hm):not([data-fit])')){t.dataset.fit=1;const H=[...t.querySelectorAll('thead th')].map(h=>h.textContent.trim());
  const wide=()=>{const w=t.parentElement;return t.scrollWidth>w.clientWidth+1||t.offsetWidth>w.clientWidth+1};t.classList.add('tight');if(!H.some(Boolean))t.classList.add('plain');if(!wide()&&!t.querySelector('td .b'))continue;if(!H.some(Boolean)&&!wide())continue;
  t.classList.remove('tight');t.classList.add('cards');for(const r of t.querySelectorAll('tbody tr'))[...r.children].forEach((d,i)=>{if(d.colSpan>1)return d.classList.add('full');if(H[i]&&i)d.dataset.l=H[i];if(i&&(!H[i]||d.textContent.length>44))d.classList.add('full');if(!d.textContent.trim()&&!d.children.length)d.hidden=true})}}
function mWatch(){new MutationObserver(mFit).observe(DG,{childList:true,subtree:true})}

const MOB={mTab:b=>mGo(b.dataset.t),mBack:()=>mShow(mFrom),mAll:()=>{goView('signals');mShow('grid')},mRange:b=>{mDays=+b.dataset.d;mHome()},mSort:mSortDlg,mSortBy:b=>{setSort(b.dataset.k);DG.close()},mFlt:()=>{mFlt=!mFlt;bar();body()}};
