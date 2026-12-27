// Exports the app read from the game's folder by itself (saved-file.js): says what came in, and asks once which profile a
// new character belongs to. Loaded after desk-more.js, whose helpers it uses. Pasting works as before.
let FI=null,fiAt,fiAsked='';
const entries=n=>`${n} new log ${n===1?'entry':'entries'}`;
const fileHtml=()=>{const f=FI;if(!f||f.state==='off')return'';const l=f.last;return'<h3>Export to file</h3>'+(f.state==='nogame'?'<p class="m">The game was not found on the computer this app runs on, so exports have to be pasted. If it is there, put its folder in config.json as "gameFolder".</p>'
 :f.state==='nofile'?'<p class="m">The game was found. Once the addon has saved something, it is read here by itself: press <b>Export to file</b> in game, then Enter.</p>'
 :`<p>Read by itself: press <b>Export to file</b> in game, then Enter. Nothing to copy or paste.</p>${f.problem?`<p class="dn">${esc(f.problem)}</p>`:''}${l?`<p class="m">Last read: the export of ${when(l.saved)}, ${entries(l.fresh)}${l.prices?`, ${l.prices} prices`:''}.</p>`:''}`)+(f.needs?.length?'<button class="b go" data-do="fileWho">Choose a profile for the new characters</button>':'')};
const pasteOnly=pasteDlg;
pasteDlg=function(){pasteOnly();if($('pm'))$('pm').insertAdjacentHTML('afterend',`<div id="fi">${fileHtml()}</div>`)};
async function fileWho(){const n=FI?.needs||[];if(!n.length)return;await profs();dlg('Export from the game',`<p><b>New character${n.length>1?'s':''}.</b> Which profile do they belong to? You are asked once, and the export is added right after.</p><div class="fm">${n.map(c=>`<label>${esc(c)}<select data-who="${esc(c)}">${opt([['','Choose…'],...PF.profiles.map(p=>[p.id,p.name])],'')}</select></label>`).join('')}</div><button class="b go" data-do="fileAssign">Add</button><p id="de" role="alert"></p>`)}
Object.assign(DO,{paste:()=>pasteDlg(),fileWho,fileAssign:async()=>{const s=[...DG.querySelectorAll('[data-who]')];if(s.some(x=>!x.value))throw new Error('Choose a profile for each character.');await raw('/profiles/assign',Object.fromEntries(s.map(x=>[x.dataset.who,x.value])));DG.close();toast('Adding the export…')}});
async function fileTick(){try{const r=await fetch('/profiles/savedfile');if(r.ok){FI=await r.json();const n=(FI.needs||[]).join(),at=FI.last?.at||0;
  if($('fi'))$('fi').innerHTML=fileHtml();
  if(fiAt!==undefined&&at>fiAt){await load();if($('pg'))$('pg').innerHTML=bookHtml();toast(FI.problem||`Export read from the game: ${FI.last.fresh?entries(FI.last.fresh):'nothing new in the log'}${FI.last.prices?`, ${FI.last.prices} prices`:''}.`)}
  fiAt=at;if(n&&n!==fiAsked&&!DG.open){fiAsked=n;await fileWho()}else if(!n)fiAsked=''}}catch{/* the app is starting again */}setTimeout(fileTick,5e3)}
fileTick();
