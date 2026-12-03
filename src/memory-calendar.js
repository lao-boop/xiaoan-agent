const DAY = 86400000;
const temporalQuestion = /\b(?:when|how long|how old|what (?:date|time|day|order)|how many (?:days|weeks|months|years|hours)|earliest|latest|recently|first|before|after|since|ago|between|chronological)\b|多久|多长时间|几天|几周|几个月|几年|哪天|哪一天|哪年|何时|什么时候|几点|最早|最晚|先后|哪个先|相隔|时隔|顺序|距今|至今/i;
const calendarReference = /\b(?:the order of|last (?:week|month|year|weekend)|past weekend|on .{1,24} day|january|february|march|april|in may|may \d{1,2}|june|july|august|september|october|november|december|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b|(?:上|这|那)(?:周|星期|个月|个周末)|去年|上月|前天|昨天/i;

// Read a wall-clock date from the chat adapter or a dated imported message.
// Parse its components explicitly so the process locale does not reinterpret it.
function wallClock(value) {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value : null;
  if (typeof value === 'number') return wallClock(new Date(value));
  if (typeof value !== 'string') return null;
  const m = /^(\d{4})[-/](\d\d?)[-/](\d\d?)(?: \(\w{3}\))?(?:[ T](\d\d?):(\d\d)(?::(\d\d))?)?$/.exec(value);
  if (!m) return null;
  const [year,month,day,hour,minute,second] = m.slice(1).map(v=>Number(v || 0));
  const result = new Date(year,month-1,day,hour,minute,second);
  return result.getFullYear()===year && result.getMonth()===month-1 && result.getDate()===day &&
    result.getHours()===hour && result.getMinutes()===minute && result.getSeconds()===second ? result : null;
}

export const conversationClock = value => wallClock(value) ?? new Date();
const pad = n => String(n).padStart(2,'0');
const dayText = d => `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
const dayIndex = d => Date.UTC(d.getFullYear(),d.getMonth(),d.getDate())/DAY;

export function datedMemory(question, now, context, history=[]) {
  const result={turns:context.turns, recalled:context.recalled, guide:''};
  if (!temporalQuestion.test(question) && !calendarReference.test(question)) return result;
  const offsets = new Map();
  function annotate(turn, idx) {
    const sourceTurn=history[idx];
    const rawTime=sourceTurn?.ts;
    const sourceDate=Number.isFinite(rawTime) && rawTime>1e11 ? wallClock(rawTime) : null;
    const stamp = /^\[([^\]]{10,40})\]\s*/.exec(turn.content);
    const importedDate = stamp && wallClock(stamp[1]);
    const originalStamp = !sourceDate && !importedDate && /^\[([^\]]{10,40})\]/.exec(sourceTurn?.content || '');
    const d = sourceDate || importedDate || (originalStamp && wallClock(originalStamp[1]));
    if (!d) return turn;
    const date = dayText(d);
    offsets.set(date, dayIndex(now)-dayIndex(d));
    if (importedDate && dayText(importedDate)===date) return turn;
    return {...turn,content:`[${date} ${pad(d.getHours())}:${pad(d.getMinutes())}] ${turn.content}`};
  }
  result.recalled=context.recalled?.map(t=>annotate(t,t.sourceIndex));
  result.turns=context.turns.map((t,i)=>annotate(t,history.length-context.turns.length+i));
  if (offsets.size) {
    const distances=[...offsets].sort(([a],[b])=>a.localeCompare(b)).map(([date,days])=>
      `${date}：${days} 天${/weeks?|周|星期/i.test(question)?`（${Number((days/7).toFixed(1))} 周）`:''}`);
    result.guide=[
      `【历史日期换算】提问日为 ${dayText(now)}。各记录的发送日期与提问日相距：${distances.join('；')}。`,
      '先找出每个事件发生时的原话。记录里的“今天、昨天、上周”等相对于该条发送日；若原话给出另一事件日期，以事件日期为准。区分计划和已发生事件。',
      '问距今多久时用提问日计算；问两个事件相隔多久时用它们各自的发生日相减。按提问要求的单位回答。有足够线索就给出结果，只有约数时说明是估算。',
    ].join('\n');
  }
  return result;
}
