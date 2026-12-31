// A fake AniList that answers the way the real one does: MediaListCollection
// split into one list PER STATUS, entries carrying their own status, and
// server-side truth that a write actually changes.
const IMG='data:image/svg+xml;utf8,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="360"><rect width="240" height="360" fill="#4a4260"/></svg>');
// Entry fields no list asks for.
const EXTRAS=['notes','private','repeat','priority','hiddenFromStatusLists','startedAt','completedAt','customLists','advancedScores'];
const STATUSES=['CURRENT','PLANNING','COMPLETED','PAUSED','DROPPED','REPEATING'];
function makeState(){
  const entries=new Map();          // mediaId -> {id,status,score,progress}
  for(let i=0;i<14;i++){
    entries.set(1000+i,{id:500+i,status:STATUSES[i%STATUSES.length],score:7+(i%4),progress:i%12});
  }
  return {entries, nextEntryId:900};
}
// airingAt is a real future timestamp spread across the coming week, because
// the weekly schedule is built entirely out of it — the old literal 0 put
// every show in 1970 and the schedule would have rendered empty forever.
const NOW=()=>Math.floor(Date.now()/1000);
const media=(id)=>({id,title:{userPreferred:'Anime '+(id-1000),english:'Anime '+(id-1000),romaji:'Anime '+(id-1000)},
  coverImage:{large:IMG,extraLarge:IMG,color:'#7c5cff'},averageScore:70+(id%30),format:'TV',episodes:12,
  type:'ANIME',season:'FALL',seasonYear:2023,status:'RELEASING',
  nextAiringEpisode:{airingAt:NOW()+(id%6)*86400+5400,episode:9,timeUntilAiring:6000},
  startDate:{year:2023,month:1,day:1},
  genres:['Action'],popularity:500});
const STATS=(n)=>({count:n,minutesWatched:9000,episodesWatched:140,meanScore:78,
  statuses:[{status:'CURRENT',count:4},{status:'COMPLETED',count:6},{status:'PLANNING',count:4}],
  scores:[{score:7,count:5},{score:8,count:6},{score:9,count:3}],
  genres:[{genre:'Action',count:9},{genre:'Comedy',count:4}],
  formats:[{format:'TV',count:12},{format:'MOVIE',count:2}],
  releaseYears:[{releaseYear:2023,count:8},{releaseYear:2022,count:6}]});
