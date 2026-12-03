import { parseWhen } from './wecom-relay.js';
import { readQQRelaySpan } from './qq-relay-span.js';
import { localQQIntent } from './qq-local-intent.js';

// An address book match alone is not an instruction to send.
const relayCue = /发|传|转|告诉|通知|说|讲|告知|同步|知会|带话|捎|带[个句]话|口信|留言|留句|吱|喊|报给|汇报|提醒|提个醒|招呼|让.{1,30}知道|群.{0,8}(?:贴|放|丢|扔)|(?:贴|放|丢|扔).{0,10}群/;
const explicitAddress = /(?:发给|发到|传给|转给|转达给|转到|告诉|转告|通知|捎给)/;
const simpleRoute = /^(?:(?:你|请|麻烦|拜托|劳驾|帮我|替我|帮忙|现在|直接|马上|立即)\s*)*(?:告诉|转告|告知|通知|提醒|发给|发到|发进|转发给|转发到|转给|传给|转到|同步给|同步到)(?:一下|一声)?\s*$/;
const postAddress = /^(?:(?:的)?(?:同事们?|大家|成员)|群里|里|那边)?(?:就行|就好)?[啊呀哈哦吧呗啦]?$/;
const fileOnly = /^(?:(?:上面|刚才|刚传|刚发|最新|之前|上个|那个|这个|这份|那份|刚上传)(?:的|好)?\s*)*(?:文件|附件|图片|照片|表格|材料|文档|这份|那个|这个)(?:原件)?[。！!\s]*$/;
const changeAudience = /助手|小安|原话|原样|原封不动|正文|措辞|口吻|不用改|照[着原]|就这么|帮我(?:发|转|传|带|说)|(?:发|转|捎|传)给|发到|发群|这(?:几|两|一)?句|这段话|上面(?:的)?话|不用.{0,4}(?:发|转)|别.{0,4}(?:发|传|转)|先别|先不要|别带|不用带|落款|署名|发完|发出去|等我|审核|起草|草稿|抄送|到时再发|送达|给我回执/;
const holdCue = /(?:撤回|作废|拟稿|拟写|草拟|暂缓|暂停|先等等|(?:别|不要|不用|禁止|先不|勿)(?:再|给|立刻|现在|直接)?(?:发|转|送|传)|等.{0,8}(?:同意|确认|过目).{0,3}再发)/;
const groupSuffix = /^(?:的)?(?:(?:工作|通知|业务|对接|讨论|协调|同事|同学|客户|内部|项目|售后|沟通|联系){0,2})群/;
const quotes = new Map([['“','”'], ['「','」'], ['『','』'], ['"','"']]);
const onlySeparators = /^[\s\p{P}]*$/u;

function unquote(text) {
  const body = text.trim();
  const close = quotes.get(body[0]);
  return close && body.endsWith(close) && body.indexOf(close, 1) === body.length - 1
    ? body.slice(1, -1) : body;
}

function mentions(text, targets) {
  const result = [];
  for (const target of targets) {
    const aliases = [target.name, ...(target.aliases || []), String(target.id)];
    const matches = [...new Set(aliases)].filter(alias => {
      if (!alias || !text.includes(alias)) return false;
      if (!/^\d+$/.test(alias)) return true;
      return new RegExp('(?<!\\d)' + alias + '(?!\\d)').test(text);
    });
    if (matches.length) result.push({target, matches});
  }
  return result;
}

function readSimple(text, candidates) {
  const boundary = /[，,：:\n]/u.exec(text);
  if (!boundary || candidates.length !== 1) return null;
  const head = text.slice(0, boundary.index).trim();
  const rawBody = text.slice(boundary.index + 1).trim();
  const body = unquote(rawBody);
  if (!body || fileOnly.test(body) || (body === rawBody && (changeAudience.test(body) || holdCue.test(body)))) return null;
  const [{target, matches}] = candidates;
  for (const alias of matches) {
    const at = head.indexOf(alias);
    if (at < 0 || !simpleRoute.test(head.slice(0, at)) || !postAddress.test(head.slice(at + alias.length).trim())) continue;
    if (target.kind !== 'group' && /群里|的大家|的成员/.test(head.slice(at + alias.length))) continue;
    return {target, body};
  }
  return null;
}

