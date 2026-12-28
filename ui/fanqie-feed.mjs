import { feedback, prepare, profile, tagsOf } from "./fanqie-engine.mjs";
import { shouldFetch } from "./fanqie-pool.mjs";

const online = () => globalThis.navigator?.onLine !== false;
const day = 86400000;
export function createFanqieFeed({ request, library, store, active, warn, now = Date.now }) {
  const owner = crypto.randomUUID();
  const send = (op, data={}) => store({op,owner,...data});
  const pending = new Set(), reasons = new Map(), queue = new Map();
  let state = {signals:[],rules:[],history:[],reading:[]};
  let serial = Promise.resolve(), timer, pool, loading, refreshAt=0, lastMode;
  const retry = {feed:{at:0, failures:0}, premium:{at:0, failures:0}};
  const withLock = fn => {
    const work = serial.then(fn);
    serial = work.catch(()=>{});
    return work;
  };
  async function sync() {
    state = await send("snapshot");
    return state;
  }
  const signal = ref => state.signals.find(row => row.ref===ref);
  function books() {
    const reading = new Map(state.reading.map(row=>[row.ref,row]));
    return library().map(book=>({...book,...reading.get(book.ref)}));
  }
  function omitted() {
    return new Set([...(state.reserved || []),...pending,...queue.keys(),...state.history.filter(r=>r.until>now()).map(r=>r.ref)]);
  }
  function model(mode) {
    return prepare({rows:pool||[],signals:state.signals,books:books(),seen:omitted(),
      rules:state.rules,now:now(),premium:mode==="premium"});
  }
  function fetchPool(mode,cacheOnly=false) {
    if (loading) return loading;
    const list = books(), user = profile(state.signals,list,now(),state.rules);
    const topics = [...new Set([...state.signals,...list].map(r=>r.category))]
      .filter(name=>name && user.topic(name).weight>1)
      .sort((a,b)=>user.topic(b).weight-user.topic(a).weight).slice(0,5);
    const backoff = retry[mode];
    const more = !cacheOnly && refreshAt>now();
    const excluded = [...new Set([...user.excluded,...state.history.filter(r=>r.until>now()).map(r=>r.ref)])];
    const previous = pool && new Set(pool.map(r=>r.ref));
    function defer() {
      backoff.at=now()+[60000,300000,1800000][Math.min(2,backoff.failures++)];
    }
    loading = request({topics,more,cacheOnly,premium:mode==="premium",excluded}).then(data=>{
      pool = data.rows;
      refreshAt = Number(data.refreshAt)||now()+6*3600000;
      if (!cacheOnly) {
        if (!model(mode).size || refreshAt<=now() || !pool.some(r=>!previous?.has(r.ref))) defer();
        else { backoff.at=now()+15000; backoff.failures=0; }
      }
    }).catch(error=>{
      if (!cacheOnly) defer();
      throw error;
    }).finally(()=>{loading=null;});
    return loading;
  }
  function replenish(mode,manual=false) {
    if (loading) return loading;
    if (!active() || !pool) return;
    const available=model(mode).available();
    if (shouldFetch({visible:true,online:online(),pending:false,now:now(),
        retryAt:manual?0:retry[mode].at,nextSync:refreshAt,available,manual}))
      return fetchPool(mode);
  }
  async function next(isCurrent,mode="feed",manual=false) {
    await flush();
    await withLock(sync);
    if (!isCurrent()) return;
    if (!pool) await fetchPool(mode,true);
    if (!isCurrent()) return;
    let rank=model(mode);
    if (!rank.size && !online()) throw new Error("网络不可用，暂无更多本地候选。");
    if (!rank.size && active() && (manual || !retry[mode].failures || retry[mode].at<=now())) {
      await fetchPool(mode);
      if (!isCurrent()) return;
      rank=model(mode);
    }
    lastMode=mode;
    // Reserve only a batch that can be attached to this view. Another window can win a race.
    const conflicts = new Set();
    for (let attempt=0;attempt<3;attempt++) {
      const rows = rank.draw({recent:state.history.slice(0,24).reverse(),used:conflicts,reasons});
      if (!rows.length) break;
      const refs=rows.map(row=>row.ref);
      const {unavailable}=await send("reserve",{refs});
      if (!isCurrent()) {
        if (!unavailable.length) await send("release",{refs});
        return;
      }
      if (!unavailable.length) {
        refs.forEach(ref=>pending.add(ref));
        return {rows};
      }
      unavailable.forEach(ref=>conflicts.add(ref));
    }
    return {rows:[]};
  }

  function flush() {
    clearTimeout(timer);
    if (!queue.size) return serial;
    const rows=[...queue.values()];
    queue.clear();
    return withLock(async()=>{
      try { await send("seen",{rows}); }
      catch(error) {
        for(const row of rows) queue.set(row.ref,row);
        warn(error.message);
      }
    });
  }
  function seen(row) {
    if (!row || !pending.delete(row.ref)) return;
    const data={ref:row.ref,category:row.category,at:now(),until:now()+90*day};
    queue.set(row.ref,data);
    state.history.unshift(data);
    clearTimeout(timer);
    timer=setTimeout(flush,100);
  }
  function release(rows) {
    flush();
    const refs = rows ? rows.map(r=>r.ref).filter(ref=>pending.has(ref)) : [...pending];
    if (rows) for (const row of rows) reasons.delete(row.ref);
    else reasons.clear();
    for (const ref of refs) pending.delete(ref);
    if (!refs.length) return;
    return withLock(()=>send("release",{refs})).catch(e=>warn(e.message));
  }
  function record(book,action) {
    seen(book);
    flush();
    return withLock(async()=>{
      await sync();
      const before=signal(book.ref);
      const list=feedback(state.signals,book,action,now());
      if (list===state.signals) return;
      const row=action ? {...list[0],event:crypto.randomUUID()} : {ref:book.ref};
      await send("signals",{row,remove:!action});
      if (action) list[0]=row;
      state.signals=list;
      if (action==="hide") return () => withLock(async()=>{
        await send("signals",{row:before||{ref:book.ref},remove:!before,expected:row.event});
        state.signals=state.signals.filter(s=>s.ref!==book.ref);
        if (before) state.signals.unshift(before);
      });
    });
  }
  async function rule(kind,name,remove=false) {
    return withLock(async()=>{
      const row={kind,name,event:crypto.randomUUID(),at:now()};
      if (kind==="category") row.until=row.at+30*day;
      await send("rules",{row,remove});
      state.rules=state.rules.filter(r=>r.kind!==kind||r.name!==name);
      if (!remove) state.rules.unshift(row);
    });
  }
  function reading(book,index,total) {
    const row={ref:book.ref,category:book.category,tags:tagsOf(book),index,total};
    return withLock(()=>send("reading",{row})).catch(error=>warn(error.message));
  }
  return {
    next,seen,flush,release,record,rule,reading,
    liked:ref=>signal(ref)?.action==="like",
    reason:ref=>reasons.get(ref)||"换个口味",
    replenish:manual=>lastMode && replenish(lastMode,manual),
    due:()=>now()>=refreshAt,
    preferences:()=>withLock(sync),
  };
}
