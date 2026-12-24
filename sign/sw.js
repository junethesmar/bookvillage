/* 한 번 연 뒤에는 인터넷 없이도 열리도록 화면 파일만 보관한다. 명단·서명·PDF는 다루지 않는다. */
const C='tablet-sign-v10', CORE=['./','lib/pdf.min.mjs','lib/pdf.worker.min.mjs','lib/pdf-lib.min.js','lib/qrcode.mjs','icon.png','app.webmanifest','pen.webp',...['Regular','SemiBold','Bold'].map(w=>`fonts/Pretendard-${w}.subset.woff2`)];
self.addEventListener('install',e=>e.waitUntil(caches.open(C).then(c=>c.addAll(CORE.map(u=>new Request(u,{cache:'reload'})))).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(n=>n.startsWith('tablet-sign-')&&n!==C).map(n=>caches.delete(n)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{
 const r=e.request;if(r.method!=='GET'||!r.url.startsWith(self.registration.scope))return;
 if(r.mode==='navigate'){
  /* 화면은 새 것을 먼저 받고, 4초 안에 안 오면 보관해 둔 것을 연다 */
  const net=fetch(r.url,{cache:'no-cache'}).then(async x=>{if(x.ok)await (await caches.open(C)).put('./',x.clone());return x});
  const late=new Promise(ok=>setTimeout(ok,4000)).then(()=>caches.match('./'));
  e.respondWith(Promise.race([net.catch(()=>caches.match('./')),late]).then(x=>x||net));e.waitUntil(net.catch(()=>{}));return}
 e.respondWith(caches.match(r).then(h=>h||fetch(r).then(async x=>{if(x.ok)await (await caches.open(C)).put(r,x.clone());return x})));
});