export function parseQQTextRelay(input, {targets, hasRecentMedia = false}) {
  const text = String(input || '').trim();
  if (!text || text.startsWith('/')) return null;
  const candidates = mentions(text, targets);
  if (!relayCue.test(text) && !(candidates.length && /给|向|往|跟|那边|群里/.test(text))) return null;
  if (!candidates.length && !explicitAddress.test(text) && !/群/.test(text)) return null;
  const simple = readSimple(text, candidates);
  if (simple) return simple;
  if (candidates.length === 1 && !hasRecentMedia && !holdCue.test(text) && !/起草|草稿|审核/.test(text)) {
    const span = readQQRelaySpan(text, candidates[0], value =>
      changeAudience.test(value) || fileOnly.test(value) || /(?:附件|文件)(?:本身|原件)?[。\s]*$/.test(value));
    if (span) return span;
  }
  if (hasRecentMedia && candidates.some(c => c.matches.some(alias => {
    const at = text.indexOf(alias);
    return simpleRoute.test(text.slice(0, at)) && postAddress.test(text.slice(at + alias.length).replace(/[。！!\s]+$/, ''));
  }))) return null;
  if (hasRecentMedia && !/[：:“「『]/.test(text) && /附件|文件|照片|图片|刚.{0,6}(?:传|发)|上(?:一|面)|这(?:个|份|张)|那(?:个|份|张)/.test(text))
    return null;
  return {needsModel:true, candidates};
}

const instructions = `你是 QQ 私聊中单次文字传话的路由器，只标注本轮的收件对象和原文，不发送也不写新文案。输入只有用户原话及其中提及的候选收件对象；地址簿同时包括群和个人。区分收件人、发话人、正文中提到的第三方。老板可以发给一个群。员工说给老板留口信、问老板或向老板汇报，都是给老板发。只在明确委托你对外传达时选 send。如果只是请你起草或暂缓、别发，选 hold；普通背景、询问助手能力或查记录选 chat；要求发附件、多个目标、多个独立任务或者管理已有定时任务选 legacy 交给专用处理。需要起草的 hold 可以返回一段针对发起人的 draft，不要声称已发送。指定同名对象而没有足够区分信息、对象不在候选中或缺少正文，选 ask；question 只问缺的部分。
输出 JSON。send 格式 {"action":"send","key":"候选key","address":"原文里实际称呼该收件对象的连续文字","parts":[["route","原文"],["body","原文"]],"schedule":""}。按顺序把整条原话划分为连续片段，route 为给助手的交代，body 为给收件人的原话。parts 拼起来应可重建整句，可略去片段交界处的标点或外层引号。不要省略正文内任何字、编号、单位、敬语、时间、疑问、条件、否定或末句，也不改变第一人称。业务正文的标点也属于正文，包括末尾句号和问号。部分指令在正文后或插在中间。选择最少的完整连续正文片段，把称呼、发给谁、用什么方式、助手自己的回执与转达动词全部留在 route。即使句首句尾都有交代，也要保留中间所有对收件人说的原话。正文里让收件人向别人转达、核对、别发、回复都要保留。数字账号前的“群号”等是路由信息。
schedule 只填助手实际应在何时发送的一段时间原文，来源必须是 route。正文中规定员工何时完成、提交、回报、开会等都是业务内容，应立即传话，schedule 为空。不能因为出现“通知”“提醒”就延迟发。正文缺失或只是“发给谁”且刚收到附件选 legacy。多事项给同一个对象、共享同一段文字依然是 send。同名有多个完全符合的候选时选 ask。不要从正文的业务编号猜 QQ 账号。`;