function handler(S, opts={}){
  return async (route)=>{
    const u=route.request().url();
    if(u.startsWith('data:')||u.includes('//localhost:'))return route.continue();
    const body=JSON.parse(route.request().postData()||'{}');
    const q=body.query||'', v=body.variables||{};
    if(opts.onRequest) opts.onRequest(q,v);
    const J=(d)=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({data:d})});
    // Browse cards ask for the status alone.
    const whole=/mediaListEntry\s*\{\s*id\b/.test(q);
    const withEntry=(id)=>{const e=S.entries.get(id);
      return {...media(id), mediaListEntry: e?(whole?{id:e.id,status:e.status,score:e.score,progress:e.progress}:{status:e.status}):null};};
    // One whole entry, read before a removal.
    if(/MediaList\(id/.test(q)){
      const e=[...S.entries.values()].find(x=>x.id===v.id);
      return J({MediaList:e?{id:e.id,...Object.fromEntries(EXTRAS.map(k=>[k,e[k]??null])),
        customLists:[{name:'Favourites',enabled:!!e.customLists?.length},{name:'Other',enabled:false}]}:null});
    }

    if(q.includes('Viewer')) return J({Viewer:{id:42,name:'me',avatar:{large:IMG,medium:IMG},
      unreadNotificationCount:0,statistics:{anime:STATS(S.entries.size)}}});

    // Profile statistics and the user-profile overlay both read User(id:).
    // opts.scoreFormat / opts.scores: an account rating on another scale.
    if(/User\s*\(/.test(q)) return J({User:{id:v.id||42,name:'me',siteUrl:'https://anilist.co/user/me',
      avatar:{large:IMG,medium:IMG},mediaListOptions:{scoreFormat:opts.scoreFormat||'POINT_10'},
      statistics:{anime:{...STATS(S.entries.size),...(opts.scores?{scores:opts.scores}:{})}},
      favourites:{anime:{pageInfo:{total:5},nodes:Array.from({length:5},(_,i)=>withEntry(1000+i))}}}});

    // Profile → Following. 13 people, so the grid has more than its first
    // ten. Followers are 4, a different count, so a test can tell them apart.
    if(q.includes('following(')) return J({
      following:{pageInfo:{total:13},following:Array.from({length:13},(_,i)=>({id:7000+i,name:'friend'+i,avatar:{medium:IMG,large:IMG}}))},
      followers:{pageInfo:{total:4},followers:Array.from({length:4},(_,i)=>({id:7100+i,name:'fan'+i,avatar:{medium:IMG,large:IMG}}))}});

    // A studio's works. Answers only when asked for main-studio works
    // server-side (isMain: true), the way the real API filters them.
    if(/Studio\s*\(/.test(q)){
      if(!/isMain:\s*true/.test(q)) return J({Studio:{media:{pageInfo:{hasNextPage:false},nodes:[],
        edges:Array.from({length:10},(_,i)=>({isMainStudio:null,node:withEntry(1000+i)}))}}});
      const pg=v.page||1;
      return J({Studio:{media:{pageInfo:{hasNextPage:pg<2},nodes:Array.from({length:8},(_,i)=>withEntry(1000+(pg-1)*8+i))}}});
    }

    if(q.includes('MediaTagCollection')) return J({MediaTagCollection:[
      {name:'Isekai',isAdult:false,isGeneralSpoiler:false},
      {name:'Time Skip',isAdult:false,isGeneralSpoiler:false},
      {name:'Male Protagonist',isAdult:false,isGeneralSpoiler:false},
      {name:'Spoilery Thing',isAdult:false,isGeneralSpoiler:true},
      {name:'Adult Thing',isAdult:true,isGeneralSpoiler:false}]});

    if(q.includes('MediaListCollection')){
      // Real AniList returns one list per status; when status: or status_in:
      // is supplied it returns only those.
      const want=v.status||null;
      const wantIn=/status_in:\s*\[([A-Z_,\s]+)\]/.exec(q);
      const allowed=wantIn?wantIn[1].split(',').map(s=>s.trim()):null;
      const byStatus={};
      for(const [mid,e] of S.entries){
        if(want && e.status!==want) continue;
        if(allowed && !allowed.includes(e.status)) continue;
        // mediaId and the dates are what the counts and All's client-side
        // sort read; AniList has them on every MediaList.
        (byStatus[e.status]=byStatus[e.status]||[]).push(
          {id:e.id,mediaId:mid,status:e.status,score:e.score,progress:e.progress,
           updatedAt:e.updatedAt||1700000000+e.id,createdAt:e.createdAt||1690000000+e.id,
           startedAt:{year:2023,month:1+(e.id%12),day:1},media:media(mid)});
      }
      const lists=Object.keys(byStatus).map(st=>({name:st,status:st,entries:byStatus[st]}));
      return J({MediaListCollection:{lists}});
    }
    if(q.includes('SaveMediaListEntry')){
      const mid=v.mediaId; const cur=S.entries.get(mid)||{id:++S.nextEntryId,status:'PLANNING',score:0,progress:0};
      if(v.status!==undefined) cur.status=v.status;
      if(v.progress!==undefined) cur.progress=v.progress;
      if(v.score!==undefined) cur.score=v.score;
      if(v.scoreRaw!==undefined) cur.score=v.scoreRaw/10;   // 0–100 on every scoring scale
      cur.updatedAt=Math.floor(Date.now()/1000);
      S.entries.set(mid,cur);
      EXTRAS.forEach(k=>{ if(v[k]!==undefined) cur[k]=v[k]; });
      // Only what was asked for, as GraphQL answers: a score sent back unasked
      // hid a bug where a friend's score became yours.
      const saved={id:cur.id,status:cur.status,progress:cur.progress};
      if(/\bscore\b/.test(q.slice(q.lastIndexOf('{')))) saved.score=cur.score;
      return J({SaveMediaListEntry:saved});
    }
    if(q.includes('DeleteMediaListEntry')){
      for(const [mid,e] of S.entries) if(e.id===v.id){ S.entries.delete(mid); break; }
      return J({DeleteMediaListEntry:{deleted:true}});
    }
    // The detail page asks for everything below the fold in one request.
    if(q.includes('characters(') && q.includes('recommendations'))
      return J({Media:{id:v.id,characters:{edges:[]},relations:{edges:[]},recommendations:{edges:[]}}});
    if(q.includes('characters(')) return J({Media:{id:v.id,characters:{edges:[]}}});
    if(q.includes('recommendations')) return J({Media:{id:v.id,relations:{edges:[]},recommendations:{edges:[]}}});
    const al=[...q.matchAll(/^\s*(\w+):\s*Page\(/gm)].map(m=>m[1]);
    if(al.length){const d={};al.forEach(a=>d[a]={pageInfo:{hasNextPage:false,total:42},
      media:Array.from({length:12},(_,i)=>withEntry(1000+i))});return J(d);}
    if(q.includes('Media(id:')) return J({Media:{...withEntry(v.id||1000),bannerImage:IMG,description:'desc',
      meanScore:80,favourites:10,duration:24,studios:{nodes:[{id:1,name:'Madhouse'}]},tags:[],trailer:null,
      source:'MANGA',countryOfOrigin:'JP',externalLinks:[],synonyms:[],endDate:{year:2024,month:3,day:1}}});
    return J({Page:{pageInfo:{hasNextPage:false,total:42},media:Array.from({length:12},(_,i)=>withEntry(1000+i))}});
  };
}
module.exports={makeState,handler,STATUSES,IMG};
