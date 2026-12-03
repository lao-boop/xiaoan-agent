// A delivery instruction may surround a quoted message or sit before/after it.
// Accept such an envelope only when every word outside the body belongs to the
// addressing instruction. Business words, dates, other names and numbers cannot
// disappear into the envelope. More ambiguous language goes to semantic review.
const words = [
  '转告 转达 转发 通知 告诉 告知 知会 提醒 同步 转述 汇报 转交 留言 带话 捎话 传话 传达 知道 打招呼 打个招呼 提个醒',
  '发 传 转 捎 留 带 报 讲 说 提 喊 吱 贴 丢 放 送 投递 推送 发布 刊登 招呼 递 转过去 发过去 带过去 说过去',
  '给 向 跟 和 与 对 到 往 朝 进 在 把 将 让 替 为 帮 从 用 按 按照 照 照着 拜托 麻烦 烦请 劳驾 劳烦 请 帮忙 帮我 帮个忙 辛苦',
  '我 你 咱 咱们 这 那 这个 那个 这边 那边 这里 那里 这个事 这件事 这事 这边的事 大家 各位 全体 所有 所有人 对方 同事 成员 人员 个人 本人 他们 他 她',
  '群聊 QQ群 群号 QQ号 号码 群里 群内 里 内 QQ 私聊 私信 单聊 单独 直接 现在 立即 马上 赶紧 及时 先 顺手 顺便 记得 就 就行 就好 就可以 就成 就得 只 仅 只要 还 都 得 要 需要 想 想让 希望 可以 能 能不能 能否 帮着',
  '消息 信息 内容 文字 正文 原文 原句 原话 口信 信儿 字条 通知 叮嘱 提示 话术 事情 话 信 事 招呼 一下 一下子 一声 声 一句 句 几句 一段 段 一条 条 一个 个 一份 份 两句 几句话 一句话 句话 一遍 次',
  '下面 下边 下头 下列 以下 上面 上边 上头 上述 以上 前面 后面 刚才 这条 那条 这句 那句 这段 那段 如下 是 为 写着 写的是 说的是 就是 记作 原封不动 一字不改 原样 照发 照说 原字 原样发',
  '的 地 下 过去 过来 出去 上 去 着 好 好了 吗 呢 哈 呀 啊 哦 吧 呐 呗 啦 喔 哟 一下哈',
].join(' ').split(/\s+/);
const vocabulary = new Set(words.map(w => w.toLowerCase()));
const pieces = [...vocabulary].sort((a,b) => b.length - a.length);
const sendWord = /告诉|通知|知会|告知|同步|提醒|口信|[发转留捎传递讲说喊吱报]|打个招呼|带(?:个|句|一|两)?话|提(?:个醒|一下)|让.{0,20}知道|群.{0,8}[放贴丢]/u;
const messageLabel = /(?:原话|原文|正文|内容|话术|消息|下面这句|上面这段|以下|如下)/u;
const punctuation = /[\s\p{P}]/gu;
const split = /(?:[，,。！？!?；;：:\n]|[—–]{1,2})+/gu;
const delimiters = [['“','”'],['「','」'],['『','』'],['"','"']];

function isInstruction(raw, matches) {
  let compact = raw.replace(punctuation, '').toLowerCase();
  if (!compact) return {addressed:false, cues:false};
  let addressed = false;
  for (const alias of matches) {
    const form = alias.replace(punctuation, '').toLowerCase();
    if (form && compact.includes(form)) {
      compact = compact.replaceAll(form, '');
      addressed = true;
    }
  }
  const cue = sendWord.test(compact) || messageLabel.test(compact);
  let at = 0;
  while (at < compact.length) {
    const token = pieces.find(w => compact.startsWith(w, at));
    if (!token) return null;
    at += token.length;
  }
  return {addressed, cues:cue};
}

export function readQQRelaySpan(text, candidate, unsafeBody) {
  const {target, matches} = candidate;
  function choose(start, end, quoted) {
    const before = text.slice(0, start);
    const after = text.slice(end);
    const left = isInstruction(before, matches);
    const right = isInstruction(after, matches);
    if (!left || !right || !(left.addressed || right.addressed) || !sendWord.test(before + ' ' + after)) return null;
    if (before.replace(punctuation, '') && !left.cues && !left.addressed) return null;
    if (after.replace(punctuation, '') && !right.cues && !right.addressed) return null;
    if (target.kind === 'friend' && /群号|群聊|群里|群内|的同事|里的大家/.test(before + ' ' + after)) return null;
    const body = text.slice(start, end).trim();
    if (!body || (!quoted && unsafeBody(body))) return null;
    return {target, body};
  }

  for (const [open, close] of delimiters) {
    const start = text.indexOf(open);
    const end = text.lastIndexOf(close);
    if (start >= 0 && end > start + 1) {
      const result = choose(start + 1, end, true);
      if (result) return result;
    }
  }

  const breaks = [...text.matchAll(split)].filter(({index, 0:mark}) =>
    !(/^[:：]$/.test(mark) && /\d/.test(text[index - 1] || '') && /\d/.test(text[index + 1] || '')));
  if (!breaks.length || breaks.length > 80) return null;
  const starts = [0, ...breaks.map(m => m.index + m[0].length)].reverse()
    .filter(i => isInstruction(text.slice(0,i), matches));
  const ends = breaks.filter(m => isInstruction(text.slice(m.index), matches) && text.slice(m.index).replace(punctuation, ''))
    .map(m => /[。！？!?]/.test(m[0][0]) ? m.index + 1 : m.index);
  ends.push(text.length);
  for (const start of starts) {
    for (const end of ends) {
      if (end <= start) continue;
      const result = choose(start, end, false);
      if (result) return result;
    }
  }
  return null;
}
