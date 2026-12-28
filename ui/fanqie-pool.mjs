// These are platform-independent policy functions, not a second persistence layer.
// Upper bound on the number of usable books over five pages. Input already filtered by
// validity, rating, ownership, decisions, seen IDs and outstanding reservations.
export function capacity(rows, user) {
  const groups = new Map(), authors = new Map(), ids = new Set();
  for(const r of rows) {
    if (ids.has(r.ref)) continue;
    ids.add(r.ref);
    const cat=r.category||"";
    groups.set(cat,(groups.get(cat)||0)+1);
    const author=r.author || r.ref;
    authors.set(author,(authors.get(author)||0)+1);
  }
  let normal=0, low=0, veryLow=0;
  for(const [cat,n] of groups){
    const limit=Math.min(cat ? 10 : 5,n);
    const {deficit}=user.topic(cat);
    if (deficit>=2.5) veryLow+=limit;
    else if (deficit>=.75) low+=limit;
    else normal+=limit;
  }
  const authorLimit=[...authors.values()].reduce((s,n)=>s+Math.min(n,5),0);
  return Math.min(60, authorLimit, normal+Math.min(25,low+Math.min(10,veryLow)));
}

export function shouldFetch({visible, online, pending, now, retryAt=0, nextSync, available, short, manual}) {
  return Boolean(visible && online && !pending && now >= retryAt &&
    (manual || short || now >= nextSync || available < 60));
}
