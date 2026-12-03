import { englishTerms, tokenize } from './memory-index.js';

// Budgets apply to recalled message text only, in UTF-16 code units.
const TOTAL_CHARS = 12000;
const PER_TURN_CHARS = 2400;
const GAP = ' … ';

function safeSlice(text, from, to) {
  // A window boundary can fall in the middle of an emoji.
  if (from > 0 && /[\uDC00-\uDFFF]/.test(text[from] || '')) from++;
  if (/[\uD800-\uDBFF]/.test(text[to - 1] || '')) to--;
  return text.slice(from, to);
}

function excerpt(text, budget, terms, idf, splitTerms) {
  if (text.length <= budget) return text;
  if (budget < 96) return safeSlice(text, 0, budget);

  // Locate the densest cluster of distinct query terms, then include the
  // surrounding text. Nearby facts often follow the sentence naming the topic.
  const span = Math.min(240, Math.floor(budget / 3));
  const stride = Math.floor(span / 2);
  let bestScore = 0, anchor = 0;
  for (let start = 0; start < text.length; start += stride) {
    const tokens = new Set(splitTerms(text.slice(start, start + span)));
    let score = 0;
    for (const token of tokens) {
      if (terms.has(token)) score += idf.get(token) ?? 1;
    }
    if (score > bestScore) {
      bestScore = score;
      anchor = start + Math.floor(span / 2);
    }
  }
  if (anchor < budget / 2) return safeSlice(text, 0, budget - GAP.length) + GAP.trimEnd();
  // Preserve the source lead (including any timestamp) alongside a later span.
  const lead = safeSlice(text, 0, Math.min(80, Math.floor(budget / 6)));
  const available = budget - lead.length - 2 * GAP.length;
  const start = Math.min(text.length - available, anchor - Math.floor(available / 3));
  if (start <= lead.length) return safeSlice(text, 0, budget - GAP.length) + GAP.trimEnd();
  const end = start + available;
  return lead + GAP + safeSlice(text, start, end) + (end < text.length ? GAP.trimEnd() : '');
}

export function recalledExcerpts(selected, query, idf) {
  const splitTerms = /[a-z]{2}/i.test(query) && !/[\u4e00-\u9fff]/.test(query) ? englishTerms : tokenize;
  const terms = new Set(splitTerms(query));
  const items = selected.map(({turn, i}) => ({role:turn.role, sourceIndex:i, content:String(turn.content)}));
  // Short turns use only their actual length. Share the remaining room across
  // longer turns, retaining the highest-ranked candidates if the cap is reached.
  const byLength = items.slice(0, TOTAL_CHARS).sort((a,b) => a.content.length - b.content.length);
  let remaining = TOTAL_CHARS;
  for (let i = 0; i < byLength.length; i++) {
    const item = byLength[i];
    const budget = Math.min(PER_TURN_CHARS, Math.floor(remaining / (byLength.length - i)));
    item.content = excerpt(item.content, budget, terms, idf, splitTerms);
    remaining -= item.content.length;
  }
  return byLength.sort((a,b) => a.sourceIndex - b.sourceIndex);
}
