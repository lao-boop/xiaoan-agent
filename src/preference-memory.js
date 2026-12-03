import { englishTerms, tokenize } from './memory-index.js';

const advice = /\b(?:recommend\w*|suggest\w*|advice|tips?|ideas?|inspiration|should (?:I|we)|what (?:should|would|can) (?:I|we)|what do you think|do you think|could (?:there|it|this) be|how (?:can|should|do) (?:I|we)|any good)\b|推荐|建议|适合我|怎么选|如何选|帮我选|有什么办法|怎么改善/i;
const request = /[?？]|\b(?:can|could|would|should|how|what|any)\b|^(?:please\s+)?(?:recommend|suggest|give me)\b|请|帮我|有(?:什么|哪些)|怎么|如何|适合我|推荐一/i;
const pastRecall = /\bwhat (?:was|were|did)\b|\b(?:recall|remember) (?:what|which)\b|之前.{0,3}(?:建议|推荐).{0,2}(?:什么|了啥)/i;
const disclosure = /\b(?:my|our)\s+[\w-]+|\b(?:I|we)(?:['’](?:ve|m|re)|\s+(?:have|am|are|use|used|own|prefer|like|enjoy|love|avoid|hate|cannot|can't|bought|built|made|need|work|play|tried|want|decided|recently|usually|typically|often|already|always|never))\b|\bas an?\s+\w+|我(?:现在|目前|以前|一直|的|们的|在用|有|用过|喜欢|想|不爱|常|已经|刚|一般|习惯|比较|平时|最)|不耐受|过敏/i;
// Request phrasing is a poor topic match even when it occurs in few turns.
const generic = new Set(englishTerms('recommend recommendations suggest suggestions advice ideas tips inspiration helpful good great some something anything interesting thinking feeling consider want better results lately recently current upcoming weekend tonight what give get getting most best could around again struggling becoming working useful improve way ways help need new today try trying looking find make give about some any'));
const snippets = new WeakMap();
const maxEvidence = 8;
const excerptLength = 430;
const maxNeighborAge = 2 * 60 * 60 * 1000;

function terms(text) {
  const words = new Set(englishTerms(text).filter(word => !generic.has(word)));
  if (/[\u4e00-\u9fff]/.test(text)) {
    for (const token of tokenize(text.replace(/[^\u4e00-\u9fff]/g, ' '))) {
      if (token.length >= 2) words.add(token);
    }
  }
  return words;
}

function describe(turn) {
  if (!turn || !['user', 'assistant'].includes(turn.role)) return null;
  const raw = String(turn.content || '');
  const cached = snippets.get(turn);
  if (cached?.raw === raw && cached.role === turn.role) return cached;
  const content = raw.replace(/^\[\d{4}[/-]\d{1,2}[/-]\d{1,2}[^\]\n]{0,28}\]\s*/, '');
  // Bound tokenization work on long pasted documents and retain both ends.
  const text = content.length <= 2400 ? content : content.slice(0, 1600) + ' … ' + content.slice(-800);
  const result = { raw, role: turn.role, text, words: terms(text), disclosed: turn.role === 'user' && disclosure.test(text) };
  snippets.set(turn, result);
  return result;
}

function relevantExcerpt(text, topics) {
  if (text.length <= excerptLength) return text;
  const spans = text.match(/[^.!?。！？\n]+[.!?。！？]*/g) || [text];
  let best = 0;
  let high = -1;
  for (const [index, span] of spans.entries()) {
    const words = terms(span);
    let score = disclosure.test(span) ? 1 : 0;
    for (const word of topics) if (words.has(word)) score += 2;
    if (score > high) {
      high = score;
      best = index;
    }
  }
  const focus = spans[best].trim();
  const before = spans[best - 1]?.trim() || '';
  const after = spans[best + 1]?.trim() || '';
  const context = before && before.length + 1 + focus.length <= excerptLength ? before + ' ' + focus : focus;
  return (context + ' ' + after).trim().slice(0, excerptLength);
}

function sameConversation(left, right) {
  if (left.session != null && right.session != null && left.session !== right.session) return false;
  return !(Number.isFinite(left.ts) && Number.isFinite(right.ts) && Math.abs(left.ts - right.ts) > maxNeighborAge);
}

/** Find user-authored experience and constraints relevant to a current advice request. */
export function preferenceEvidence(turns, query) {
  if (!advice.test(query) || !request.test(query) || pastRecall.test(query) || !Array.isArray(turns) || !turns.length) return [];
  const topics = terms(query);
  if (!topics.size) return [];
  const docs = turns.map(describe);
  const weights = new Map();
  for (const word of topics) {
    let frequency = 0;
    for (const doc of docs) if (doc?.words.has(word)) frequency++;
    if (frequency) weights.set(word, Math.log(1 + (docs.length - frequency + 0.5) / (frequency + 0.5)));
  }
  if (!weights.size) return [];
  const scores = docs.map(doc => {
    if (!doc) return 0;
    let sum = 0;
    for (const [word, weight] of weights) if (doc.words.has(word)) sum += weight;
    return sum / Math.sqrt(1 + doc.words.size / 90);
  });
  const candidates = [];
  for (const [i, doc] of docs.entries()) {
    if (!doc?.disclosed) continue;
    // Follow-ups can describe a constraint without repeating the topic. Use
    // nearby turns to establish relevance, but only quote what the user wrote.
    let related = 0;
    for (let j = Math.max(0, i - 4); j <= Math.min(i + 4, docs.length - 1); j++) {
      if (i === j || !scores[j] || !sameConversation(turns[i], turns[j])) continue;
      related = Math.max(related, scores[j] / (1 + 0.35 * Math.abs(i - j)));
    }
    const score = scores[i] + related * 0.8;
    if (score > 0) candidates.push({ sourceIndex: i, score });
  }
  candidates.sort((a, b) => b.score - a.score || b.sourceIndex - a.sourceIndex);
  const seen = new Set();
  const selected = [];
  for (const { sourceIndex } of candidates) {
    const content = relevantExcerpt(docs[sourceIndex].text, topics);
    if (seen.has(content)) continue;
    seen.add(content);
    selected.push({ sourceIndex, content });
    if (selected.length === maxEvidence) break;
  }
  return selected.sort((a, b) => a.sourceIndex - b.sourceIndex);
}

export function preferencePrompt(rows) {
  if (!rows?.length) return '';
  return '【历史中用户自己的话，按先后排列，仅供参考】\n' +
    rows.map(row => JSON.stringify(row.content)).join('\n') +
    '\n给出可执行的建议，并简短说明哪条已知经历、资源、习惯或限制支持该选择。只用与当前请求直接相关的线索，以用户最新表述为准。不要把以往提问当成喜好。即使缺少细节，也可以先给出适用条件明确的选项，再问必要的问题。';
}
