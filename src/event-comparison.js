// Questions comparing several events can otherwise spend all recall slots on
// the single event with the most distinctive wording.
export function eventQueries(query) {
  if (!/\b(?:between|before|after|first|earlier|later|order|sequence|chronological|earliest|latest)\b/i.test(query)) return [];
  const quotes = [...query.matchAll(/(?:^|[\s,(])["'“‘]([^"'”’\n]{5,120})["'”’](?=[\s,;?.)]|$)/g)].map(m=>m[1]);
  if (quotes.length>=2) return quotes.slice(0,5);
  const start = query.replace(/^.*?\bbetween\s+/i,'').replace(/^.*?\b(?:first|earlier|later)\s*[,：:]\s*/i,'');
  const parts = start.split(/\s+(?:and|or|before|after)\s+|;\s*/i)
    .map(x=>x.trim()).filter(x=>x.split(/\s+/).length>=2);
  return parts.length>=2 && parts.length<=5 ? parts : [];
}

export function reserveEventHits(scored, facets, scoreFacet, limit) {
  if (!facets.length || limit < 4) return scored;
  const reserved = new Set();
  const slots = Math.min(2,Math.floor((limit-2)/facets.length));
  for (const facet of facets) {
    const scores=scoreFacet(facet);
    const best=scored.filter(c=>scores[c.i]>0)
      .sort((a,b)=>scores[b.i]-scores[a.i]).slice(0,slots);
    for(const candidate of best) reserved.add(candidate);
  }
  return [...scored.filter(c=>reserved.has(c)),...scored.filter(c=>!reserved.has(c))];
}
