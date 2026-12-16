// Builds design/visual-sandbox.html: the real tree page, with no server, no sign-in and no family data —
// a made-up family, plus a "Design simulator" panel for trying finished images on each layer of the scene.
// Run: node scripts/build-sandbox.mjs   (re-run after changing public/index.html)
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';

let html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const cut = (s) => { if (!html.includes(s)) throw new Error('not found: ' + s.slice(0, 60)); html = html.replace(s, ''); };
cut('<link rel="manifest" href="/manifest.webmanifest">\n');
cut('<link rel="icon" type="image/png" sizes="32x32" href="/icons/favicon-32.png">\n');
cut('<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">\n');
// The family's name is filled in by the server; the sandbox's made-up family is the Hales.
const TREE = { name: 'The Hale Family & Kin', short: 'Hale & Kin', family: 'Hale', named: true };
html = html.replaceAll('{{TREE_NAME}}', 'The Hale Family &amp; Kin').replaceAll('{{TREE_SHORT}}', 'Hale &amp; Kin').replace('<head>', `<head>\n<script>window.TREE=${JSON.stringify(TREE)};</script>`);
html = html.replace(/<title>[^<]*<\/title>/, '<title>The Hale Family &amp; Kin — design simulator</title>');

// A made-up family. Never real relatives in design files.
const P = (first, last, born, parentUnion, extra = {}) => ({ first, last, born, ...(parentUnion ? { parentUnion } : {}), ...extra });
const DEMO = {
  people: {
    g1: P('Josephine', 'Hale', '1921'), g2: P('Amos', 'Hale', '1918'),
    w: P('Walter', 'Hale', '1950', 'u0'), j: P('June', 'Hale', '1952'), m: P('Mae', 'Hale', '1954', 'u0', { nick: 'Sister' }),
    s: P('Sophia', 'Hale', '1975', 'uw'), o: P('Olivia', 'Hale', '1978', 'uw'), r: P('Robert', 'Hale', '1981', 'uw', { nick: 'Bobby' }),
    l: P('Lance', 'Ward', '1974'), jo: P('Jonah', 'Ward', '2001', 'us'), lu: P('Lucy', 'Ward', '2003', 'us'),
    mk: P('Marcus', 'Bell', '1977'), ib: P('Isaiah', 'Bell', '2008', 'uo'),
  },
  unions: { u0: { a: 'g2', b: 'g1' }, uw: { a: 'w', b: 'j' }, us: { a: 's', b: 'l' }, uo: { a: 'o', b: 'mk' } },
  heirlooms: { h1: { person: 'g1', title: 'Quilt from the farm', story: 'Pieced by hand the winter of 1949.' } },
};
// Heirloom paintings ride along inside the file so the sandbox works offline.
const artDir = new URL('../static/art/v2/', import.meta.url);
const ART_URLS = {};
for (const season of ['spring', 'summer', 'fall', 'winter']) for (const f of readdirSync(new URL(season + '/', artDir)).filter(f => f.endsWith('.webp')))
  ART_URLS[season + '/' + f.replace('.webp', '')] = 'data:image/webp;base64,' + readFileSync(new URL(season + '/' + f, artDir)).toString('base64');
html = html.replace('<script src="/shim.js"></script>', `<script>window.SANDBOX=true;window.DEMO_DATA=${JSON.stringify(DEMO)};window.ART_URLS=${JSON.stringify(ART_URLS)};</script>`);

