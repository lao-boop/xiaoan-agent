/**
 * 本地向量检索（稀疏向量 / TF-IDF）。
 * 不依赖模型下载：用中文单字、二元组、三元组与英文词做特征。
 */
const STOP = new Set(['的', '了', '是', '在', '我', '你', '他', '她', '它', '我们', '你们', '他们', '这', '那', '一个', '一下', '什么', '怎么', '就是', '还是', '然后', '因为', '所以', '但是', '可以', '没有']);

// Common English function words otherwise dominate long, conversational questions.
const englishStop = new Set(('a an the and or of for from in on at to with by as i me my mine we our you your it its ' +
  'he she his her they them their was were is are be been being do did does have had has am will would can could ' +
  'should may might this that these those what when where how which who whom why there any some all so than then ' +
  'please tell know remember many much about mentioned previous previously said').split(' '));

export function englishTerms(text) {
  const words = String(text).toLowerCase().match(/[a-z0-9]+/g) || [];
  const terms = [];
  for (let word of words) {
    if (englishStop.has(word) || word.length === 1 && !/\d/.test(word)) continue;
    // Keep identifiers and inflectional stems consistent between input and query.
    if (/^[a-z]+$/.test(word) && word.length > 4) {
      if (/ies$/.test(word)) word = word.slice(0,-3) + 'y';
      else if (/(?:ches|shes|xes)$/.test(word)) word = word.slice(0,-2);
      else if (/ing$/.test(word) && word.length > 5) word = word.slice(0,-3).replace(/([b-df-hj-np-tv-z])\1$/, '$1');
      else if (/ed$/.test(word) && word.length > 5) word = word.slice(0,-2).replace(/([b-df-hj-np-tv-z])\1$/, '$1');
      else if (/s$/.test(word) && !/(?:ss|us|is)$/.test(word)) word = word.slice(0,-1);
    }
    terms.push(word);
  }
  return terms;
}

export function buildEnglishIndex(turns) {
  const docs = turns.map(t => {
    const words = englishTerms(t?.content || '');
    const counts = new Map();
    for (const word of words) counts.set(word, (counts.get(word) || 0) + 1);
    return {counts,length:words.length};
  });
  const df = new Map();
  for (const doc of docs) {
    for (const word of doc.counts.keys()) df.set(word,(df.get(word) || 0) + 1);
  }
  const averageLength = docs.reduce((sum,doc) => sum + doc.length,0) / docs.length || 1;
  const idf = new Map();
  for (const [term,count] of df) idf.set(term, Math.log(1 + (docs.length - count + 0.5) / (count + 0.5)));
  return {docs,idf,averageLength};
}

// BM25 uses document frequency and length rather than rewarding any substring
// match (e.g. "me" inside "time"). Rank the message carrying the requested role.
export function englishScores(index, turns, query) {
  const {docs,idf,averageLength} = index;
  const terms = [...new Set(englishTerms(query))].filter(term => idf.has(term));
  const weights = terms.map(term => idf.get(term));
  const scores = docs.map(doc => {
    const norm = 1.2 * (0.35 + 0.65 * doc.length / averageLength);
    let score = 0;
    for (let i=0; i<terms.length; i++) {
      const freq = doc.counts.get(terms[i]) || 0;
      score += weights[i] * (2.2 * freq) / (freq + norm);
    }
    return score;
  });
  // A terse answer can refer back to a topic named in the adjacent turn.
  const asksAssistant = /\byou\s+(?:(?:had|have|once|previously|originally|first)\s+)*(?:gave|said|suggest|recommend|provide|mention|list|tell|told|call|nam|creat|writ|wrot|advis|explain|describ)|\b(?:your|you['’]?(?:d|ve))\s+(?:previous|suggestion|recommendation|advice|answer)/i.test(query);
  const asksUser = !asksAssistant && /\b(i|my|mine|me|we|our)\b/i.test(query);
  return scores.map((score,i) => {
    const role = turns[i]?.role;
    const partner = role === 'assistant' ? i-1 : i+1;
    const nearby = turns[partner] && turns[partner].role !== role ? scores[partner] || 0 : 0;
    const roleWeight = asksAssistant && role === 'assistant' || asksUser && role === 'user' ? 1.35 : 1;
    return roleWeight * (score + 0.18 * nearby);
  });
}

export function tokenize(text) {
  const s = String(text || '').toLowerCase();
  const tokens = [];
  const latin = s.match(/[a-z0-9]{2,}/g) || [];
  for (const w of latin) tokens.push(w);
  const han = s.replace(/[^\u4e00-\u9fa5]/g, '');
  // 单字也参与 IDF 加权，使短物品名在口语改写后仍有匹配机会。
  for (const ch of han) tokens.push(ch);
  for (let i = 0; i < han.length - 1; i++) tokens.push(han.slice(i, i + 2));
  for (let i = 0; i < han.length - 2; i++) tokens.push(han.slice(i, i + 3));
  return tokens.filter((t) => t && !STOP.has(t));
}

export function buildIndex(turns) {
  const docs = turns.map((t) => tokenize(t?.content || ''));
  const df = new Map();
  for (const d of docs) {
    for (const tk of new Set(d)) df.set(tk, (df.get(tk) || 0) + 1);
  }
  const count = docs.length || 1;
  const idf = new Map();
  for (const [tk, c] of df) idf.set(tk, Math.log((count + 1) / (c + 0.5)) + 1);
  const vectors = docs.map((d) => {
    const tf = new Map();
    for (const tk of d) tf.set(tk, (tf.get(tk) || 0) + 1);
    const vec = new Map();
    let norm = 0;
    for (const [tk, c] of tf) {
      const w = (1 + Math.log(c)) * (idf.get(tk) || 1);
      vec.set(tk, w);
      norm += w * w;
    }
    norm = Math.sqrt(norm) || 1;
    for (const [tk, w] of vec) vec.set(tk, w / norm);
    return vec;
  });
  return { idf, vectors, n: docs.length };
}

/** 返回每一轮的余弦相似度（0~1）。 */
export function vectorScores(index, query) {
  const q = tokenize(query);
  const tf = new Map();
  for (const tk of q) tf.set(tk, (tf.get(tk) || 0) + 1);
  const vec = new Map();
  let norm = 0;
  for (const [tk, c] of tf) {
    const w = (1 + Math.log(c)) * (index.idf.get(tk) || 1);
    vec.set(tk, w);
    norm += w * w;
  }
  norm = Math.sqrt(norm) || 1;
  const scores = new Array(index.n).fill(0);
  for (const [tk, w] of vec) {
    const qw = w / norm;
    for (let i = 0; i < index.n; i++) {
      const dw = index.vectors[i].get(tk);
      if (dw) scores[i] += qw * dw;
    }
  }
  return scores;
}