function readParts(source, parts) {
  if (!Array.isArray(parts) || !parts.length) return null;
  let offset = 0;
  let previousEnd = null;
  const segments = [];
  const routing = [];
  for (const part of parts) {
    if (!Array.isArray(part) || part.length !== 2) return null;
    const [role, value] = part;
    if (!['body','route'].includes(role) || typeof value !== 'string' || !value.length) return null;
    const at = source.indexOf(value, offset);
    if (at < 0 || !onlySeparators.test(source.slice(offset, at))) return null;
    offset = at + value.length;
    if (role === 'route') {
      routing.push(value);
      continue;
    }
    if (previousEnd !== null) {
      const gap = source.slice(previousEnd, at);
      if (onlySeparators.test(gap)) segments.push(gap);
      else if (!/[\p{P}\s]$/u.test(segments.at(-1)) && !/^[\p{P}\s]/u.test(value)) {
        segments.push(gap.match(/[，,；;。！？\n]/u)?.[0] || '，');
      }
    }
    segments.push(value);
    previousEnd = offset;
  }
  const tail = source.slice(offset);
  if (!onlySeparators.test(tail) || !segments.length || !routing.length) return null;
  if (previousEnd === offset) {
    const ending = tail.match(/^[。！？!?…]+/u);
    if (ending) segments.push(ending[0]);
  }
  const body = unquote(segments.join(''));
  return body.trim() ? {body, routing} : null;
}

function decode(plan, text, candidates, now) {
  if (plan?.action === 'legacy') return null;
  if (plan?.action === 'chat') return {defer:'chat'};
  if (plan?.action === 'hold') return {clarification: plan.draft ? '草稿：' + plan.draft : '好的，这条先不发。'};
  if (plan?.action === 'ask') return {clarification: String(plan.question || '请说明要发给谁，以及要传的原话。')};
  if (plan?.action !== 'send') throw Error('无有效的动作');
  const match = candidates.find(c => c.key === plan.key);
  const address = typeof plan.address === 'string' && plan.address.trim();
  if (!address || !match || !text.includes(address) ||
      !match.matches.some(alias => address.includes(alias))) throw Error('收件对象未能对上原话');
  const parsed = readParts(text, plan.parts);
  if (!parsed || !parsed.routing.some(span => span.includes(address))) throw Error('原话片段未对齐');
  if (match.target.kind === 'friend' && parsed.routing.some(span => {
    const at = span.indexOf(address);
    if (at < 0) return false;
    const alias = match.matches.find(a => address === a) || match.matches.find(a => address.includes(a));
    const start = at + address.indexOf(alias);
    return groupSuffix.test(text.slice(text.indexOf(span) + start + alias.length)) ||
      /(?:群号|群聊号码|QQ群号)\s*[:：]?\s*$/i.test(span.slice(0, start));
  })) return {clarification:'请确认完整的群名或群号，这条消息尚未发送。'};
  const exact = candidates.filter(c => c.matches.includes(address));
  const sameName = exact.length ? exact : candidates.filter(c => c.matches.some(alias => address.includes(alias)));
  if (!sameName.includes(match)) throw Error('请按原文中完整的称呼识别收件对象');
  if (sameName.length > 1) {
    const clarified = sameName.filter(c => parsed.routing.some(span =>
      span.includes(String(c.target.id)) || parsedKind(span) === c.target.kind));
    if (clarified.length !== 1 || clarified[0] !== match)
      return {clarification:'这个称呼对应多个对象，请补充完整群名、姓名或 QQ 号。'};
  }
  const {body, routing} = parsed;
  const schedule = (plan.schedule || '').trim();
  if (!schedule) return {target:match.target, body};
  const when = routing.some(span => span.includes(schedule)) && parseWhen(schedule, now);
  if (!when || when.at <= now.getTime()) return {clarification:'请确认希望什么时候发送这条消息。'};
  return {target:match.target, body, when};
}