const panel = String.raw`
<style>
#sbx{position:fixed;z-index:9999;right:10px;top:10px;width:min(340px,calc(100vw - 20px));max-height:calc(100vh - 20px);overflow:auto;background:rgba(255,253,246,.97);color:#2b2a22;border:1px solid #d8d0bc;border-radius:14px;box-shadow:0 10px 30px rgba(0,0,0,.25);font:13px/1.4 Inter,system-ui,sans-serif;padding:12px}
#sbx.min{width:auto;padding:6px 10px}#sbx.min .sbody{display:none}
#sbx h3{font:600 14px Inter,sans-serif;margin:0;display:flex;justify-content:space-between;align-items:center;gap:8px}
#sbx h3 button{border:1px solid #d8d0bc;background:#fff;border-radius:8px;padding:2px 8px;cursor:pointer}
#sbx label{display:block;margin:8px 0 2px;color:#6f6a58;font-size:12px}#sbx select,#sbx input[type=file]{width:100%;font:12px Inter,sans-serif}
#sbx .row{display:flex;gap:6px;margin-top:8px;flex-wrap:wrap}#sbx .row button{flex:1;border:1px solid #d8d0bc;background:#fff;border-radius:8px;padding:6px;cursor:pointer;font:12px Inter,sans-serif}
#sbx .lay{border-top:1px solid #eee4cf;padding-top:6px;margin-top:6px}#sbx .lay b{font-weight:600}#sbx .ok{color:#3f6f4f;font-weight:600}#sbx small{color:#6f6a58}
#sbxGuides{position:fixed;inset:0;z-index:9998;pointer-events:none;display:none}
#sbxGuides div{position:absolute;left:0;right:0;border-top:2px dashed rgba(220,60,60,.8);font:600 11px Inter,sans-serif;color:#c33;padding:2px 6px;background:rgba(255,255,255,.6)}
</style>
<div id="sbxGuides"><div style="top:30%">Title area ends (top 30% stays quiet)</div><div style="bottom:8%;top:auto">Oak roots sit on this line (8% up)</div></div>
<div id="sbx"><h3>Design simulator <span><button id="sbxMin">–</button></span></h3><div class="sbody">
<small>Try finished images on each layer of the real scene. Images stay in this browser only.</small>
<label>Season</label><select id="sbxSeason"><option value="">Today’s</option><option>spring</option><option>summer</option><option>fall</option><option>winter</option><option value="christmas">winter + holiday lights</option></select>
<label>Apply new images to</label><select id="sbxFor"><option value="">Every screen, day and night</option><option value="-phone">Phones only</option><option value="-desk">Computers only</option><option value="-day">Day only</option><option value="-night">Night only</option><option value="-phone-day">Phone, day</option><option value="-phone-night">Phone, night</option><option value="-desk-day">Computer, day</option><option value="-desk-night">Computer, night</option></select>
<label style="display:flex;gap:6px;align-items:center"><input type="checkbox" id="sbxHouse" checked style="width:auto"> Use the heirloom paintings (turn off to test single layers)</label>
<div id="sbxLayers"></div>
<div class="row"><button id="sbxGuide">Show guides</button><button id="sbxReplay">Replay welcome</button></div>
<div class="row"><button id="sbxSave">Download scene PNG</button><button id="sbxClear">Clear images</button></div>
<small>Day/night: the moon/sun button on the page. Phone vs computer: resize the window.</small>
</div></div>
<script>
(()=>{const $=s=>document.querySelector(s);
 const LAYERS=[['scene','Whole welcome painting, oak included'],['backdrop','Whole tree-view backdrop, no oak'],['sky','Sky (full frame)'],['mountains','Mountains (transparent)'],['hills','Hills (transparent)'],['meadow','Meadow (transparent)'],['oak','Oak, any season (transparent)'],['oak-spring','Oak, spring'],['oak-summer','Oak, summer'],['oak-fall','Oak, autumn'],['oak-winter','Oak, winter']];
 // keep images across reloads (season changes reload the page) in IndexedDB
 const db=new Promise(res=>{const r=indexedDB.open('clark-sandbox',1);r.onupgradeneeded=()=>r.result.createObjectStore('img');r.onsuccess=()=>res(r.result);r.onerror=()=>res(null);});
 const tx=async(mode,fn)=>{const d=await db;if(!d)return null;return new Promise(res=>{const t=d.transaction('img',mode),st=t.objectStore('img');const q=fn(st);t.oncomplete=()=>res(q&&q.result);t.onerror=()=>res(null);});};
 const all=async()=>{const d=await db;if(!d)return {};return new Promise(res=>{const out={},c=d.transaction('img').objectStore('img').openCursor();c.onsuccess=()=>{const k=c.result;if(k){out[k.key]=k.value;k.continue();}else res(out);};c.onerror=()=>res(out);});};
 async function apply(){const imgs=await all();const urls={};for(const k in imgs)urls[k]=URL.createObjectURL(imgs[k]);
   const house=$('#sbxHouse').checked;await Paint.useImages(house?{...ART_MAP,...urls}:urls,ART_META);await repaintScenes(true);drawList(imgs);}
 function drawList(imgs){$('#sbxLayers').innerHTML=LAYERS.map(([k,l])=>{const have=Object.keys(imgs).filter(x=>x===k||x.startsWith(k+'-')&&!(k==='oak'&&/^oak-(spring|summer|fall|winter)/.test(x)));
   return '<div class="lay"><b>'+l+'</b> '+(have.length?'<span class="ok">✓ '+have.map(h=>h.slice(k.length)||'all').join(', ')+'</span>':'<small>painted</small>')+'<input type="file" accept="image/*" data-k="'+k+'"></div>';}).join('');
   document.querySelectorAll('#sbxLayers input').forEach(i=>i.onchange=async()=>{const f=i.files[0];if(!f)return;await tx('readwrite',st=>st.put(f,i.dataset.k+$('#sbxFor').value));apply();});}
 try{const s=localStorage.getItem('clarkSeason')||'';$('#sbxSeason').value=s;}catch(e){}
 $('#sbxSeason').onchange=()=>{try{const v=$('#sbxSeason').value;v?localStorage.setItem('clarkSeason',v):localStorage.removeItem('clarkSeason');}catch(e){}location.reload();};
 $('#sbxMin').onclick=()=>$('#sbx').classList.toggle('min');
 $('#sbxGuide').onclick=()=>{const g=$('#sbxGuides');g.style.display=g.style.display==='block'?'none':'block';};
 $('#sbxReplay').onclick=()=>location.reload();
 $('#sbxClear').onclick=async()=>{await tx('readwrite',st=>st.clear());apply();};
 $('#sbxSave').onclick=()=>{const c=document.querySelector('#introScene')||document.querySelector('#backdrop');const a=document.createElement('a');a.download='scene.png';a.href=c.toDataURL('image/png');a.click();};
 $('#sbxHouse').onchange=apply;
 if(innerWidth<700)$('#sbx').classList.add('min');
 apply();
})();
</script>
`;
html = html.replace('</body>', panel + '</body>');
mkdirSync(new URL('../design/', import.meta.url), { recursive: true });
writeFileSync(new URL('../design/visual-sandbox.html', import.meta.url), html);
console.log('wrote design/visual-sandbox.html', (html.length / 1024).toFixed(0) + ' KB');
