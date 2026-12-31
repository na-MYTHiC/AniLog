// A write used to mark EVERY cached key stale. The next browse then fires a
// background refresh per key, saturates the 4-slot gate and trips AniList's
// rate limiter — the app appears to stop loading. Measure the blast radius.
const { chromium } = require('playwright');
let fails=0;
const check=(n,ok,d)=>{ if(!ok) fails++; console.log(`  ${ok?'ok  ':'FAIL'}  ${n}${d!==undefined?'  '+d:''}`); };
const mk=(c)=>'data:image/svg+xml;utf8,'+encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="120" height="180"><rect width="120" height="180" fill="${c}"/></svg>`);
const IMG=mk('#3a3550');
const media=(i)=>({id:1000+i,title:{userPreferred:'Anime '+i},coverImage:{large:IMG,extraLarge:IMG,color:'#7c5cff'},
  averageScore:80,format:'TV',episodes:12,type:'ANIME',season:'FALL',seasonYear:2023,status:'RELEASING',
  nextAiringEpisode:{episode:9,timeUntilAiring:6000},mediaListEntry:null,startDate:{year:2023,month:1},genres:['Action'],popularity:100});
const MEDIA=Array.from({length:12},(_,i)=>media(i));
(async()=>{
  const b=await chromium.launch({executablePath:'/opt/pw-browsers/chromium'});
  const page=await b.newPage({viewport:{width:412,height:915}});
  await page.addInitScript(()=>localStorage.setItem('anilog-prefs',
    JSON.stringify({theme:'dark',themeId:'iris',accessToken:'TOK'})));
  await page.route('**/*',async r=>{const u=r.request().url();
    if(u.startsWith('data:')||u.includes('//localhost:'))return r.continue();
    const q=JSON.parse(r.request().postData()||'{}').query||'';
    const J=d=>r.fulfill({status:200,contentType:'application/json',body:JSON.stringify({data:d})});
    if(q.includes('SaveMediaListEntry'))return J({SaveMediaListEntry:{id:7,progress:0,status:'PLANNING',score:0}});
    if(q.includes('Viewer'))return J({Viewer:{id:42,name:'me',avatar:{large:IMG},unreadNotificationCount:0,statistics:{anime:{count:3,minutesWatched:1,episodesWatched:1}}}});
    if(q.includes('MediaListCollection'))return J({MediaListCollection:{lists:[{entries:MEDIA.slice(0,3).map((m,i)=>({id:i,status:'CURRENT',score:8,progress:3,media:m}))}]}});
    const al=[...q.matchAll(/^\s*(\w+):\s*Page\(/gm)].map(m=>m[1]);
    if(al.length){const d={};al.forEach(a=>d[a]={pageInfo:{hasNextPage:false},media:MEDIA});return J(d);}
    return J({Page:{pageInfo:{hasNextPage:false},media:MEDIA}});});
  await page.goto((process.env.ANILOG_BASE||'http://localhost:8099')+'/index.html',{waitUntil:'load'});
  await page.waitForTimeout(1800);
  // Build a realistic cache: browse everything, open a bunch of detail pages.
  for (const t of ['search','seasonal','social','profile','home']) {
    await page.evaluate(tt=>switchTab(tt),t); await page.waitForTimeout(1000); }
  for (let i=0;i<12;i++){ await page.evaluate(id=>openMedia(id),1000+i); await page.waitForTimeout(220); }
  await page.evaluate(()=>{const o=document.getElementById('detail-overlay'); o.classList.remove('visible');});
  await page.waitForTimeout(1500);

  const before = await page.evaluate(()=>Object.keys(cache).length);
  await page.evaluate(async()=>{
    await mutateList(`mutation ($mediaId: Int, $status: MediaListStatus) {
      SaveMediaListEntry(mediaId: $mediaId, status: $status) { id status progress score }
    }`, {mediaId:1005, status:'PLANNING'});
  });
  await page.waitForTimeout(800);
  const after = await page.evaluate(()=>Object.keys(cache).length);

  // Only the user's own lists may be due after a write: they are what changed.
  const due = await page.evaluate(()=>[...cacheExpires].filter(([k,v])=>v<=Date.now()).map(([k])=>k));
  const lists = due.filter(k=>k.includes('MediaListCollection'));
  check('browsing filled the cache', before>=20, `${before} keys`);
  check('a write drops nothing that was cached', after>=before, `${before} -> ${after}`);
  check('the lists are due for a refresh', lists.length>0, `${lists.length}`);
  check('nothing else is', due.length===lists.length,
    due.filter(k=>!lists.includes(k)).map(k=>k.replace(/\s+/g,' ').slice(0,60)).join(' | '));
  console.log(fails?`\n${fails} FAILURE(S)`:'\nALL PASS');
  await b.close(); process.exit(fails?1:0);
})();