function parsedKind(address) {
  if (/群聊|群号|群里/.test(address)) return 'group';
  if (/私聊|个人|好友/.test(address)) return 'friend';
  return '';
}

async function readLocally(data, candidates, now) {
  const messages = [
    {role:'system',content:'判断用户是否明确委托助手给一个指定的人或群转达文字。普通讨论选 chat，起草、取消、先不发选 hold，转附件或多个对象选 legacy，不明确选 ask。要发选 send。只返回 JSON {"action":"send","key":"候选的key","address":"用户原文里的收件人称呼","body":"只复制给收件人看的完整连续原话","schedule":""}。不得改写、省略或加入给助手的交代。发话人说的我保留为我。收件人办事的期限属于正文，立即发送；用户明确约定助手发送时间才填 schedule 原文。'},
    {role:'user',content:JSON.stringify(data)},
  ];
  const plan = JSON.parse((await localQQIntent(messages)).content);
  if (plan.action === 'send') {
    plan.key = String(plan.key ?? '');
    const body = typeof plan.body === 'string' && plan.body.trim();
    const at = body ? data.text.indexOf(body) : -1;
    if (at < 0 || data.text.indexOf(body, at + 1) >= 0) throw Error('本地模型未定位到唯一的原话');
    let end = at + body.length;
    end += (data.text.slice(end).match(/^[。！？!?…]+/u) || [''])[0].length;
    plan.parts = [['route',data.text.slice(0,at)], ['body',data.text.slice(at,end)], ['route',data.text.slice(end)]]
      .filter(([,value]) => value.length);
  }
  return decode(plan, data.text, candidates, now);
}

export async function understandQQTextRelay(input, options) {
  const text = String(input || '').trim();
  const parsed = parseQQTextRelay(text, options);
  if (!parsed?.needsModel) return parsed;
  const {llm, now = new Date(), hasRecentMedia = false} = options;
  const candidates = parsed.candidates.map((c, i) => ({...c, key:String(i + 1)}));
  const data = {text, hasRecentMedia, candidates:candidates.map(({key, target, matches}) =>
    ({key, type:target.kind, name:target.name, aliasesInText:matches}))};
  const localFallback = async () => {
    try { return await readLocally(data, candidates, now); } catch {
      return {clarification:'这条尚未发送，请确认收件对象和要传达的原话。'};
    }
  };
  if (!llm?.chat || llm.cfg?.apiKey === '') {
    if (candidates.some((c, i) => candidates.slice(i + 1).some(d => c.matches.some(a => d.matches.includes(a)))))
      return {clarification:'这个称呼对应多个对象，请补充完整的姓名或 QQ 号。'};
    if (holdCue.test(text) || /起草|草稿|审核/.test(text))
      return {clarification:'尚未发送，请说明是只留草稿还是立即转达。'};
    if (!candidates.length && /群/.test(text) && relayCue.test(text)) return {clarification:'请写明完整的群名和要转达的原话。'};
    return localFallback();
  }
  const messages = [{role:'system',content:instructions},{role:'user',content:JSON.stringify(data)}];
  for (let attempt = 0; attempt < 2; attempt++) {
    let response;
    try {
      response = await llm.chat({messages, model:llm.cfg?.intentReviewModel || llm.cfg?.model,
        directAnswer:true, temperature:0, responseFormat:{type:'json_object'}, maxTokens:Math.min(7500, Math.max(900, text.length * 3))});
    } catch {
      return localFallback();
    }
    try {
      return decode(JSON.parse(response.content), text, candidates, now);
    } catch (err) {
      messages.push({role:'assistant',content:response.content || '{}'},
        {role:'user',content:'请重新标注。'+err.message+'。从输入逐字复制每段原话，顺序和标点不变，address 须位于 route 中。'});
    }
  }
  return {clarification:'这条还未发送，请把收件对象和要转达的原话分别写清。'};
}
