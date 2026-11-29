/**
 * 聊天语气：句末不挂中文句号。
 * 只处理发给用户的聊天文本，不改文档、文件名和工具内容。
 */
export function stripChatPeriods(text) {
  return String(text || '').replace(/。/g, '');
}

/** 用户是否明确要详细说明；没有就默认只留第一行。 */
export function wantsDetailedReply(text) {
  const raw = String(text || '').split('【最近')[0];
  return /(详细|具体|展开|步骤|汇报|报告|长一点|写长|分析|方案|列一下|清单|几条)/.test(raw);
}

/** 只保留第一行有内容的文字。 */
export function firstChatLine(text) {
  return String(text || '').split(/\n+/).map((s) => s.trim()).find(Boolean) || '';
}

/** 很短、没有任务信息、像随口接一句的话。 */
export function isShortFollowup(text) {
  const s = String(text || '').trim();
  if (!s || s.length > 12) return false;
  if (/[0-9０-９]/.test(s)) return false;
  if (/(帮|查|发|提醒|多少|怎么|为什么|哪|谁|什么时候|可以|要|做|文件|单|订单|报价|合同|改|不是|错|吗|？|\?)/.test(s)) return false;
  if (/^(你好|您好|在吗|在不在|hi|hello|ok|好的|行|嗯|嗯嗯)$/i.test(s)) return false;
  return true;
}

export function containsQuestion(text) {
  return /[？?]/.test(String(text || ''));
}
