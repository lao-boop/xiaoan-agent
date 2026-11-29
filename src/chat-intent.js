/**
 * 意图不明检测：只拦明显的乱码/无意义拼字/重复刷屏。
 * 正常短句（你好、在吗、多少钱）和业务句子不拦。
 */
const COMMON = /^(hi|hello|hey|ok|okay|thanks|thankyou|test|good|yes|no|你好|您好|在吗|在不在|好的|行|嗯|嗯嗯|哈哈|哈哈哈|谢谢|多谢|收到)$/i;
const TECH = /^(html|css|js|json|api|url|http|https|ppt|pptx|word|excel|pdf|vin|oem|suv|mpv|abs|esp|ai)$/i;

export function isUnintelligible(text) {
  const raw = String(text || '').trim();
  if (!raw) return false;
  const compact = raw.replace(/[\s\p{P}\p{S}]/gu, '');
  if (!compact) return true; // 只有标点/符号

  if (COMMON.test(compact)) return false;
  // 对方是在问“这是什么意思”，不是乱码，交给模型解释
  if (/(啥意思|什么意思|是啥|是什么意思|怎么读|为什么)/.test(raw)) return false;

  if (/(阿巴|咕噜|哔哩吧啦|bibilabu|blabu|bibibi|乱码|外星语)/i.test(raw)) return true;

  // 同一段 2~6 字重复三次以上：我的我的我的
  if (/(.{2,6})\1{2,}/u.test(compact)) return true;

  // 纯拉丁字母且不是常见词：bibilabu / asdfgh
  if (/^[a-z]+$/i.test(compact)) {
    if (compact.length >= 6) return true;
  }

  // 混在中文里的无元音缩写：hsjsj、bcdfg
  for (const token of raw.match(/[a-z]+/gi) || []) {
    if (token.length >= 4 && !/[aeiouy]/i.test(token) && !TECH.test(token)) return true;
  }

  return false;
}
