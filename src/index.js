import { relaySenderName, attributedRelay } from './relay-attribution.js';
import { understandQQTextRelay } from './qq-text-relay.js';
import { compoundRelayMode } from './qq-compound-control.js';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { loadConfig, saveConfig, deepMerge, writePersona, readPersona, ensureDirs, DATA_DIR, ROOT, applyEnvOverrides } from './config.js';
import { Logger } from './logger.js';
import { OneBot } from './onebot.js';
import { LLM, sleep } from './llm.js';
import { ImageGen } from './image.js';
import { peekPending, markDelivered, markUnconfirmed, upsertContact, listContacts, findContact, canRelay } from './relay.js';
import { isMessageDraft, composeMessageDraft } from './message-draft.js';
import { forwardRecentFile } from './recent-file-forward.js';
import { SemanticRelay } from './semantic-relay.js';
import { BossRelayConversation } from './boss-relay-conversation.js';
import { readEmployeeBossRelay, readRelayEnvelope } from './relay-envelope.js';
import { parseRelayCommand, parseRelayToCommand, parseGroupCommand, cleanRelayContent, parseWhen, addJob, listJobs, cancelLatest, startRelayQueue } from './wecom-relay.js';
import { loadGroups, addMember, removeMember, parseGroupAssignment } from './wecom-groups.js';
import { startReminderQueue, addReminder, listReminders, cancelLatest as cancelLatestReminder } from './reminders.js';
import { ActionJournal, selfContext } from './self-state.js';
import { GameHub } from './games.js';
import { addDoc, latestDoc, listDocs } from './doc-inbox.js';
import { WeComBot } from './wecom.js';
import { WeComDirectory } from './wecom-directory.js';
import * as wecomUsers from './wecom-users.js';
import { logActivity, groupToday } from './wecom-activity.js';
import { archiveSource, listSources, backfillFromActivity } from './wecom-source-archive.js';
import { writeStructuredReport } from './wecom-report.js';
import { queryArchive } from './wecom-archive-query.js';
import { isUnintelligible } from './chat-intent.js';
import { isShortFollowup, containsQuestion } from './chat-style.js';
import { logMedia, formatMediaDigest } from './media-log.js';
import { searchBili, pickVideo, downloadBili, videoFileName } from './bilibili.js';
import { findPython } from './tts.js';
import { Memory } from './memory.js';
import { createTools } from './tools.js';
import { Brain } from './brain.js';
import { makeSlideReport, wantsSlideReport } from './ppt-report.js';
import { TTS } from './tts.js';
import { FileReader, asksAboutFile } from './files.js';
import { renderHum } from './music.js';
import { SongGen } from './song.js';
import { VoiceConvert } from './cover.js';
import { extractAudio, extractFrame, trimAudio, cutAudioFrom, probeDuration, toMp3, silkToWav } from './media.js';
import { MusicLibrary, extractSongQuery, parseCoverRequest, isCorrection, parseDuration } from './library.js';
import { webSearch } from './websearch.js';
import { Aligner } from './asr.js';
import { localAsrHealthy, localTranscribe } from './asr-local.js';
import { VoiceClarifications, VoiceFollowups, conversationalFields, shiftDeferredFields } from './voice-clarification.js';
import {reviewSentence,reviewAmbiguity,applyBusinessSentenceReview,listenAgain} from './voice-sentence-review.js';
import { VoiceNames, placeEvidence, resolveVoiceVocabulary } from './voice-vocabulary.js';
import * as OpenCC from 'opencc-js';
import { Qzone } from './qzone.js';
import { Office } from './office.js';
import { ReplySender } from './reply.js';
import { ConsoleServer } from './server.js';

const cfg = loadConfig();
ensureDirs();

if (!cfg.llm.apiKey) {
  console.warn('\n[警告] config.json 里还没有填 llm.apiKey，机器人接不上模型。到控制台或直接编辑 config.json 补上。\n');
}

const logger = new Logger({ level: cfg.log.level, file: cfg.log.file, name: 'bot' });

const llm = new LLM(cfg.llm, logger.child('llm'));
const imageGen = new ImageGen(cfg.image, logger.child('image'));
const office = new Office({ cfg: cfg.office, llm, imageGen, logger: logger.child('office') });
const tts = new TTS(cfg.tts, logger.child('tts'));
const fileReader = new FileReader({ cfg: { pythonPath: cfg.tts.pythonPath }, logger: logger.child('files') });
const songGen = new SongGen(cfg.song, logger.child('song'));
const voiceConvert = new VoiceConvert(
  { ...cfg.voice, token: cfg.voice.token || cfg.song.token },
  logger.child('voice'),
);
const library = new MusicLibrary(cfg.library, logger.child('library'));
if (library.enabled) library.scan();
const aligner = new Aligner({ ...cfg.asr, token: cfg.asr.token || cfg.song.token }, logger.child('asr'));
let qzone = null;
const games = new GameHub({ logger: logger.child('games') });
const actionJournal = new ActionJournal({ logger: logger.child('actions') });
const memory = new Memory({ logger: logger.child('memory'), llm, cfg: cfg.chat });
const onebot = new OneBot({ wsUrl: cfg.onebot.wsUrl, accessToken: cfg.onebot.accessToken, logger: logger.child('onebot') });
const wecomDirectory = new WeComDirectory({
  corpId: process.env.WECOM_CORP_ID || '',
  secret: process.env.WECOM_SECRET || '',
  logger: logger.child('wecom-dir'),
});
let tools = createTools({ cfg, llm, imageGen, tts, songGen, qzone, office, onebot, getWecom: () => wecom, wecomDirectory, wecomUsers, relayNotify: notifyOwnerRelay, friendNotify: notifyFriend, jobTracker: { begin: beginJob, end: endJob }, logger: logger.child('tools') });
const brain = new Brain({
  cfg: cfg.chat,
  llm,
  memory,
  tools,
  logger: logger.child('brain'),
  visionModel: cfg.llm.visionModel,
  selfState: (chatKey) =>
    selfContext({
      chatKey,
      cfg,
      journal: actionJournal,
      runtime: { qzoneInitialized: Boolean(qzone), connected: Boolean(onebot?.status?.().connected) },
    }),
});
const sender = new ReplySender({ onebot, cfg: cfg.chat, logger: logger.child('reply') });

const semanticRelay = new SemanticRelay();
const bossConversations = new BossRelayConversation();
const wecom = new WeComBot({
  botId: process.env.WECOM_BOT_ID || '',
  secret: process.env.WECOM_BOT_SECRET || process.env.Secret || '',
  logger: logger.child('wecom'),
  fileReader,
  onFile: async ({ from, chattype, chatid, file, name }) => {
    const bossId = String(cfg.wecom?.ownerUserId || process.env.WECOM_OWNER_USERID || '').trim();
    const uid = String(from);
    const cleanName = String(name || '').replace(/^\d+-wecom-/, '');
    const key = wecomFileKey(uid,chatid);
    const prior = lastWecomFile.get(key);
    const at = Date.now();
    const position = prior?.type === 'file' && !prior.batchEnded && at - prior.at < 600000 ? (prior.position || 1) + 1 : 1;
    lastWecomFile.set(key, { type: 'file', path: file, name: cleanName, chatid: String(chatid || ''), at, position });
    if (bossId && uid !== bossId) {
      try {
        await wecom.sendFileTo(bossId, file, cleanName);
        return '（已把文件转给老板）';
      } catch (err) {
        logger.warn(`企微转给老板失败：${err?.stack || err?.message || err}`);
        return `（转给老板失败：${err?.message || err?.errmsg || '未知错误'}）`;
      }
    }
    return '（文件收到。要转发就说“发给谁”；要看内容就说“总结这份文件”。）';
  },
  onImage: async ({ from, chattype, chatid, file }) => {
    const bossId = String(cfg.wecom?.ownerUserId || process.env.WECOM_OWNER_USERID || '').trim();
    if (!bossId) return '';
    const uid = String(from);
    lastWecomFile.set(wecomFileKey(uid,chatid), { type: 'image', path: file, name: '图片', at: Date.now() });
    if (uid !== bossId) {
      try {
        await wecom.sendImageTo(bossId, file, 'image.jpg');
        return '（已把图片转给老板）';
      } catch (err) {
        logger.warn(`企微转图片给老板失败：${err?.stack || err?.message || err}`);
        return `（转给老板失败：${err?.message || err?.errmsg || '未知错误'}）`;
      }
    }
    return '（图片收到。要转给同事就说“发给张三”）';
  },
  onMessage: async ({ chatKey, title, text, images, from, chatid }) => {
    stats.received++;
    const bossId = String(cfg.wecom?.ownerUserId || process.env.WECOM_OWNER_USERID || '').trim();
    const allowIds = String(process.env.WECOM_ALLOW_USERIDS || '')
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (allowIds.length && String(from) !== bossId && !allowIds.includes(String(from))) {
      logger.warn(`企微白名单拦截：${from}`);
      return {
        bubbles: [],
        images: [],
        voices: [],
        files: [],
        documents: [],
        videos: [],
      };
    }
    const ownerRequest = Boolean(bossId && String(from) === bossId);
    const originalText = text;
    const recentFile = lastWecomFile.get(wecomFileKey(from,chatid));
    if (recentFile?.type === 'file') recentFile.batchEnded = true;
    const attachmentResult = ownerRequest && String(chatKey).startsWith('wecom:user:') && !images?.length
      ? await forwardRecentFile({text,chatid,file:recentFile,users:wecomUsers.listUsers(),groups:loadGroups(),send:sendRelayJob,llm}) : null;
    const interpreted = attachmentResult || (ownerRequest && String(chatKey).startsWith('wecom:user:') && !images?.length
      ? await semanticRelay.run(chatKey,{text:originalText,users:wecomUsers.listUsers(),groups:Object.keys(loadGroups()),llm,
          deliver:(target,body)=>sendRelayJob({channel:'wecom',targets:[target],text:body})})
      : null);
    const draftRequested = !interpreted && ownerRequest && String(chatKey).startsWith('wecom:user:') && isMessageDraft(text);
    const conversation = !interpreted && !draftRequested && ownerRequest && String(chatKey).startsWith('wecom:user:')
      ? bossConversations.prepare(JSON.stringify([chatKey, from]),text,wecomUsers.listUsers())
      : null;
    const envelope = ownerRequest && !interpreted && !draftRequested && !conversation ? readRelayEnvelope(text, [...wecomKnownNames(), ...Object.keys(loadGroups())]) : null;
    if (envelope?.head) text = envelope.head;
    const employeeRelay = !ownerRequest && bossId && String(chatKey).startsWith('wecom:user:')
      ? readEmployeeBossRelay(originalText, bossAliases())
      : null;
    const learned = interpreted || draftRequested || conversation || envelope || employeeRelay ? '' : wecomUsers.learnNameFromText(from, text);
    const say = (msg) => {
      stats.replied++;
      return { bubbles: [String(msg)], images: [], voices: [], files: [], documents: [], videos: [] };
    };
    const senderName = wecomUsers.findUser(from)?.name || from;
    const isGroup = String(chatKey || '').startsWith('wecom:group:');
    const wecomOwner = String(cfg.wecom?.ownerUserId || process.env.WECOM_OWNER_USERID || '').trim();
    const isWecomOwner = Boolean(wecomOwner && String(from) === wecomOwner);

    // 老板查“员工发给机器人的原文”。只读、仅老板、默认私聊、最多 50 条。
    // 只能看到员工主动发给机器人的内容，看不到员工之间的聊天。
    {
      const explicit = String(text || '').match(/^\/?查记录\s+([^\s，。]+)(?:\s+(\d{1,2}))?/);
      const natural = String(text || '').match(
        /(?:你)?(?:最近|刚才)?(?:和|跟)\s*([^\s，。]+?)\s*(?:私聊|聊过|聊了|说过|说了什么)/,
      );
      const asksArchive = explicit || (isWecomOwner && natural) || /查记录|私聊过什么/.test(String(text || ''));
      if (asksArchive && !interpreted && !draftRequested && !conversation && !envelope && !employeeRelay) {
        if (!isWecomOwner) return say('只有老板能查聊天记录。');
        const person = String(explicit?.[1] || natural?.[1] || '')
          .replace(/^(最近|刚才|一下)/, '')
          .replace(/(最近|都|有|过什么|了什么)$/, '')
          .trim();
        if (!person) return say('要查哪位员工？例如：查记录 老 50');
        const limit = Math.max(1, Math.min(50, Number(explicit?.[2]) || 20));
        const result = queryArchive({
          botId: process.env.WECOM_BOT_ID || '',
          ownerUserId: wecomOwner,
          person,
          limit,
          days: 7,
          scope: 'private',
        });
        return say(result.ok ? result.text : result.error);
      }
    }
    logActivity({
      userid: from,
      name: senderName,
      chattype: isGroup ? 'group' : 'single',
      chatid: isGroup ? String(chatKey).split(':').pop() : '',
      text: originalText,
      kind: 'chat',
    });
    archiveSource({
      botId: process.env.WECOM_BOT_ID || '',
      userid: from,
      name: senderName,
      chattype: isGroup ? 'group' : 'single',
      chatid: isGroup ? String(chatKey).split(':').pop() : '',
      text: originalText,
      at: Date.now(),
    });

    // 意图明显不明：只发一个短问，不分析、不猜梗、不谄媚
    if (!interpreted && !images?.length && isUnintelligible(text)) {
      return say(pick(['？', '啥意思']));
    }

    if (interpreted) return say(interpreted.reply);
    if (draftRequested) {
      try {
        return say(await composeMessageDraft(originalText,llm));
      } catch (err) {
        logger.warn('消息草稿生成失败：'+err.message);
        return say('这次没生成完整草稿，请重试。尚未发送。');
      }
    }
    if (conversation?.reply) return say(conversation.reply);
    if (conversation?.items) {
      const reports = [];
      for (const {target,text:message} of conversation.items) {
        const result = await sendRelayJob({channel:'wecom',targets:[target],text:message});
        reports.push(result.ok ? '已发给 '+target.name+'。' : '发送结果：'+result.summary);
      }
      return say(reports.join('\n'));
    }
    if (employeeRelay) {
      if (employeeRelay.reply) return say(employeeRelay.reply);
      if (!employeeRelay.body.trim()) return say('要发什么给老板？');
      const job = {
        channel: 'wecom',
        from: String(from),
        targets: [{ userid: bossId, name: '老板' }],
        text: employeeRelay.addressedByName ? '【传话】' + senderName + '：' + employeeRelay.body : employeeRelay.body,
      };
      if (employeeRelay.dueAt) {
        addJob({ ...job, dueAt: employeeRelay.dueAt, label: employeeRelay.body });
        return say('好的，' + fmtWhen(employeeRelay.dueAt) + ' 发给 老板。');
      }
      const result = await sendRelayJob(job);
      return say(result.ok ? '已发给 老板。' : '发送结果：' + result.summary);
    }
    if (envelope?.reply) return say(envelope.reply);

    // 文件默认只收/转发；只有明确要求看内容时才解析正文
    const pendingFile = lastWecomFile.get(wecomFileKey(from,chatid));
    if (
      pendingFile?.type === 'file' && pendingFile.chatid === String(chatid || '') &&
      Date.now() - pendingFile.at < 10 * 60 * 1000 &&
      !envelope && asksAboutFile(text)
    ) {
      try {
        if (wantsSlideReport(pendingFile,text)) {
          const report = await makeSlideReport(pendingFile,{python:fileReader.python,llm,model:cfg.llm.visionModel});
          return {...say('逐页识别结果见附件。'),files:[report]};
        }
        const r = await fileReader.extractText(pendingFile, text);
        if (r.answer != null) return say(r.answer);
        images = [...(images || []), ...await fileReader.documentImages(pendingFile, text)];
        if (r?.ok && r.text) {
          text = `${text}\n【文件内容：${pendingFile.name}】\n${r.text}`;
        } else {
          text = `${text}\n（这份文件我读不出正文：${r?.error || '格式不支持'}）`;
        }
      } catch (err) {
        logger.warn(`企微文件解析失败：${err.message}`);
        if (wantsSlideReport(pendingFile, text)) return say('这份 PPT 的逐页报告未能生成或发送。请重新发送逐页识别请求。');
        text = `${text}\n（这份文件读取失败）`;
      }
    }

    // 组归属：我是宣传组的 / 把张三加到宣传组
    const bossSender = Boolean(bossId && String(from) === bossId);
    const assign = !envelope && parseGroupAssignment(text, { isBoss: bossSender });
    if (assign) {
      if (assign.self && !bossSender) {
        addMember(assign.group, String(from));
        return say(`记住啦，你在${assign.group}。`);
      }
      if (!bossSender) return say('只有老板能给别人分组。');

      const targets = [];
      const missing = [];
      for (const n of assign.names) {
        const t = resolveWecomTarget(n, bossId);
        if (t) targets.push(t);
        else missing.push(n);
      }
      if (!targets.length) {
        return say(`没找到「${assign.names.join('、')}」，先让他对我说“我叫X”。`);
      }
      for (const t of targets) {
        if (assign.action === 'remove') removeMember(assign.group, t.userid);
        else addMember(assign.group, t.userid);
      }
      const verb = assign.action === 'remove' ? '移出' : '加入';
      return say(
        `已把 ${targets.map((t) => t.name).join('、')} ${verb} ${assign.group}。` +
          `${missing.length ? `\n没找到：${missing.join('、')}` : ''}`,
      );
    }

    // “所有员工”群发：必须二次确认
    const groups = loadGroups();
    const mentionsConfiguredGroup = Object.keys(groups).some((n) => String(text).includes(n));
    if (bossSender) {
      const pending = pendingBroadcast.get(String(from));
      if (pending) {
        if (/^(确认|确认发送|发吧|发送|好，?发)/.test(String(text).trim())) {
          const result = await sendRelayJob({ channel: 'wecom', targets: pending.targets, text: pending.text });
          pendingBroadcast.delete(String(from));
          return say(result.ok ? `已群发 ${pending.targets.length} 位员工。` : `群发结果：${result.summary}`);
        }
        if (/^(取消|算了|不发)/.test(String(text).trim())) {
          pendingBroadcast.delete(String(from));
          return say('好，不发了。');
        }
        if (/(哪|谁|名单|哪些|几个)/.test(String(text).trim())) {
          return say(
            `这次群发对象：${pending.targets.map((t) => t.name).join('、')}。\n` +
              `内容：「${pending.text}」\n回复“确认发送”才发。`,
          );
        }
      }

      const allWords = /(所有|全体|全部|全员)/.test(text) && /(员工|同事|成员|人)/.test(text);
      if (!mentionsConfiguredGroup && allWords && /(发|通知|告诉|转告)/.test(text)) {
        const users = wecomUsers.listUsers().filter((u) => u.userid !== bossId);
        if (!users.length) return say('还没有登记员工，先让他们自报名字。');
        let content = String(text);
        const sep = /[，,：:]\s*(.+)$/.exec(text);
        if (sep) content = sep[1];
        else content = text.replace(/^.*?(?:发个消息|发消息|通知一下|通知|告诉|转告|发)/, '').trim();
        content = cleanRelayContent(content);
        if (!content) return say('要发什么？比如：给所有员工发个消息：今晚加工资');
        pendingBroadcast.set(String(from), {
          text: content,
          targets: users.map((u) => ({ userid: u.userid, name: u.name })),
          at: Date.now(),
        });
        return say(`要给全部 ${users.length} 位员工群发「${content}」吗？\n回复“确认发送”。`);
      }
    }

    // 组指令：给宣传组发个消息……
    const queriedGroup = Object.keys(groups).find((n) => String(text).includes(n));
    if (queriedGroup && /(有谁|谁在|成员|名单|哪些人|都有谁)/.test(text)) {
      if (!bossSender) return say('只有老板能看组名单。');
      const members = (groups[queriedGroup].members || []).map((m) => wecomUsers.findUser(m)?.name || m);
      return say(`${queriedGroup}：${members.join('、') || '还没有成员'}`);
    }

    const groupCmd = parseGroupCommand(text, { groupNames: Object.keys(groups), now: new Date() });
    if (groupCmd && envelope?.names?.length > 1) return say('涉及多个收件对象，请确认要发到哪个群。');
    if (groupCmd && envelope) groupCmd.content = envelope.body;
    if (groupCmd) {
      if (!bossSender) return say('只有老板能给组发消息。');
      const g = groups[groupCmd.groupName] || {};
      if (!groupCmd.content) return say('要发什么？比如：给宣传组发个消息：明天十点开会');

      const targets = [];
      const missing = [];
      if (g.chatid) {
        targets.push({ chatid: String(g.chatid), name: groupCmd.groupName, type: 'group' });
      } else {
        for (const m of Array.isArray(g.members) ? g.members : []) {
          const t =
            resolveWecomTarget(m, bossId) ||
            (/^[A-Za-z0-9_.-]{2,64}$/.test(String(m)) ? { userid: String(m), name: String(m) } : null);
          if (t) targets.push(t);
          else missing.push(m);
        }
      }
      if (!targets.length) return say(`「${groupCmd.groupName}」还没配置成员或群 chatid。`);

      const mediaReference = envelope
        ? /^(这份|这个|刚才的?|那个)?(文件|图片|附件|材料)$/
        : /^(这份|这个|刚才的?|那个|文件|图片|附件|材料)/;
      if (mediaReference.test(groupCmd.content)) {
        groupCmd.content = '';
      }

      let media = null;
      const wantsMedia =
        !groupCmd.content || /(文件|图片|这份|这个|刚才|附件|材料)/.test(groupCmd.content);
      if (wantsMedia) {
        let f = lastWecomFile.get(wecomFileKey(from,chatid));
        const before = f?.at || 0;
        if (!f || Date.now() - before > 5000) {
          for (let i = 0; i < 10; i++) {
            await new Promise((r) => setTimeout(r, 800));
            const nf = lastWecomFile.get(wecomFileKey(from,chatid));
            if (nf && nf.at > before) {
              f = nf;
              break;
            }
          }
        }
        if (f) media = { type: f.type, path: f.path, name: f.name };
      }
      if (!groupCmd.content && !media) return say('要发什么？把文字或文件/图片一起发给我。');

      if (groupCmd.isSchedule) {
        const job = addJob({
          channel: 'wecom',
          from: String(from),
          targets,
          text: groupCmd.content || '',
          media,
          dueAt: groupCmd.when.at,
          label: `${groupCmd.groupName}：${groupCmd.content || media?.name || ''}`,
        });
        return say(
          `好的，${fmtWhen(job.dueAt)} 发给 ${groupCmd.groupName}` +
            `${media ? `（带${media.type === 'image' ? '图片' : `《${media.name}》`}）` : ''}` +
            `${missing.length ? `（没找到：${missing.join('、')}）` : ''}。`,
        );
      }

      const result = await sendRelayJob({ channel: 'wecom', targets, text: groupCmd.content || '', media });
      if (result.ok) {
        return say(
          `已发给 ${groupCmd.groupName}。${missing.length ? `\n没找到：${missing.join('、')}` : ''}`,
        );
      }
      return say(`发送结果：${result.summary}`);
    }

    // 老板要日报
    if (bossId && String(from) === bossId && /(汇总|总结|日报|汇报).{0,10}(今天|今日|大家|员工|工作)|(今天|今日).{0,10}(汇总|总结|日报)/.test(text)) {
      const digest = await buildDailyDigest();
      stats.replied++;
      return {
        bubbles: [digest],
        images: [],
        voices: [],
        files: [],
        documents: [],
        videos: [],
      };
    }

    // 传话：L2 多收件人 / L3 定时（老板与员工共用）
    const isBoss = Boolean(bossId && String(from) === bossId);
    const relayKnown = wecomKnownNames();
    let relayCmd =
      parseRelayCommand(text, { isBoss, known: relayKnown, now: new Date() }) ||
      parseRelayToCommand(text, { now: new Date() });

    if (envelope?.names && !/提醒/.test(text)) {
      relayCmd = { ...relayCmd, action:'send', names:envelope.names, content:envelope.body };
    }
    if (!/提醒/.test(text) && relayCmd?.action === 'cancel') {
      const job = cancelLatest();
      return say(
        job
          ? `取消了：${fmtWhen(job.dueAt)} 给 ${(job.targets || []).map((t) => t.name).join('、')}`
          : '没有待发的定时消息。',
      );
    }
    if (!/提醒/.test(text) && relayCmd?.action === 'list') {
      const jobs = listJobs().filter((j) => j.channel === 'wecom' && j.status === 'pending');
      return say(
        jobs.length
          ? jobs
              .map(
                (j) =>
                  `· ${fmtWhen(j.dueAt)} → ${(j.targets || []).map((t) => t.name).join('、')}：${j.text || j.media?.name || ''}`,
              )
              .join('\n')
          : '没有待发的定时消息。',
      );
    }

    if (relayCmd?.action === 'send' && relayCmd.names.length) {
      const targets = [];
      const missing = [];
      for (const n of relayCmd.names) {
        const t = resolveWecomTarget(n, bossId);
        if (!t) missing.push(n);
        else if (!isBoss && bossId && t.userid !== bossId) missing.push(n);
        else targets.push(t);
      }

      if (!targets.length) {
        // 不是明确的“发给某人”，交给模型；只有明确发送指令才报找不到
        if (isBoss && /^(?:发给|转给|传给|转发给)/.test(String(text).trim())) {
          return say(`还不认识「${missing.join('、')}」。让他在企微里对我说一句“我叫${missing[0]}”。`);
        }
      } else {
        let media = null;
        const wantsMedia =
          isBoss && (!relayCmd.content || /(文件|图片|这份|这个|刚才|附件|材料)/.test(relayCmd.content));
        if (wantsMedia) {
          let f = lastWecomFile.get(wecomFileKey(from,chatid));
          const before = f?.at || 0;
          if (!f || Date.now() - before > 5000) {
            for (let i = 0; i < 10; i++) {
              await new Promise((r) => setTimeout(r, 800));
              const nf = lastWecomFile.get(wecomFileKey(from,chatid));
              if (nf && nf.at > before) {
                f = nf;
                break;
              }
            }
          }
          if (f) media = { type: f.type, path: f.path, name: f.name };
        }

        if (!relayCmd.content && !media) {
          return say('要发什么？把文字或文件/图片一起发给我。');
        }

        if (relayCmd.isSchedule) {
          const job = addJob({
            channel: 'wecom',
            from: String(from),
            targets,
            text: relayCmd.content || '',
            media,
            dueAt: relayCmd.when.at,
            label: relayCmd.content || media?.name || '传话',
          });
          logger.info(
            `企微定时传话：${job.id} ${fmtWhen(job.dueAt)} → ${targets.map((t) => t.name).join('、')}`,
          );
          return say(
            `好的，${fmtWhen(job.dueAt)} 发给 ${targets.map((t) => t.name).join('、')}` +
              `${media ? `（带${media.type === 'image' ? '图片' : `《${media.name}》`}）` : ''}。\n要取消就说“取消定时”。`,
          );
        }

        const result = await sendRelayJob({ channel: 'wecom', targets, text: relayCmd.content || '', media });
        const suffix = missing.length ? `\n没找到：${missing.join('、')}` : '';
        if (result.ok) {
          return say(`已发给 ${targets.map((t) => t.name).join('、')}。${suffix}`);
        }
        return say(`发送结果：${result.summary}${suffix}`);
      }
    }

    // 员工只喊“爵士，……”（没有动词）也要能转
    if (!isBoss && bossId) {
      const alias = bossAliases().find((a) => String(text).startsWith(a));
      if (alias) {
        const msg = String(text).slice(alias.length).replace(/^[\s，,：:]+/, '').trim();
        if (msg) {
          try {
            await wecom.sendTo(bossId, `【传话】${wecomUsers.findUser(from)?.name || from}：${msg}`);
            return say('已经转告老板了。');
          } catch (err) {
            return say(`没转告成功：${err?.message || err}`);
          }
        }
      }
    }

    const rosterText = (() => {
      if (!bossSender) {
        const me = wecomUsers.findUser(from);
        return me ? `你在企微登记的名字：${me.name}` : '';
      }
      const users = wecomUsers.listUsers();
      const groups = loadGroups();
      let text = users.length
        ? `企微已知联系人：${users
            .slice(-30)
            .map((u) => u.name)
            .join('、')}`
        : '企微还没有登记联系人';
      const gs = Object.entries(groups).map(([name, g]) => {
        const members = (g.members || []).map((m) => wecomUsers.findUser(m)?.name || m);
        return `${name}（${members.join('、') || '空'}）`;
      });
      if (gs.length) text += `；分组：${gs.join('；')}`;
      return text;
    })();

    const res = await brain.respond({
      chatKey,
      title,
      userText: text,
      images,
      meta: { scene: '企业微信', senderId: from, peerName: senderName, wecomRoster: rosterText },
    });
    stats.replied++;

    if (learned) {
      logger.info(`企微记住名字：${from} → ${learned}`);
      res.bubbles = [`记住啦，${learned}。`, ...(res.bubbles || [])].slice(0, 3);
    }

    // 兜底：明确要 Word/PPT/Excel，模型只答应没调工具，就直接排任务
    if (!res.documents?.length && wantsDocCreation(text)) {
      const kind = wantDocType(text);
      const topic = kind === 'docx' ? text.trim() : extractDocTopic(text, kind) || String(text).replace(/\[[^\]]*\]/g, '').trim().slice(0, 50);
      if (topic) {
        res.documents = [
          {
            kind,
            topic,
            pages: 12,
            theme: cfg.office?.theme || 'history',
            sections: 5,
            rows: 10,
            columns: 5,
          },
        ];
        if (!res.bubbles?.length) res.bubbles = ['好，这就做，做好发你。'];
        logger.info(`企微兜底生成 ${kind}：${topic}`);
      }
    }

    for (const job of res.documents ?? []) {
      if (job.kind === 'docx') job.topic = wordRequest(text, job.topic);
    }
    return res;
  },
  buildDocument: async (job) => {
    const jobId = beginJob('文档', `企微 ${job.kind} ${job.topic || ''}`.slice(0, 40));
    try {
      if (job.kind === 'pptx') {
        const d = await office.makePpt({
          topic: job.topic,
          pages: job.pages || 12,
          theme: job.theme,
          withImages: false,
        });
        return { path: d.file, name: d.name };
      }
      if (job.kind === 'xlsx') {
        const d = await office.makeExcel({ topic: job.topic, rows: job.rows, columns: job.columns });
        return { path: d.file, name: d.name };
      }
      const d = await office.makeDocx({ topic: job.topic, sections: job.sections || 5 });
      return { path: d.file, name: d.name };
    } finally {
      endJob(jobId);
    }
  },
});

// 企微连续消息缓冲：同一会话 2 秒内的多条文字，合成一条交给业务层，只回一次。
const originalWecomOnMessage = wecom.onMessage?.bind(wecom);
const wecomInbox = new Map();
const wecomPhotos = new Map();
if (originalWecomOnMessage) {
  wecom.onMessage = (msg) => {
    const key = String(msg?.chatKey || msg?.from || 'wecom');
    const text = String(msg?.text || '').trim();
    const images = Array.isArray(msg?.images) ? msg.images : [];

    // 只发照片、没给指示：先攒着；20 秒没有文字再主动问。
    if (images.length && !text) {
      const entry = wecomPhotos.get(key) || { images: [], msg, askTimer: null };
      entry.images.push(...images);
      entry.msg = msg;
      clearTimeout(entry.askTimer);
      entry.askTimer = setTimeout(async () => {
        const cur = wecomPhotos.get(key);
        if (cur !== entry) return;
        try {
          const target = msg.chattype === 'group' && msg.chatid ? msg.chatid : msg.from;
          await wecom.sendTo(target, '这些照片要我一起看什么？');
          logger.info(`企微照片待指示 20 秒，主动问：${key}`);
        } catch (err) {
          logger.warn(`企微照片待指示提问失败：${err?.message || err}`);
        }
      }, 20000);
      wecomPhotos.set(key, entry);
      return null;
    }

    // 照片之后来了文字指示：把已收到的照片一起交给业务层，只回一次。
    const photoEntry = wecomPhotos.get(key);
    if (text && photoEntry) {
      clearTimeout(photoEntry.askTimer);
      wecomPhotos.delete(key);
      const merged = { ...msg, text, images: [...(photoEntry.images || []), ...images] };
      return originalWecomOnMessage(merged);
    }

    if (!text || images.length) return originalWecomOnMessage(msg);
    return new Promise((resolve) => {
      const entry = wecomInbox.get(key) || { texts: [], msg, timer: null, resolvers: [] };
      for (const old of entry.resolvers) old(null);
      entry.texts.push(text);
      entry.msg = msg;
      entry.resolvers = [resolve];
      clearTimeout(entry.timer);
      entry.timer = setTimeout(async () => {
        wecomInbox.delete(key);
        const merged = { ...entry.msg, text: entry.texts.join('\n') };
        try {
          const result = await originalWecomOnMessage(merged);
          for (const r of entry.resolvers) r(result);
        } catch (err) {
          logger.warn(`企微合并消息处理失败：${err?.message || err}`);
          for (const r of entry.resolvers) r(null);
        }
      }, 1800);
      wecomInbox.set(key, entry);
    });
  };
}

const stats = { received: 0, replied: 0, ignored: 0, errors: 0, startedAt: Date.now() };
const activeJobs = new Map();
const docJobs = new Map();
const lastDocTopic = new Map();
const lastWecomFile = new Map();
const pendingBroadcast = new Map();
const lastQQMedia = new Map();

/** 记一个正在执行的长任务（PPT/写歌/翻唱），控制台能看到。 */
function beginJob(kind, label) {
  const id = `${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  activeJobs.set(id, { id, kind, label: String(label || kind).slice(0, 60), startedAt: Date.now() });
  return id;
}

function endJob(id) {
  activeJobs.delete(id);
}

function busyList() {
  return [...activeJobs.values()].map((j) => ({ ...j, elapsedMs: Date.now() - j.startedAt }));
}

/** 包一层：任务结束自动从“正在干活”里移除。 */
function trackJob(label, promise) {
  const id = beginJob('job', label);
  return promise.finally(() => endJob(id));
}
const chatChains = new Map();
const rateBuckets = new Map();
const groupNames = new Map();

// ---------- 工具函数 ----------

function extractMessage(event) {
  const parsed = parseSegments(event.message);
  return parsed;
}

/** 解析 OneBot 消息段：文字、图片、@、引用。 */
function parseSegments(message) {
  const segments = Array.isArray(message) ? message : [];
  const texts = [];
  const images = [];
  const files = [];
  const audios = [];
  const videos = [];
  let stickerCount = 0;
  let mentioned = false;
  let quoteId = '';
  for (const s of segments) {
    if (s.type === 'text') texts.push(s.data?.text ?? '');
    else if (s.type === 'image') {
      images.push({
        url: s.data?.url,
        file: s.data?.file,
        summary: s.data?.summary,
      });
    } else if (s.type === 'file') {
      const name = s.data?.name || s.data?.file || '';
      const isAudio = /\.(mp3|wav|m4a|ogg|amr|silk|flac|aac|opus)$/i.test(String(name));
      const isVideo = /\.(mp4|mov|mkv|avi|webm|flv|wmv|m4v)$/i.test(String(name));
      const isImage = /\.(jpe?g|png|gif|webp|bmp)$/i.test(String(name));
      if (isImage) {
        images.push({
          name,
          url: s.data?.url,
          file: s.data?.file,
          fileId: s.data?.file_id,
          fromFile: true,
        });
      } else {
        const target = isAudio ? audios : isVideo ? videos : files;
        target.push({
          name,
          size: s.data?.size,
          file: s.data?.file,
          file_id: s.data?.file_id,
          url: s.data?.url,
        });
      }
    } else if (s.type === 'video') {
      videos.push({
        name: s.data?.name || 'video.mp4',
        file: s.data?.file,
        url: s.data?.url,
        file_id: s.data?.file_id,
      });
    } else if (s.type === 'record') {
      audios.push({
        name: s.data?.name || 'voice.silk',
        file: s.data?.file,
        url: s.data?.url,
        file_id: s.data?.file_id,
        source: 'record',
      });
    } else if (s.type === 'mface') {
      // QQ 商城表情/表情包：有图就按图识别，没图至少把文字/名字告诉模型
      stickerCount++;
      const label = s.data?.text || s.data?.summary || '';
      const url = s.data?.url || s.data?.emoji_url || '';
      if (url) images.push({ url, stickerLabel: label });
      else texts.push(label ? `[表情包：${label}]` : '[表情包]');
    } else if (s.type === 'face') {
      stickerCount++;
      texts.push('[QQ表情]');
    } else if (s.type === 'at') {
      if (String(s.data?.qq) === String(onebot.selfId)) mentioned = true;
    } else if (s.type === 'reply') {
      quoteId = String(s.data?.id ?? '');
    }
  }
  return { text: texts.join('').trim(), images, files, audios, videos, stickerCount, mentioned, quoteId };
}

/** 被引用/回复的消息里如果有图，取出来一起识别。 */
async function fetchQuoted(quoteId) {
  if (!quoteId) return null;
  try {
    const data = await onebot.call('get_msg', { message_id: Number(quoteId) }, 8000);
    const message = data?.message ?? data?.data?.message ?? data?.messages?.[0]?.message;
    if (!message) return null;
    const parsed = parseSegments(message);
    return parsed.images.length ? parsed : null;
  } catch (err) {
    logger.debug(`读取引用消息失败：${err.message}`);
    return null;
  }
}

function stripWakeWord(text) {
  let out = text;
  for (const w of cfg.chat.group.wakeWords ?? []) {
    if (!w) continue;
    out = out.replace(new RegExp(`^\\s*${escapeRegExp(w)}[，,。.!！~\\s]*`, 'i'), '');
  }
  return out.trim();
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 对方是不是明确在要表情包。 */
function wantsSticker(text) {
  return /(表情包|表情|斗图|贴图)/.test(String(text || ''));
}

/** 对方是不是在点歌/让哼一段。 */
function wantsSing(text) {
  const t = String(text || '');
  return /(唱首歌|唱一段|唱一个|来首歌|哼一段|哼首歌|哼一个|唱两句|sing)/i.test(t);
}

/** 对方是不是要画图。 */
function wantsDraw(text) {
  return /(画一|画个|画只|画张|帮我画|给我画|绘制|来一张|来张图|生成.*图)/.test(String(text || ''));
}

/** 从“画一只在窗台打哈欠的橘猫”里抠出画面描述。 */
function extractDrawPrompt(text) {
  let t = String(text || '').trim();
  t = t.replace(/^(帮我|给我|麻烦|请|能不能|可以)?\s*(画|绘制|生成|来)\s*(一张|张|一只|只|一个|个|幅)?\s*/g, '');
  return t.slice(0, 80) || '一只在海边的小安';
}

/** 按关键词猜一个表情分类，兜底用。 */
function pickStickerCategory(text) {
  const t = String(text || '');
  if (/(生气|气死|烦死|讨厌|滚)/.test(t)) return 'angry';
  if (/(累|困|摆烂|无语|不想动)/.test(t)) return 'tired';
  if (/(难过|伤心|委屈|想哭|呜呜)/.test(t)) return 'sad';
  if (/(害羞|脸红|尴尬|不好意思)/.test(t)) return 'shy';
  if (/(吃|饿|美食|外卖)/.test(t)) return 'eating';
  if (/(害怕|吓|震惊|真的假的)/.test(t)) return 'surprised';
  if (/(喜欢|爱你|贴贴|抱抱)/.test(t)) return 'affection';
  return 'happy';
}

function chatKeyOf(event) {
  return event.message_type === 'group' ? `group:${event.group_id}` : `private:${event.user_id}`;
}

/** 短、没标点、纯文字的私聊消息，先攒一下，避免把一句话拆开答。 */
function shouldBatch(text, isPrivate, hasAttachment = false) {
  if (!isPrivate || hasAttachment) return false;
  const t = String(text || '').trim();
  if (!t || t.startsWith('/')) return false;
  // 太长的单条直接处理，避免把一整段话也拖慢
  if (t.length > 400) return false;
  return true;
}

const QQ_GROUPS_FILE = path.join(DATA_DIR, 'qq-groups.json');
const qqKnownGroups = new Set(
  (() => {
    try {
      const raw = JSON.parse(fs.readFileSync(QQ_GROUPS_FILE, 'utf8'));
      return Array.isArray(raw) ? raw.map(String) : [];
    } catch {
      return [];
    }
  })(),
);
const qqWelcoming = new Set();
let qqGroupSnapshot;
let qqGroupListRequest;

async function qqGroupDirectory(refresh = false) {
  if (!refresh && qqGroupSnapshot && Date.now() - qqGroupSnapshot.at < 60000) return qqGroupSnapshot.groups;
  if (!qqGroupListRequest) {
    qqGroupListRequest = onebot.call('get_group_list', {}, 10000).then(res => {
      const rows = res?.data ?? res;
      if (!Array.isArray(rows)) throw new Error('群列表格式无效');
      const groups = new Map();
      for (const row of rows) {
        const id = String(row.group_id ?? row.groupId ?? '');
        if (!/^\d+$/.test(id)) continue;
        const name = String(row.group_name || row.groupName || row.name || id).trim() || id;
        groups.set(id, { kind: 'group', id, name, aliases: [] });
      }
      qqGroupSnapshot = { groups: [...groups.values()], at: Date.now() };
      return qqGroupSnapshot.groups;
    }).finally(() => { qqGroupListRequest = null; });
  }
  return qqGroupListRequest;
}

function rememberQQGroup(groupId) {
  const id = String(groupId || '').trim();
  if (!id || qqKnownGroups.has(id)) return false;
  qqKnownGroups.add(id);
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(QQ_GROUPS_FILE, JSON.stringify([...qqKnownGroups], null, 2));
  } catch (err) {
    logger.warn(`记录 QQ 群失败：${err.message}`);
  }
  return true;
}

async function welcomeQQGroup(groupId, why = '') {
  const id = String(groupId || '').trim();
  if (!id || qqWelcoming.has(id)) return;
  qqWelcoming.add(id);
  try {
    await onebot.sendGroup(id, [
      '大家好，我是小安 | 智能助手，刚进群',
      '要查资料、看文件、做文档、传话或提醒，@我 或者叫“小安”就行',
      why ? `（${why}）` : '',
    ].filter(Boolean).join('\n'));
    logger.info(`已向 QQ 群 ${id} 自我介绍`);
  } catch (err) {
    logger.warn(`QQ 群 ${id} 自我介绍失败：${err.message}`);
  } finally {
    setTimeout(() => qqWelcoming.delete(id), 60000);
  }
}

function ensureQQGroupSeen(groupId) {
  if (!groupId) return;
  if (rememberQQGroup(groupId)) {
    welcomeQQGroup(groupId).catch(() => {});
  }
}

async function syncQQGroupsOnReady() {
  try {
    const list = await qqGroupDirectory(true);
    const knownBefore = qqKnownGroups.size;
    for (const { id } of list) {
      // 第一次启动不批量欢迎所有群；等群里第一次说话时再自我介绍。
      if (knownBefore === 0) continue;
      const isNew = rememberQQGroup(id);
      if (isNew) welcomeQQGroup(id, '刚被拉进群').catch(() => {});
    }
    logger.info(`QQ 群清单：${list.length} 个（已记录 ${qqKnownGroups.size} 个）`);
  } catch (err) {
    logger.warn(`读取 QQ 群列表失败：${err.message}`);
  }
}

async function syncQQContacts() {
  try {
    const res = await onebot.call('get_friend_list', {}, 10000);
    const list = res?.data ?? res ?? [];
    if (!Array.isArray(list)) return;
    let changed = 0;
    for (const f of list) {
      const uin = f.user_id ?? f.uin ?? f.id;
      const name = String(f.remark || f.nickname || f.name || '').trim();
      if (uin && name) {
        upsertContact(uin, name);
        changed++;
      }
    }
    logger.info(`QQ 好友清单：${changed} 个（已同步当前昵称）`);
  } catch (err) {
    logger.warn(`读取 QQ 好友列表失败：${err.message}`);
  }
}

let qqDirectoryTimer = null;
function startQQDirectorySync() {
  syncQQContacts().catch(() => {});
  syncQQGroupsOnReady().catch(() => {});
  if (qqDirectoryTimer) return;
  qqDirectoryTimer = setInterval(() => {
    syncQQContacts().catch(() => {});
    syncQQGroupsOnReady().catch(() => {});
  }, 30 * 60 * 1000);
  qqDirectoryTimer.unref?.();
}

async function onNotice(event) {
  if (event?.notice_type !== 'group_increase') return;
  const selfId = String(onebot.selfId || '');
  if (!selfId || String(event.user_id || '') !== selfId) return;
  const groupId = String(event.group_id || '');
  if (!groupId) return;
  rememberQQGroup(groupId);
  logger.info(`机器人被拉进 QQ 群：${groupId}`);
  await welcomeQQGroup(groupId, '刚被拉进群');
}

const pendingEvents = new Map();

/** 把私聊里连续发来的消息攒成一条，安静几秒后再处理。 */
function fmtReminderTime(at) {
  return new Date(at).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function tryReminder(text, chatKey) {
  const t = String(text || '').trim();
  if (/(我有哪些提醒|查看提醒|待到的提醒)/.test(t)) {
    const list = listReminders(chatKey);
    if (!list.length) return '现在没有待到的提醒。';
    return (
      '待到的提醒：\n' +
      list
        .slice(-10)
        .map((r) => '· ' + fmtReminderTime(r.dueAt) + ' ' + r.text)
        .join('\n')
    );
  }
  if (/(取消提醒|提醒取消|不用提醒了|取消.*?提醒)/.test(t)) {
    const m = t.match(/取消\s*(.+?)\s*的?\s*提醒/);
    const keyword = m ? m[1].replace(/^(一下|掉|那个|这条|这个)\s*/, '').trim() : '';
    const r = cancelLatestReminder(chatKey, keyword);
    return r ? '取消了：' + r.text : '没有可取消的提醒。';
  }
  if (!/(提醒我|叫我|到点提醒|别忘了)/.test(t)) return '';
  const when = parseWhen(t, new Date());
  if (!when || when.at <= Date.now() + 20000) return '';
  let content = t;
  for (const part of [when.dateText, when.timeText, when.matched]) {
    if (part) content = content.split(part).join('');
  }
  content = content
    .replace(/^(到点)?(提醒我|叫我|别忘了|提醒|记得)\s*/, '')
    .replace(/[，,。！？!?\s]+$/, '')
    .trim();
  if (!content) return '要提醒你什么？';
  addReminder({ chatKey, text: content, dueAt: when.at });
  return '好，' + fmtReminderTime(when.at) + ' 提醒你「' + content + '」。';
}

function enqueueEvent(chatKey, event) {
  const entry = pendingEvents.get(chatKey) || { segments: [], timer: null, askTimer: null, event };
  entry.segments.push(...(event.message || []).filter(Boolean));
  entry.event = event;
  clearTimeout(entry.timer);
  clearTimeout(entry.askTimer);
  const segs = entry.segments;
  const text = segs.filter((s) => s.type === 'text').map((s) => s.data?.text || '').join('').trim();
  const hasPhoto = segs.some((s) => s.type === 'image');
  const hasOther = segs.some((s) => s.type !== 'text' && s.type !== 'image');
  const photoOnly = hasPhoto && !text && !hasOther;

  // 只发照片、还没给指示：先攒着，等用户把照片发完并说要看什么。
  // 20 秒还没有文字指示，再主动问一次。
  if (photoOnly) {
    entry.askTimer = setTimeout(async () => {
      const cur = pendingEvents.get(chatKey);
      if (cur !== entry) return;
      const nowText = entry.segments.filter((s) => s.type === 'text').map((s) => s.data?.text || '').join('').trim();
      if (nowText) return;
      try {
        await sender.send({ key: chatKey, type: 'private', userId: Number(entry.event.user_id) }, {
          bubbles: ['这些照片要我一起看什么？'],
        });
        logger.info(`照片待指示 20 秒，主动问：${chatKey}`);
      } catch (err) {
        logger.warn(`照片待指示提问失败：${err.message}`);
      }
    }, 20000);
    pendingEvents.set(chatKey, entry);
    return;
  }

  const looksDone = /[。！？!?…~]$/.test(text) || text.length >= 60;
  const configured = Number(cfg.chat?.privateBufferMs);
  const delay = configured > 0 ? configured : hasOther ? 2500 : text ? 1200 : 2500;
  entry.timer = setTimeout(() => {
    pendingEvents.delete(chatKey);
    onMessage({ ...entry.event, message: entry.segments, __batch: true }).catch((err) =>
      logger.warn(`合并消息处理失败：${err.message}`),
    );
  }, delay);
  pendingEvents.set(chatKey, entry);
}

const pendingBatches = new Map();
const pendingFiles = new Map();

/** 连续发来的多个 Word/PPT/Excel 攒在一起，只答一次。 */
function enqueueFiles(chatKey, event, segments) {
  const entry = pendingFiles.get(chatKey) || { texts: [], files: [], timer: null, event };
  entry.texts.push(...segments.filter((s) => s.type === 'text'));
  entry.files.push(...segments.filter((s) => s.type === 'file'));
  entry.event = event;
  clearTimeout(entry.timer);
  entry.timer = setTimeout(() => {
    pendingFiles.delete(chatKey);
    const message = [...entry.texts, ...entry.files];
    onMessage({ ...entry.event, message, __batch: true }).catch((err) =>
      logger.warn(`合并文件消息处理失败：${err.message}`),
    );
  }, 2500);
  pendingFiles.set(chatKey, entry);
}

function enqueueBatch(chatKey, event, text) {
  const entry = pendingBatches.get(chatKey) || { texts: [], timer: null, event };
  entry.texts.push(String(text || '').trim());
  entry.event = event;
  clearTimeout(entry.timer);
  const mergedLen = entry.texts.join('').length;
  const last = entry.texts[entry.texts.length - 1] || '';
  // 看起来说完了（有句末标点或已经够长）就早点回；像半句话就多等一会
  const looksDone = /[。！？!?…~]$/.test(last) || mergedLen >= 60;
  const delay = looksDone ? 1400 : 2800;
  entry.timer = setTimeout(() => {
    pendingBatches.delete(chatKey);
    const merged = entry.texts.join('\n');
    onMessage({ ...entry.event, message: [{ type: 'text', data: { text: merged } }], __batch: true }).catch((err) =>
      logger.warn(`合并消息处理失败：${err.message}`),
    );
  }, delay);
  pendingBatches.set(chatKey, entry);
}

function chatOf(event) {
  return event.message_type === 'group'
    ? { type: 'group', groupId: Number(event.group_id), key: `group:${event.group_id}` }
    : { type: 'private', userId: Number(event.user_id), key: `private:${event.user_id}` };
}

function isAdmin(qq) {
  return (cfg.access.adminQQ ?? []).some((x) => String(x) === String(qq));
}

function allowedPrivate(qq) {
  if (cfg.access.mode === 'open') return true;
  if (cfg.access.openPrivate) return true;
  if (isAdmin(qq)) return true;
  if ((cfg.access.privateAllow ?? []).some((x) => String(x) === String(qq))) return true;
  const empty =
    !(cfg.access.adminQQ?.length) && !(cfg.access.privateAllow?.length) && !(cfg.access.groupAllow?.length);
  return Boolean(cfg.access.allowAllWhenEmpty && empty);
}

function allowedGroup(groupId) {
  if (cfg.access.mode === 'open') return true;
  if ((cfg.access.groupAllow ?? []).some((x) => String(x) === String(groupId))) return true;
  const empty =
    !(cfg.access.adminQQ?.length) && !(cfg.access.privateAllow?.length) && !(cfg.access.groupAllow?.length);
  return Boolean(cfg.access.allowAllWhenEmpty && empty);
}

function rateLimited(key) {
  const limit = cfg.chat.rateLimit?.perChatPerMinute ?? 0;
  if (!limit) return false;
  const now = Date.now();
  const bucket = (rateBuckets.get(key) ?? []).filter((t) => now - t < 60000);
  if (bucket.length >= limit) {
    rateBuckets.set(key, bucket);
    return true;
  }
  bucket.push(now);
  rateBuckets.set(key, bucket);
  return false;
}

function runSerial(key, fn) {
  const prev = chatChains.get(key) ?? Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(fn)
    .finally(() => {
      if (chatChains.get(key) === next) chatChains.delete(key);
    });
  chatChains.set(key, next);
  return next;
}

async function groupName(groupId) {
  if (groupNames.has(groupId)) return groupNames.get(groupId);
  try {
    const info = await onebot.call('get_group_info', { group_id: Number(groupId) }, 8000);
    const name = String(info?.group_name ?? '');
    groupNames.set(groupId, name);
    return name;
  } catch {
    groupNames.set(groupId, '');
    return '';
  }
}

// ---------- 管理指令 ----------

const HELP = [
  '可用指令：',
  '/help 看这条说明',
  '/status 查看运行状态',
  '/reset 清空当前会话的记忆',
  '/draw 画一只猫  — 直接出图',
  '/say 你好呀  — 发一条语音',
  '/sing  — 哼一段旋律（唱歌功能）',
  '/song 歌名  — 生成一首完整的歌（Replicate）',
  '/cover  — 把刚发的语音变声（Replicate RVC）',
  '/点歌 小美满  — 从本地曲库找歌并自动翻唱',
  '/翻唱 江南 从「某句歌词」开始  — 指定从哪句开始唱',
  '/说说 主题  — 发一条 QQ 空间说说（自动配图）',
  '/ppt 主题  — 生成一份 PPT（约 12 页）',
  '/word 主题  — 生成一份 Word 文档',
  '/excel 主题  — 生成一份 Excel 表格',
  '/sticker happy  — 发一张表情包（happy/angry/sad/tired…）',
  '/model deepseek-v4-pro  — 切换模型',
].join('\n');

async function handleCommand(chat, text) {
  const [cmd, ...rest] = text.trim().split(/\s+/);
  const arg = rest.join(' ');
  switch (cmd.toLowerCase()) {
    case '/help':
      return HELP;
    case '/status': {
      const s = onebot.status();
      return [
        `连接：${s.connected ? '正常' : '断开'}`,
        `账号：${s.nickname || '-'}（${s.selfId || '-'}）`,
        `模型：${cfg.llm.model}`,
        `收到 ${stats.received} 条，回复 ${stats.replied} 次`,
        `运行 ${Math.round((Date.now() - stats.startedAt) / 60000)} 分钟`,
      ].join('\n');
    }
    case '/reset':
      brain.clearPhotos(chat.key);
      memory.clear(chat.key);
      return '好，之前聊的我都忘了。';
    case '/draw': {
      if (!arg) return '要画什么呀，说个题目。';
      try {
        const prompt = arg;
        const img = await imageGen.generate({ prompt });
        await sender.send(chat, { bubbles: ['画好了。'], images: [img] });
        return '';
      } catch (err) {
        return `画不出来：${err.message}`;
      }
    }
    case '/say': {
      if (!arg) return '要我说什么？';
      try {
        const audio = await tts.synthesize(arg);
        await sender.send(chat, { bubbles: [], voices: [audio] });
        return '';
      } catch (err) {
        return `语音发不出去：${err.message}`;
      }
    }
    case '/点歌':
    case '/cover': {
      if (!voiceConvert.enabled) return '变声服务还没配好。';
      const q = arg;
      if (q && library.enabled) {
        const hits = library.search(q, { limit: 5 });
        if (!hits.length) return `《${q}》我这儿没翻到，换一首？或者我给你写一首。`;
        const hit = hits[0];
        let src = hit.path;
        try {
          if ((cfg.library.maxSeconds ?? 0) > 0) {
            src = await trimAudio(hit.path, cfg.library.maxSeconds, { ffmpeg: cfg.media?.ffmpegPath, tag: 'song' });
          }
        } catch {
          src = hit.path;
        }
        runCoverJob(chat, src, { title: hit.title }).catch(() => {});
        return `找到《${hit.title}》啦，马上开唱～`;
      }
      const recent = lastAudio.get(chat.key);
      if (!recent || Date.now() - recent.at > 30 * 60 * 1000) return '说个歌名（本地曲库里的），或者先发一段音频给我。';
      runCoverJob(chat, recent.path).catch(() => {});
      return '';
    }
    case '/ppt': {
      const topic = arg || '朱元璋生平：从乞丐到开国皇帝';
      trackJob(`PPT：${topic}`, runOfficeJob(chat, { kind: 'ppt', topic, pages: 12, theme: cfg.office?.theme || 'history' })).catch(() => {});
      return '好，PPT 开始做了，一两分钟～';
    }
    case '/excel': {
      const topic = arg || '一周工作安排表';
      trackJob(`表格：${topic}`, runOfficeJob(chat, { kind: 'excel', topic, rows: 10, columns: 5 })).catch(() => {});
      return '好，表格开始做了，半分钟～';
    }
    case '/word': {
      const topic = arg || '工作总结';
      trackJob(`Word：${topic}`, runOfficeJob(chat, { kind: 'docx', topic, sections: 5 })).catch(() => {});
      return '好，Word 开始写了，一会儿发你～';
    }
    case '/说说': {
      if (!qzone?.enabled) return '空间功能没开。';
      qzone
        .postAuto({ topic: arg || '' })
        .then((r) => r && logger.info(`手动说说完成：${r.tid}`))
        .catch((err) => logger.warn(`手动说说失败：${err.message}`));
      return '好，我去发一条～';
    }
    case '/song': {
      if (!songGen.enabled) return '唱歌服务还没配好。';
      const title = arg || '海边的小安';
      const job = {
        title,
        style: 'gentle seaside folk, soft female vocal, acoustic guitar, warm',
        lyrics: `[verse]\n海风把星星吹散\n我在浪里转个圈\n[chorus]\n${title}\n把月光哼成歌`,
        seconds: 30,
      };
      trackJob(`写歌：${job.title || '新歌'}`, runSongJob(chat, job)).catch(() => {});
      return '好，正在写，一两分钟后把成品发给你。';
    }
    case '/sing': {
      try {
        const m = cfg.music || {};
        const min = m.minSeconds ?? 18;
        const max = Math.max(min, m.maxSeconds ?? 30);
        const seconds = min + Math.floor(Math.random() * (max - min + 1));
        const hum = renderHum({ seconds, tempo: m.tempo, noise: m.noise });
        await sender.send(chat, { bubbles: ['给你哼一段。'], voices: [{ file: hum.file, name: hum.name, hum: true }] });
        return '';
      } catch (err) {
        return `哼不出来：${err.message}`;
      }
    }
    case '/sticker': {
      if (!tools.stickerCats.length) return '还没放表情包素材。';
      const ctx = { chatKey: chat.key, images: [], voices: [], memory };
      const msg = await tools.run('send_sticker', { category: arg || 'happy' }, ctx);
      if (ctx.images.length) {
        await sender.send(chat, { bubbles: [], images: ctx.images });
        return '';
      }
      return msg;
    }
    case '/model': {
      if (!arg) return `当前模型：${cfg.llm.model}`;
      cfg.llm.model = arg;
      llm.updateConfig(cfg.llm);
      saveConfig(cfg);
      return `模型换成 ${arg} 了。`;
    }
    default:
      return '';
  }
}

// ---------- 消息处理 ----------

const pick = (list) => list[Math.floor(Math.random() * list.length)];

/** 从话里判断要哪种文档。 */
function wordRequest(message, resolvedTopic) {
  const original = String(message || '').trim();
  const resolved = String(resolvedTopic || '').trim();
  if (!original) return resolved;
  if (!resolved || original.includes(resolved) || /《[^》]+》/.test(original)) return original;
  return original + '\n根据对话补充的主题：' + resolved;
}

function wantDocTypes(text) {
  const t = String(text || '');
  const kinds = [];
  if (/(ppt|幻灯片|演示文稿|课件)/i.test(t)) kinds.push('ppt');
  if (/(excel|表格|清单|统计表|流水表|报价|明细)/i.test(t)) kinds.push('excel');
  if (/(word|文档|报告|方案|资料|材料)/i.test(t)) kinds.push('docx');
  if (/总结/.test(t) && /(写|做|生成|整理成|导出|来一?份|出一?份|写一?份)/.test(t)) kinds.push('docx');
  return [...new Set(kinds)];
}

function wantDocType(text) {
  return wantDocTypes(text)[0] || '';
}

/** 是不是“真的要我做一份文档”，而不是只是提到/回忆某个文件。 */
function wantsDocCreation(text) {
  const t = String(text || '');
  if (!t) return false;
  // 回忆、提问、引用文件：不做
  if (/(记得|还记得|记不记得|我刚才发|我发给|发给你的|你发的|回忆|想起来|有没有收到|看到了吗)/.test(t)) return false;
  // 纯总结/检查/对账，不是“做文件”：不做
  const analysisOnly = /(总结|检查|对账|看看|读一下|分析|核对|对比|整理一下|整理这|整理这些)/.test(t);
  const explicitOutput = /(做成|写成|整理成|汇总成|弄成|搞成|生成|导出|转成|发我|给我|来一?份|来一?个|出一?份|做一个?|写一个?|弄一个?|整一?份?|帮我做|帮我写|做个|写个|生成个)/.test(t);
  if (analysisOnly && !explicitOutput) return false;
  // 口语说法也算：弄个文档、整一份报价、搞个方案、写成文件
  const casual = /(做|写|生成|弄|整|搞|整理|汇总).{0,10}(word|excel|ppt|文档|文件|资料|材料|方案|报告|表格|清单|报价|明细)/i.test(t);
  if (!explicitOutput && !casual) return false;
  return wantDocTypes(t).length > 0;
}


/** 对方是不是在要一段视频（不是自己拍/剪）。 */
function wantsVideoRequest(text) {
  const t = String(text || '');
  if (!/视频/.test(t)) return false;
  if (!/(找|搜|发|来|看|要|给我|整|搬)/.test(t)) return false;
  if (/(拍|剪|做|生成|画|改)/.test(t)) return false;
  return true;
}

/** 从“帮我找个搞笑视频”里抠出“搞笑”。 */
function extractVideoQuery(text) {
  const q = String(text || '')
    .replace(/.*?(找个|找找|搜个|搜一下|搜|发个|来个|要个|给我|找|发|来|看)/, '')
    .replace(/视频.*$/, '')
    .replace(/[，。！？!?、,.\s]/g, '')
    .trim();
  return (q || '搞笑').slice(0, 20);
}

/** 粗暴地抠出文档主题：“帮我做个朱棣生平的PPT” → “朱棣生平”。 */
function extractDocTopic(text, kind) {
  let t = String(text || '').trim();
  t = t.replace(/^(帮我|给我|麻烦|请|能不能|可以|我想|我要)?\s*(做|写|生成|来|整|弄)?\s*(个|一份|一个|份|张)?\s*/g, '');
  t = t.replace(/(的)?\s*(ppt|幻灯片|演示文稿|课件|word|文档|excel|表格|清单|统计表|报告|方案|总结)\s*$/gi, '');
  t = t.replace(/^(ppt|幻灯片|演示文稿|课件|word|文档|excel|表格|清单|统计表)[:：]?\s*/i, '');
  t = t.replace(/^(关于|有关|主题[:：]?)/, '').trim();
  return t.slice(0, 80);
}

const songUsage = new Map();
const activeSongs = new Map();
const coverUsage = new Map();
const lastAudio = new Map();
const voiceClarifications = new VoiceClarifications();
const voiceFollowups = new VoiceFollowups();
const voiceNames = new VoiceNames(path.join(DATA_DIR, 'voice-names.json'));
function rememberVoiceName(key, name, heard) {
  try { voiceNames.add(key, name, heard); return true; }
  catch (err) { logger.warn(`语音人名未能保存：${err.message}`); return false; }
}
const prevAudio = new Map();
const lastVideo = new Map();
const lastCover = new Map();
const lastSent = new Map();
const lastNetNotice = new Map();

/** 模型嘴上答应唱歌却没调工具时，帮它把歌词补出来。 */
async function writeLyrics(theme) {
  try {
    const res = await llm.chat({
      messages: [
        {
          role: 'system',
          content:
            '写一小段中文歌词，用 [verse] 和 [chorus] 分段，8~12 行，口语、有画面感、尽量押韵。' +
            '只输出歌词本身，不要解释，不要标题。',
        },
        { role: 'user', content: String(theme).slice(0, 120) },
      ],
      maxTokens: 500,
      temperature: 0.9,
    });
    return (res.content || '').trim();
  } catch {
    return '';
  }
}

/** 对方是不是要翻唱/变声。 */
function wantsCover(text) {
  return /(翻唱|变声|换声|换音|cover)/i.test(String(text || ''));
}

/** 后台变声，完成后以文件发回。 */
async function runCoverJob(chat, audioPath, opts = {}) {
  const limit = cfg.voice.dailyLimit ?? 10;
  const dayKey = `${chat.key}:${new Date().toISOString().slice(0, 10)}`;
  const used = coverUsage.get(dayKey) ?? 0;
  if (limit > 0 && used >= limit) {
    await sender.send(chat, { bubbles: ['今天变声次数用完啦，明天再来找我玩。'] }).catch(() => {});
    return;
  }
  coverUsage.set(dayKey, used + 1);
  lastCover.set(chat.key, { kind: 'audio', path: audioPath, seconds: opts.seconds || 0 });
  const jid = beginJob('cover', `翻唱：${opts.title || '一段音频'}`);
  try {
    if (!opts.quietAck) {
      await sender.send(chat, { bubbles: [pick(['开嗓中，稍等我一下下～', '正在酝酿情绪，马上开唱～', '清一清嗓子，很快～'])] }).catch(() => {});
    }
    // RVC 只认常规音频：QQ 语音是 SILK，先转 wav 再统一转 mp3
    let sourcePath = audioPath;
    if (/\.silk$/i.test(sourcePath)) {
      try {
        sourcePath = await silkToWav(sourcePath, { python: cfg.office?.pythonPath, tag: 'cover' });
      } catch (err) {
        logger.warn(`翻唱前 SILK 解码失败：${err.message}`);
      }
    }
    sourcePath = await toMp3(sourcePath, { ffmpeg: cfg.media?.ffmpegPath, tag: 'cover' }).catch(() => sourcePath);
    const r = await voiceConvert.convert({
      audioPath: sourcePath,
      customModelUrl: cfg.voice.customModelUrl || undefined,
      voice: cfg.voice.rvcModel,
      pitch: cfg.voice.pitchChange,
    });
    const seconds = opts.seconds || (await probeDuration(r.file, { ffmpeg: cfg.media?.ffmpegPath }));
    const text =
      seconds > 55
        ? pick(['唱好啦，这段有点长，发文件给你～', '录好啦，太长啦塞不进语音条，发文件给你～'])
        : pick(['唱好啦，听听看～', '献唱完毕，怎么样？', '唱完了，快夸我～']);
    const generic = /^(刚刚那段|学你唱|你发的这段|一段音频)$/.test(String(opts.title || ''));
    const coverName = String((generic ? '小安翻唱' : opts.title) || '小安翻唱')
      .replace(/[\\/:*?"<>|]/g, '')
      .slice(0, 40);
    await sender.sendAudio(chat, r.file, `${coverName}.mp3`, text, cfg.voice.sendAsVoice ?? true, seconds);
    memory.append(chat.key, 'assistant', `[我刚翻唱并发送了《${coverName}》的音频文件]`, chat.title);
    lastSent.set(chat.key, { kind: 'cover', title: coverName });
    logMedia({ chatKey: chat.key, direction: 'out', kind: 'audio', name: `${coverName}.mp3`, title: coverName, detail: `${Math.round(seconds)} 秒`, path: r.file });
  } catch (err) {
    logger.warn(`变声失败：${err.message}`);
    await sender.send(chat, { bubbles: [pick(['哎呀，这次没唱成，等会儿再让我试试？', '嗓子卡住了，没唱出来，要不再来一次？'])] }).catch(() => {});
  } finally {
    endJob(jid);
  }
}

/** 后台生成一首歌，完成后以文件形式发回；失败退回哼唱。 */
async function runSongJob(chat, job) {
  job.startedAt = job.startedAt || Date.now();
  const limit = cfg.song.dailyLimit ?? 5;
  const dayKey = `${chat.key}:${new Date().toISOString().slice(0, 10)}`;
  const used = songUsage.get(dayKey) ?? 0;
  if (limit > 0 && used >= limit) {
    await sender.send(chat, { bubbles: ['今天已经唱好多首啦，嗓子要冒烟了，明天再给你唱。'] }).catch(() => {});
    return;
  }
  songUsage.set(dayKey, used + 1);
  activeSongs.set(chat.key, Date.now());
  const songJid = beginJob('song', `写歌：${job.title || '新歌'}`);

  try {
    let song = await songGen.generate(job);
    if (cfg.voice.enabled && cfg.voice.autoConvert) {
      try {
        await sender.send(chat, { bubbles: [pick(['快写好啦，正在顺一遍旋律～', '歌差不多了，就差最后一点～'])] }).catch(() => {});
        song = await voiceConvert.convert({
          audioPath: song.file,
          customModelUrl: cfg.voice.customModelUrl || undefined,
          voice: cfg.voice.rvcModel,
          pitch: cfg.voice.autoConvertPitch,
        });
      } catch (err) {
        logger.warn(`自动变声失败，发原始版本：${err.message}`);
      }
    }
    const title = job.title ? `《${job.title}》` : '新歌';
    const tookSec = Math.round((Date.now() - (job.startedAt || Date.now())) / 1000);
    const lead = tookSec > 120 ? `之前你让我写的${title}好了，听听看～` : `${title}写好啦，听听看～`;
    await sender.sendAudio(chat, song.file, `${title}-${song.seconds || 30}s.mp3`, lead, cfg.song.sendAsVoice ?? 'auto');
    memory.append(chat.key, 'assistant', `[我刚写了一首${title}并发给你了，音频文件]`, chat.title);
    lastSent.set(chat.key, { kind: 'song', title: job.title || '原创' });
    logMedia({ chatKey: chat.key, direction: 'out', kind: 'audio', name: `${title}.mp3`, title: job.title || '原创', detail: `${song.seconds || 30} 秒`, path: song.file });
  } catch (err) {
    logger.warn(`生成歌曲失败：${err.message}`);
    try {
      const hum = renderHum({ seconds: 20, tempo: cfg.music?.tempo, noise: cfg.music?.noise });
      await sender.send(chat, {
        bubbles: ['这次没生成出来，我先哼一段给你垫垫。'],
        voices: [{ file: hum.file, name: hum.name, hum: true }],
      });
    } catch {
      /* ignore */
    }
  } finally {
    activeSongs.delete(chat.key);
    endJob(songJid);
  }
}

/** 从本地曲库唱一首（点歌名 → 定位 → 截取 → 变声）。 */
async function startLibraryCover(chat, hit, { startPhrase = '', requestedSeconds = 0 } = {}) {
  lastCover.set(chat.key, { kind: 'library', title: hit.title, startPhrase, seconds: requestedSeconds });

  let startSec = 0;
  let matchedText = '';
  if (startPhrase && aligner.enabled) {
    await sender.send(chat, { bubbles: [pick(['我去歌词里找一下那句～', '等我对一下歌词…'])] }).catch(() => {});
    try {
      const found = await aligner.findLineStart(hit.path, startPhrase);
      if (found) {
        startSec = found.start;
        matchedText = found.matched;
      }
    } catch (err) {
      logger.warn(`歌词定位失败：${err.message}`);
    }
  }
  logger.info(
    `曲库命中：${hit.artist} - ${hit.title}${startSec ? `（起点 ${startSec.toFixed(1)}s）` : ''}${requestedSeconds ? `（要 ${requestedSeconds} 秒）` : ''}`,
  );

  const target = requestedSeconds || (startSec > 0 ? 50 : (cfg.library.maxSeconds ?? 0));
  let src = hit.path;
  try {
    if (startSec > 0 || target > 0) {
      src = await cutAudioFrom(hit.path, startSec, target, { ffmpeg: cfg.media?.ffmpegPath, tag: 'song' });
    }
  } catch (err) {
    logger.warn(`截取失败，改用原文件：${err.message}`);
    src = hit.path;
  }
  const seconds = await probeDuration(src, { ffmpeg: cfg.media?.ffmpegPath });

  let opening = `找到《${hit.title}》啦～`;
  if (startSec) opening += `就从「${matchedText}」那句开始`;
  else if (startPhrase) opening += '没对上那句，从头唱啦';
  opening += pick(['，激情献唱中', '，那我开唱啦', '，马上安排']);
  if (seconds > 55) opening += '（这段有点长，发文件给你）';

  await sender.send(chat, { bubbles: [opening] }).catch(() => {});
  runCoverJob(chat, src, { title: hit.title, seconds, quietAck: true }).catch((err) => logger.warn(`点歌任务异常：${err.message}`));
}

/** 后台生成 PPT / Word，完成后发文件。 */
async function runOfficeJob(chat, job) {
  const controller = new AbortController();
  docJobs.set(chat.key, { controller, job });
  if (job.topic) lastDocTopic.set(chat.key, job.topic);
  try {
    const doc =
      job.kind === 'docx'
        ? await office.makeDocx({ topic: job.topic, sections: job.sections, signal: controller.signal })
        : job.kind === 'excel'
          ? await office.makeExcel({ topic: job.topic, rows: job.rows, columns: job.columns, signal: controller.signal })
          : await office.makePpt({ topic: job.topic, pages: job.pages, theme: job.theme, withImages: true, signal: controller.signal });
    await sender.sendFile(chat, doc.file, doc.name, pick(['做好啦，看看行不行～', '出炉了，你看看要不要改～']));
    memory.append(chat.key, 'assistant', `[我刚做好并发给你一份文件：${doc.name}]`, chat.title);
    logMedia({ chatKey: chat.key, direction: 'out', kind: 'doc', name: doc.name, path: doc.file });
  } catch (err) {
    if (err.name === 'AbortError' || /aborted|cancel/i.test(err.message)) {
      logger.info('文档任务已取消');
      return;
    }
    logger.warn(`生成文档失败：${err.message}`);
    await sender.send(chat, { bubbles: [pick(['这次没做出来，等会儿再试一次？', '文档卡住了，我再来一次好不好？'])] }).catch(() => {});
  } finally {
    docJobs.delete(chat.key);
  }
}

/** 白名单好友传话时，立刻私聊推给主人。 */
/** 从会话文件里补今天的用户发言（活动日志上线前的也覆盖）。 */
function todaySessionEntries() {
  const root = path.join(DATA_DIR, 'sessions');
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const out = [];
  try {
    for (const f of fs.readdirSync(root)) {
      let s;
      try {
        s = JSON.parse(fs.readFileSync(path.join(root, f), 'utf8'));
      } catch {
        continue;
      }
      const key = String(s.key || '');
      if (!key.startsWith('wecom:')) continue;
      const isGroup = key.startsWith('wecom:group:');
      // 群消息已经由 logActivity 按真实发送者记过；这里再把群 chatid 当“员工”会
      // 在日报里冒出一串 wr0... 的原始 ID。群会话不参与按人汇总。
      if (isGroup) continue;
      const uid = key.split(':').pop();
      const name = wecomUsers.findUser(uid)?.name || uid;
      for (const t of s.turns || []) {
        if (t.role !== 'user' || !t.ts || t.ts < start.getTime()) continue;
        out.push({ userid: uid, name, chattype: 'single', text: t.content });
      }
    }
  } catch {
    /* ignore */
  }
  return out;
}

function mergeDailyEntries(entries) {
  const map = new Map();
  for (const e of entries) {
    const uid = String(e.userid || '');
    const text = String(e.text || '').trim();
    if (!uid || !text) continue;
    if (!map.has(uid)) map.set(uid, { userid: uid, name: e.name || uid, items: [], seen: new Set() });
    const g = map.get(uid);
    if (e.name && e.name !== uid) g.name = e.name;
    if (g.seen.has(text)) continue;
    g.seen.add(text);
    g.items.push(e.chattype === 'group' ? `[群] ${text}` : e.chattype === 'single' ? `[私聊] ${text}` : text);
  }
  return [...map.values()];
}

/** 汇总今天员工的消息与文档，给老板。 */
async function buildDailyDigest() {
  const bossId = String(cfg.wecom?.ownerUserId || process.env.WECOM_OWNER_USERID || '').trim();
  const entries = [
    ...groupToday().flatMap((g) => g.items.map((text) => ({ userid: g.userid, name: g.name, text }))),
    ...todaySessionEntries(),
  ];
  const groups = mergeDailyEntries(entries).filter((g) => g.userid !== bossId);
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const docs = listDocs({ hours: 24, includeSummarized: true }).filter((d) => d.at >= start.getTime());

  // 优先走“原文来源 + 逐字引用 + 结构校验”的汇报。
  // 档案为空或模型两次都不合规时，才回退到旧的 Markdown 日报。
  const botId = process.env.WECOM_BOT_ID || '';
  const archived = listSources(botId, { since: start.getTime() }).filter((s) => s.userid !== bossId);
  if (archived.length) {
    const structured = await writeStructuredReport({
      llm,
      botId,
      sources: archived,
      logger: logger.child('wecom-report'),
    });
    if (structured) return structured.text;
    logger.warn('企微结构化汇报未通过校验，回退旧日报');
  }

  if (!groups.length && !docs.length) return '今天还没有员工消息或文档记录。';

  const records = groups
    .map((g) => `${g.name}（${g.userid}）：\n${g.items.slice(-20).join('\n').slice(0, 1200)}`)
    .join('\n\n');
  const docText = docs.map((d) => `${d.senderName || d.uin} 提交《${d.name}》`).join('\n');

  try {
    const res = await llm.chat({
      model: cfg.office?.model || 'deepseek-flash',
      messages: [
        {
          role: 'system',
          content:
            '你是老板的助理。根据今天的员工消息和提交的文档，写一份中文日报：\n' +
            '1. 按员工分段，每人 2~4 条要点，写清做了什么、进展、需要老板关注的事；\n' +
            '2. 最后一段总体概览，3~4 句；\n' +
            '3. 不要编造，没提到的事不要写；不要提“根据记录”这类话。\n' +
            '直接输出 Markdown。',
        },
        { role: 'user', content: `今天记录：\n${records}\n\n提交的文档：\n${docText || '无'}` },
      ],
      maxTokens: 6000,
      temperature: 0.4,
    });
    const text = String(res.content || '').trim();
    if (text) return text;
  } catch (err) {
    logger.warn(`生成日报失败：${err.message}`);
  }
  return `今天共 ${groups.length} 位同事发言、${docs.length} 份文档，详细内容我没整理出来。`;
}

const qqOwnerSends = new Map();

async function notifyOwnerRelay(item) {
  const ownerId = Number(cfg.access?.ownerQQ || 0);
  if (!ownerId) return false;
  if (qqOwnerSends.has(item.id)) return qqOwnerSends.get(item.id);
  if (!peekPending().some(m => m.id === item.id)) return false;
  const text = `【传话】${item.name || item.from}（${item.from}）：${item.text}`;
  const delivery = onebot.sendPrivate(ownerId, [{ type: 'text', data: { text } }]).then(result => {
    verifyQQMessageReceipt(result);
    markDelivered([item.id]);
    logger.info(`已把传话直接推给主人：${item.from}`);
    return true;
  }).catch(err => {
    if (err.code === 'QQ_RECEIPT_UNKNOWN' || /调用超时|连接已关闭|ECONNRESET|EPIPE/.test(err.message)) {
      markUnconfirmed(item.id);
      err.code = 'QQ_RECEIPT_UNKNOWN';
    }
    throw err;
  }).finally(() => qqOwnerSends.delete(item.id));
  qqOwnerSends.set(item.id, delivery);
  return delivery;
}

/** 白名单里的好友：文件对所有人互转（除了发送者自己）。 */
function forwardTargets(fromUin) {
  const allow = (cfg.access?.privateAllow || []).map(String).filter(Boolean);
  const known = listContacts().map((c) => String(c.uin)).filter(Boolean);
  const list = allow.length ? allow : known;
  const out = new Set(list);
  if (cfg.access?.ownerQQ) out.add(String(cfg.access.ownerQQ));
  out.delete(String(fromUin));
  return [...out].filter(Boolean);
}

/** 员工私发的文档，原样转发给白名单里的其他好友。 */
async function forwardFileToPeers({ fromName, fromUin, filePath, fileName, size }) {
  if (cfg.access?.forwardFiles === false) return 0;
  const targets = forwardTargets(fromUin);
  if (!targets.length) return 0;

  if (size > 50 * 1024 * 1024) {
    for (const target of targets) {
      await onebot
        .sendPrivate(Number(target), [
          {
            type: 'text',
            data: { text: `${fromName || fromUin} 发来一份文件（${Math.round(size / 1024 / 1024)}MB），太大没转发，去他聊天里看吧。` },
          },
        ])
        .catch(() => {});
    }
    return 0;
  }

  const buffer = fs.readFileSync(filePath);
  let sent = 0;
  for (const target of targets) {
    try {
      await onebot.sendPrivate(Number(target), [
        { type: 'text', data: { text: `${fromName || fromUin} 发来一份文件：${fileName}` } },
      ]);
      await onebot.call(
        'upload_private_file',
        { user_id: Number(target), file: `base64://${buffer.toString('base64')}`, name: fileName },
        180000,
      );
      sent++;
      await new Promise((r) => setTimeout(r, 300));
    } catch (err) {
      logger.warn(`转发给 ${target} 失败：${err.message}`);
    }
  }
  logger.info(`文件 ${fileName} 已转发给 ${sent}/${targets.length} 位好友（来自 ${fromName || fromUin}）`);
  return sent;
}

/** 主人让带话时，立刻私聊发给指定好友。 */
async function notifyFriend(uin, text) {
  verifyQQMessageReceipt(await onebot.sendPrivate(Number(uin), [{ type: 'text', data: { text } }]));
  logger.info(`已给 ${uin} 发送传话`);
}

function verifyQQMessageReceipt(result) {
  if (!/^-?\d+$/.test(String(result?.message_id ?? result?.messageId ?? ''))) {
    const error = new Error('QQ 接口未返回消息编号，无法确认送达');
    error.code = 'QQ_RECEIPT_UNKNOWN';
    throw error;
  }
}

function bossAliases() {
  return String(process.env.WECOM_BOSS_ALIASES || '老板,爵士,Pay,主人')
    .split(/[,，]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function wecomFileKey(from,chatid) {
  return JSON.stringify([String(from),String(chatid || '')]);
}

function isBossAlias(name) {
  return bossAliases().includes(String(name || '').trim());
}

function wecomKnownNames() {
  return [...new Set([...wecomUsers.listUsers().map((u) => u.name), ...bossAliases()])];
}

function resolveWecomTarget(name, bossId) {
  if (isBossAlias(name)) return bossId ? { userid: bossId, name: '老板' } : null;
  return wecomUsers.findUser(name);
}

function qqKnownNames() {
  return [...new Set([...listContacts().map((c) => c.name), ...bossAliases()])];
}

function resolveQQTarget(name) {
  if (isBossAlias(name)) {
    const uin = String(cfg.access?.ownerQQ || '');
    return uin ? { uin, name: '主人' } : null;
  }
  return findContact(name);
}

async function handleQQTextRelay({ text, event, chat, isOwner }) {
  const ownerId = String(cfg.access?.ownerQQ || '');
  const contacts = listContacts();
  const owner = contacts.find(c => String(c.uin) === ownerId);
  const targets = [{ kind: 'friend', id: ownerId, name: owner?.name || '老板', aliases: bossAliases() }];
  if (isOwner) {
    for (const c of contacts) {
      if (String(c.uin) !== ownerId) targets.push({ kind: 'friend', id: String(c.uin), name: c.name, aliases: [] });
    }
    try {
      targets.push(...await qqGroupDirectory(/群|小组/.test(text)));
    } catch (err) {
      logger.warn(`QQ 传话读取群列表失败：${err.message}`);
    }
  }
  const media = lastQQMedia.get(chat.key);
  const intent = await understandQQTextRelay(text, {
    targets, llm, now: new Date(), isOwner,
    hasRecentMedia: Boolean(media && Date.now() - media.at < 10 * 60 * 1000),
  });
  if (!intent || intent.defer === 'chat') return intent?.defer || null;
  if (intent.clarification) {
    await sender.send(chat, { bubbles: [intent.clarification] });
    return 'handled';
  }
  const selected = targets.find(t => t.kind === intent.target?.kind && t.id === String(intent.target?.id));
  if (!selected || !String(intent.body || '').trim() || (!isOwner && (selected.kind !== 'friend' || selected.id !== ownerId))) {
    await sender.send(chat, { bubbles: [isOwner ? '请明确收件人的名字或号码，以及要传的原话。' : '请告诉我要转给老板的原话。'] });
    return 'handled';
  }
  const target = selected.kind === 'group'
    ? { group: true, groupId: selected.id, name: selected.name }
    : { uin: selected.id, name: selected.name };
  const job = {
    channel: 'qq', from: String(event.user_id), targets: [target], text: intent.body,
    senderName: relaySenderName(event.user_id, event.sender?.card || event.sender?.nickname, ownerId),
  };
  if (intent.when) {
    const dueAt = Number(intent.when.at);
    if (!Number.isFinite(dueAt) || dueAt <= Date.now()) {
      await sender.send(chat, { bubbles: ['请确认希望我什么时候发送这条消息。'] });
      return 'handled';
    }
    const saved = addJob({ ...job, dueAt, label: intent.body });
    const recorded = listJobs().some(j => j.id === saved.id);
    await sender.send(chat, { bubbles: [recorded ? `好的，${fmtWhen(dueAt)} 发给 ${target.name}。` : '定时任务没有保存成功。'] });
    return 'handled';
  }
  const result = await sendRelayJob(job);
  await sender.send(chat, { bubbles: [result.ok
    ? `已发给 ${target.name}。`
    : `未确认送达 ${target.name}：${result.results[0]?.error || result.summary || '没有收到 QQ 回执'}。`] });
  return 'handled';
}

function splitRelayClauses(text) {
  return String(text || '')
    .split(/\r?\n|[；;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * 最小 relay_batch：一条消息拆成多条文本任务。
 * 支持多个好友 + 共享定时 + 统一回执；群目标和附件绑定暂不放进这一版。
 */
const pendingRelayBatches = new Map();

function parseQQGroupClause(clause) {
  const m = /(?:给|发到|发到群里|在)?\s*([^\s，,。；;：:]{1,20}(?:组|群))\s*(?:只发|发一句|发个|发消息|通知|转告|说|发)\s*[：:]?\s*([\s\S]+)$/.exec(clause);
  if (!m) return null;
  let content = m[2].trim();
  content = content.replace(/[，,；;]\s*(?:不要发附件|不带附件|只发文字|别发附件).*$/, '').trim();
  content = content.replace(/^[“"']|[”"']$/g, '').trim();
  return content ? { name: m[1].trim(), content } : null;
}

async function resolveQQGroupTarget(name) {
  try {
    const res = await onebot.call('get_group_list', {}, 10000);
    const list = res?.data ?? res ?? [];
    if (!Array.isArray(list)) return null;
    const clean = String(name || '').replace(/[“”"'，,。；;：:\s]/g, '');
    const hit = list.find((g) => {
      const n = String(g.group_name || g.name || g.groupName || '').replace(/\s/g, '');
      return n && (n === clean || n.includes(clean) || clean.includes(n));
    });
    if (!hit) return null;
    return { group: true, groupId: String(hit.group_id || hit.groupId), name: hit.group_name || clean };
  } catch (err) {
    logger.warn(`解析 QQ 群失败：${err.message}`);
    return null;
  }
}

function clauseWantsMedia(clause) {
  return /(文件|附件|excel|xlsx|图片|报价明细|表格|这份|这个)/i.test(clause) &&
    !/(不要发附件|不带附件|只发文字|别发附件)/.test(clause);
}

async function executeRelayBatch({ chat, event, jobs }) {
  const author = relaySenderName(event.user_id, event.sender?.card || event.sender?.nickname, cfg.access?.ownerQQ);
  const scheduled = jobs.filter((j) => j.when);
  const immediate = jobs.filter((j) => !j.when);
  const lines = [];
  for (const job of scheduled) {
    addJob({
      channel: 'qq',
      from: String(event.user_id),
      senderName: author,
      targets: job.targets,
      text: job.text,
      media: job.media || null,
      dueAt: job.when.at,
      label: job.text,
    });
    lines.push(`${fmtWhen(job.when.at)} → ${job.targets.map((t) => t.name).join('、')}：${job.text}`);
  }

  let ok = 0;
  let failed = 0;
  const immediateLines = [];
  for (const job of immediate) {
    const result = await sendRelayJob({ ...job, channel: 'qq', from: String(event.user_id), senderName: author });
    for (const entry of result.results) {
      if (entry.ok) ok++;
      else failed++;
      immediateLines.push(entry.target.name + (entry.ok ? '：成功' : '：失败（' + entry.error + '）'));
    }
  }

  const head = scheduled.length
    ? `已排 ${scheduled.length} 条定时：`
    : failed
      ? `发出去了，但有失败：`
      : `已发 ${ok} 条：`;
  const body = [...lines, ...immediateLines].join('\n');
  await sender.send(chat, { bubbles: [head + '\n' + body] });
  logger.info(`复合传话：${scheduled.length} 条定时 / ${ok} 条即时 / ${failed} 条失败`);
}

/**
 * relay_batch：多个好友/群 + 共享定时 + 文本/附件 + 统一回执。
 * 文件晚到时先挂起，收到文件后再执行。
 */
async function handleCompoundRelay({ chat, event, text, isOwner }) {
  const clauses = splitRelayClauses(text);
  if (clauses.length < 2) return false;

  const parsed = [];
  const groupParsed = [];
  const unsupported = [];
  for (const clause of clauses) {
    const cmd =
      parseRelayCommand(clause, { isBoss: isOwner, known: qqKnownNames(), now: new Date() }) ||
      parseRelayToCommand(clause, { now: new Date() });
    if (cmd?.action === 'send' && cmd.names?.length && cmd.content) {
      parsed.push({ clause, cmd });
      continue;
    }
    const gp = parseQQGroupClause(clause);
    if (gp) groupParsed.push({ clause, gp });
    else if (/(?:发|转|传).{0,8}(?:组|群)/.test(clause)) unsupported.push('群聊目标');
  }
  if (!parsed.length && !groupParsed.length) return false;
  if (parsed.length + groupParsed.length < 2) return false;

  const recipients = [...parsed.flatMap(({cmd}) => cmd.names), ...groupParsed.map(({gp}) => gp.name)];
  const mode = await compoundRelayMode(text, recipients, llm);
  if (mode !== 'send') {
    let reply = mode === 'ask'
      ? '这几条是要直接转发，还是只给你看草稿？'
      : '好的，这几条先不发。';
    if (mode === 'draft' && isOwner) {
      try {
        if (!cfg.llm.apiKey) throw new Error('未配置写稿模型');
        reply = '草稿：\n' + await composeMessageDraft(text, llm);
      } catch (err) {
        logger.warn(`QQ 多条传话草稿生成失败：${err.message}`);
        reply = '这几条还没有发送，暂时没能生成完整草稿。';
      }
    }
    await sender.send(chat, {bubbles:[reply]});
    return true;
  }

  const timeNow = new Date();
  const leadingTime = clauses
    .map((clause) => {
      const when = parseWhen(clause, timeNow);
      if (!when) return null;
      const phrase = when.matched || when.timeText || when.dateText || '';
      const at = phrase ? clause.indexOf(phrase) : -1;
      const verbAt = clause.search(/(?:给|发给|转给|传给|发消息|发一句|发个|说一声)/);
      return at >= 0 && (verbAt < 0 || at <= verbAt) ? when : null;
    })
    .find(Boolean);
  const shared =
    parsed.find((x) => x.cmd.isSchedule && x.cmd.when)?.cmd.when || leadingTime || null;
  const jobs = [];
  const missing = [];

  for (const { clause, cmd } of parsed) {
    const targets = [];
    for (const name of cmd.names) {
      const t = resolveQQTarget(name);
      if (!t) missing.push(name);
      else if (!isOwner && t.uin !== String(cfg.access?.ownerQQ || '')) missing.push(name);
      else targets.push(t);
    }
    if (!targets.length) continue;
    const explicitNow = /(现在|立刻|马上)/.test(clause);
    const when = explicitNow ? null : (cmd.isSchedule && cmd.when ? cmd.when : shared);
    jobs.push({
      targets,
      text: cmd.content,
      when: when && when.at > Date.now() + 20000 ? when : null,
      wantsFile: clauseWantsMedia(clause),
    });
  }

  for (const { clause, gp } of groupParsed) {
    if (!isOwner) {
      missing.push(`${gp.name}（员工不能发群）`);
      continue;
    }
    const target = await resolveQQGroupTarget(gp.name);
    if (!target) {
      missing.push(gp.name);
      continue;
    }
    const explicitNow = /(现在|立刻|马上)/.test(clause);
    const when = explicitNow ? null : shared;
    jobs.push({
      targets: [target],
      text: gp.content,
      when: when && when.at > Date.now() + 20000 ? when : null,
      wantsFile: clauseWantsMedia(clause),
    });
  }

  if (!isOwner && (missing.length || unsupported.length)) {
    await sender.send(chat, { bubbles: ['好友只能给老板传话。'] });
    return true;
  }
  if (!jobs.length) return false;

  const media = lastQQMedia.get(chat.key);
  const needsMedia = jobs.some((j) => j.wantsFile);
  if (needsMedia && media?.type !== 'file' && media?.type !== 'image') {
    pendingRelayBatches.set(chat.key, { chat, event, jobs, createdAt: Date.now() });
    await sender.send(chat, {
      bubbles: ['收到。文件还没到，把要发的文件发我，我再按上面的安排发。'],
    });
    logger.info('复合传话等待附件');
    return true;
  }
  if (media && (media.type === 'file' || media.type === 'image')) {
    for (const job of jobs) {
      if (job.wantsFile) job.media = { type: media.type, path: media.path, name: media.name };
    }
  }

  await executeRelayBatch({ chat, event, jobs });
  return true;
}

async function handlePendingRelayFile({ chat, event, files }) {
  const pending = pendingRelayBatches.get(chat.key);
  if (!pending) return false;
  if (Date.now() - pending.createdAt > 10 * 60 * 1000) {
    pendingRelayBatches.delete(chat.key);
    return false;
  }
  const f = files.find(Boolean);
  if (!f) return false;
  try {
    const d = await fileReader.download(onebot, f);
    if (!d?.path) return false;
    pendingRelayBatches.delete(chat.key);
    const media = { type: 'file', path: d.path, name: f.name || '文件' };
    const jobs = pending.jobs.map((job) => (job.wantsFile ? { ...job, media } : job));
    await executeRelayBatch({ chat, event, jobs });
    return true;
  } catch (err) {
    logger.warn(`复合传话附件下载失败：${err.message}`);
    return false;
  }
}

function fmtWhen(at) {
  const d = new Date(at);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const time = d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
  if (sameDay) return `今天 ${time}`;
  return `${d.getMonth() + 1}月${d.getDate()}日 ${time}`;
}

async function sendQQFile(uin, file, name) {
  if (!fs.existsSync(file)) throw new Error('文件不存在');
  const size = fs.statSync(file).size;
  if (size > 50 * 1024 * 1024) throw new Error(`文件超过 50MB（${Math.round(size / 1024 / 1024)}MB）`);
  const buffer = fs.readFileSync(file);
  await onebot.call(
    'upload_private_file',
    { user_id: Number(uin), file: `base64://${buffer.toString('base64')}`, name },
    180000,
  );
}

async function sendQQImage(uin, source, name) {
  let file = String(source || '');
  if (!file) throw new Error('图片不存在');
  if (!/^https?:/i.test(file)) {
    if (!fs.existsSync(file)) throw new Error('图片不存在');
    const size = fs.statSync(file).size;
    if (size > 10 * 1024 * 1024) throw new Error(`图片超过 10MB（${Math.round(size / 1024 / 1024)}MB）`);
    file = `base64://${fs.readFileSync(file).toString('base64')}`;
  }
  await onebot.sendPrivate(Number(uin), [{ type: 'image', data: { file } }]);
}

async function sendQQGroupText(groupId, text) {
  verifyQQMessageReceipt(await onebot.sendGroup(Number(groupId), [{ type: 'text', data: { text } }]));
}

async function sendQQGroupFile(groupId, file, name) {
  if (!fs.existsSync(file)) throw new Error('文件不存在');
  const size = fs.statSync(file).size;
  if (size > 50 * 1024 * 1024) throw new Error(`文件超过 50MB（${Math.round(size / 1024 / 1024)}MB）`);
  const buffer = fs.readFileSync(file);
  await onebot.call(
    'upload_group_file',
    { group_id: Number(groupId), file: `base64://${buffer.toString('base64')}`, name },
    180000,
  );
}

async function sendQQGroupImage(groupId, source, name) {
  let file = String(source || '');
  if (!file) throw new Error('图片不存在');
  if (!/^https?:/i.test(file)) {
    if (!fs.existsSync(file)) throw new Error('图片不存在');
    const size = fs.statSync(file).size;
    if (size > 10 * 1024 * 1024) throw new Error(`图片超过 10MB（${Math.round(size / 1024 / 1024)}MB）`);
    file = `base64://${fs.readFileSync(file).toString('base64')}`;
  }
  await onebot.sendGroup(Number(groupId), [{ type: 'image', data: { file } }]);
}

/** 执行一条定时/群发传话任务。 */
async function sendRelayJob(job) {
  if (job.channel === 'qq' && String(job.from) !== String(cfg.access.ownerQQ) &&
      (!cfg.access.ownerQQ || cfg.relay?.enabled === false ||
       job.targets?.some(target => target.group || String(target.uin) !== String(cfg.access.ownerQQ)))) {
    return { ok: false, results: [], summary: 'QQ 好友只能给老板传话。' };
  }
  const text = job.channel === 'qq' ? attributedRelay(
    job.senderName || relaySenderName(job.from, '', cfg.access?.ownerQQ), job.text,
  ) : job.text;
  const results = [];
  for (const target of job.targets || []) {
    try {
      if (job.channel === 'wecom') {
        if (target.type === 'group') {
          if (job.media?.type === 'image') await wecom.sendImageTo(target.chatid, job.media.path, 'image.jpg');
          else if (job.media?.type === 'file') await wecom.sendFileTo(target.chatid, job.media.path, job.media.name);
          if (job.text) await wecom.sendTo(target.chatid, job.text);
        } else {
          if (job.media?.type === 'image') await wecom.sendImageTo(target.userid, job.media.path, 'image.jpg');
          else if (job.media?.type === 'file') await wecom.sendFileTo(target.userid, job.media.path, job.media.name);
          if (job.text) await wecom.sendTo(target.userid, job.text);
        }
      } else if (target.group) {
        if (job.media) {
          if (job.media.type === 'image') await sendQQGroupImage(target.groupId, job.media.path, job.media.name);
          else await sendQQGroupFile(target.groupId, job.media.path, job.media.name);
        }
        if (text) await sendQQGroupText(target.groupId, text);
      } else {
        if (job.media) {
          if (job.media.type === 'image') await sendQQImage(target.uin, job.media.path, job.media.name);
          else await sendQQFile(target.uin, job.media.path, job.media.name);
        }
        if (text) await notifyFriend(target.uin, text);
      }
      results.push({ target, ok: true });
    } catch (err) {
      results.push({ target, ok: false, error: err?.message || String(err) });
      logger.warn(`定时传话给 ${target.name || target.userid || target.uin} 失败：${err?.message || err}`);
    }
  }
  const ok = results.length > 0 && results.every((r) => r.ok);
  const summary = results
    .map((r) => `${r.target.name || r.target.userid || r.target.uin}：${r.ok ? '已发送' : `失败（${r.error}）`}`)
    .join('；');
  return { ok, results, summary };
}

async function notifyRelayResult(job, result) {
  if (!result || result.ok) return;
  const text = `【定时传话】有发送失败：${result.summary}`;
  try {
    if (job.channel === 'wecom') {
      const bossId = String(cfg.wecom?.ownerUserId || process.env.WECOM_OWNER_USERID || '').trim();
      if (bossId) await wecom.sendTo(bossId, text);
    } else {
      const owner = String(cfg.access?.ownerQQ || '');
      if (owner) await notifyFriend(owner, text);
    }
  } catch {
    /* ignore */
  }
}

/** 确保本地 faster-whisper 服务在跑（不在就拉起来）。 */
async function ensureLocalAsr() {
  const local = cfg.asr?.local;
  if (!local?.enabled) return false;
  if (await localAsrHealthy(local.url)) return true;
  const bin =
    local.pythonPath ||
    cfg.office?.pythonPath ||
    cfg.tts?.pythonPath ||
    process.env.PYTHON_PATH ||
    path.join(process.env.LOCALAPPDATA || '', 'AstrBot', 'backend', 'python', 'python.exe');
  if (!fs.existsSync(bin)) {
    logger.warn(`本地 ASR：找不到 python（${bin}）`);
    return false;
  }
  try {
    const child = spawn(bin, [path.join(ROOT, 'scripts', 'asr_server.py'), String(local.port || 8090)], {
      cwd: ROOT,
      detached: true,
      stdio: 'ignore',
      env: {
        ...process.env,
        HF_ENDPOINT: 'https://hf-mirror.com',
        HF_HUB_DISABLE_XET: '1',
        ASR_MODEL_SIZE: local.model || 'small',
      },
    });
    child.unref();
    logger.info('本地 ASR 服务启动中…');
    for (let i = 0; i < 50; i++) {
      await sleep(1200);
      if (await localAsrHealthy(local.url)) {
        logger.info('本地 ASR 就绪');
        return true;
      }
    }
  } catch (err) {
    logger.warn(`本地 ASR 启动失败：${err.message}`);
  }
  return false;
}

async function onMessage(event) {
  stats.received++;
  if (String(event.user_id) === String(onebot.selfId)) return;

  const { text, images, files, audios, videos, stickerCount, mentioned, quoteId } = extractMessage(event);
  const chat = chatOf(event);
  const isPrivate = event.message_type === 'private';
  const qqFriend = isPrivate && event.sub_type === 'friend';
  const senderName = event.sender?.card || event.sender?.nickname || '';
  const knownContact = isPrivate ? findContact(event.user_id) : null;
  if (senderName) upsertContact(event.user_id, senderName);

  if (isPrivate && !allowedPrivate(event.user_id)) {
    stats.ignored++;
    logger.debug(`忽略未授权私聊 ${event.user_id}`);
    return;
  }
  if (!isPrivate && !allowedGroup(event.group_id)) {
    stats.ignored++;
    logger.debug(`忽略未授权群 ${event.group_id}`);
    return;
  }

  if (isPrivate && cfg.access.autoAcceptFriend && !knownContact && cfg.access.greeting) {
    try {
      await sender.send(chat, { bubbles: [String(cfg.access.greeting)] });
    } catch (err) {
      logger.warn(`新好友欢迎语发送失败：${err.message}`);
    }
  }

  // 文档改需求：先停掉正在做的，再按新格式来
  const voiceKey = JSON.stringify([chat.key, String(event.user_id)]);
  if (!event.__batch && text && !audios.length && !images.length && !files.length && !videos.length &&
      voiceClarifications.pending.has(voiceKey)) {
    const answer = isPrivate ? text : stripWakeWord(text);
    if (voiceClarifications.answer(voiceKey, answer)) return;
    if ((isPrivate || mentioned) && /^(?:嗯|是的?|好的?|对|都不是)[。！!\s]*$/.test(answer.trim())) {
      const label = voiceClarifications.pending.get(voiceKey).field.label;
      await sender.send(chat, { bubbles: [`你可以说“第一个”或“第二个”。都不对的话，告诉我“${label}是……”就行。`] });
      return;
    }
    if (isPrivate || mentioned) voiceClarifications.cancel(voiceKey);
  }
  const msgText = String(text || '');
  if (!event.__batch && text && !audios.length && !images.length && !files.length && !videos.length) {
    const spokenToBot = isPrivate || (cfg.chat.group.replyOnAt && mentioned) ||
      (cfg.chat.group.wakeWords ?? []).some(w => w && text.startsWith(w));
    if (spokenToBot) {
      const input = isPrivate ? text : stripWakeWord(text);
      const register = /^(?:请|帮我)?记住(?:这个)?(?:人名|名字)[：:，, ]*(?:叫|是)?([\p{Script=Han}·]{2,8})[。！!]?$/u.exec(input.trim());
      if (register) {
        const saved=rememberVoiceName(voiceKey,register[1]);
        await sender.send(chat,{bubbles:[saved ? `记住了，写作“${register[1]}”。` : '这次没存上，稍后再试一下。']});
        return;
      }
      const correction = voiceFollowups.handle(voiceKey, input);
      if (correction) {
        if (correction.question) {
          await sender.send(chat, {bubbles:[correction.question]});
        } else {
          if (correction.name) rememberVoiceName(voiceKey, correction.name, correction.heard);
          await runSerial(chat.key, async () => {
            const evidence = await placeEvidence(input, []);
            const context = [correction.context, ...evidence.map(s => `相关地名检索结果：${s.title} ${s.url}`)].join('\n');
            const reply = await brain.respond({chatKey:chat.key, title:isPrivate ? senderName : await groupName(event.group_id),
              userText:context, meta:{scene:isPrivate?'私聊':'群聊',peerName:senderName},replyOnly:true});
            await sender.send(chat, reply);
          });
        }
        return;
      }
    }
  }
  const stopDoc = /(别做|不要做|先不做|停|取消|别弄).{0,6}(ppt|幻灯片|word|文档|excel|表格)/.test(msgText) ||
    /(ppt|幻灯片).{0,6}(别做|不要|停|取消)/.test(msgText) ||
    /^(停|停下|别做了|取消|算了)$/.test(msgText.trim());
  if (stopDoc) {
    const cur = docJobs.get(chat.key);
    if (cur) {
      cur.controller.abort();
      docJobs.delete(chat.key);
      logger.info('收到取消指令，已中止文档任务');
    }
    if (/(word|docx|文档)/i.test(msgText) && /(改|换|还是|重新)/.test(msgText)) {
      const topic = lastDocTopic.get(chat.key) || extractDocTopic(msgText, 'docx') || '本周学习任务';
      trackJob(`文档：docx ${topic}`, runOfficeJob(chat, { kind: 'docx', topic, sections: 5 })).catch((err) =>
        logger.warn(`文档任务异常：${err.message}`),
      );
      await sender.send(chat, { bubbles: ['好，PPT 停了，改做 Word～'] });
      return;
    }
  }

  // 游戏：私聊里开了局就直接按规则处理，不走进普通聊天
  if (isPrivate && !String(text || '').trim().startsWith('/')) {
    const started = games.tryStart(chat.key, text);
    if (started) {
      await sender.send(chat, { bubbles: [started] });
      return;
    }
    const out = games.handle(chat.key, text);
    if (out?.reply) {
      await sender.send(chat, { bubbles: [out.reply] });
      return;
    }
    if (out?.prompt) {
      // 游戏进行中：直接交给模型扮演主持人，不经过点歌/文档/画图这些意图
      const gameReply = await brain.respond({
        chatKey: chat.key,
        title: chat.title,
        userText: `${text}\n\n${out.prompt}`,
        meta: { scene: '私聊', peerName: senderName },
      });
      await sender.send(chat, gameReply);
      return;
    }
  }

  // 私聊消息统一缓冲：连续发多条（文字/图片/文件/语音）合并成一次处理，只回一次
  if (isPrivate && !event.__batch && !String(text || '').trim().startsWith('/')) {
    enqueueEvent(chat.key, event);
    return;
  }

  // 明确说“传给 / 转给 / 发给 某人”：有刚收到的文件就直接转，不经过模型
  // QQ 传话：L2 多收件人 / L3 定时
  let qqRelayChatOnly = false;
  if (isPrivate && !String(text || '').trim().startsWith('/')) {
    const ownerQQ = String(cfg.access?.ownerQQ || '');
    const isOwner = String(event.user_id) === ownerQQ;
    if (isOwner || canRelay(event.user_id, cfg, qqFriend)) {
      if (await handleCompoundRelay({ chat, event, text, isOwner })) return;
      if (text && !images.length && !files.length && !audios.length && !videos.length && !quoteId && !stickerCount) {
        const disposition = await handleQQTextRelay({ text, event, chat, isOwner });
        if (disposition === 'handled') return;
        qqRelayChatOnly = disposition === 'chat';
      }
      const cmd =
        !qqRelayChatOnly && (
          parseRelayCommand(text, { isBoss: isOwner, known: qqKnownNames(), now: new Date() }) ||
          parseRelayToCommand(text, { now: new Date() })
        );
      const accessibleJob = (job) => job.channel === 'qq' && (isOwner || String(job.from) === String(event.user_id));
      if (!/提醒/.test(text) && cmd?.action === 'cancel') {
        const job = cancelLatest(accessibleJob);
        await sender.send(chat, {
          bubbles: [
            job
              ? `取消了：${fmtWhen(job.dueAt)} 给 ${(job.targets || []).map((t) => t.name).join('、')}`
              : '没有待发的定时消息。',
          ],
        });
        return;
      }
      if (!/提醒/.test(text) && cmd?.action === 'list') {
        const jobs = listJobs().filter((j) => accessibleJob(j) && j.status === 'pending');
        await sender.send(chat, {
          bubbles: [
            jobs.length
              ? jobs
                  .map(
                    (j) =>
                      `· ${fmtWhen(j.dueAt)} → ${(j.targets || []).map((t) => t.name).join('、')}：${j.text || ''}`,
                  )
                  .join('\n')
              : '没有待发的定时消息。',
          ],
        });
        return;
      }
      if (cmd?.action === 'send' && cmd.names.length) {
        if (!isOwner && /(?:发给|转发给|转给|传给|告诉|转告|带话|捎句话)/.test(text) &&
            cmd.names.some(name => resolveQQTarget(name)?.uin !== ownerQQ)) {
          await sender.send(chat, { bubbles: ['好友只能给老板传话。'] });
          return;
        }
        const wantsMedia = !cmd.content || /(文件|图片|这份|这个|刚才|附件|材料)/.test(cmd.content);
        let media = null;
        if (!isOwner && files.length === 1 && cmd.names.every(name => resolveQQTarget(name)?.uin === ownerQQ)) {
          try {
            const file = await fileReader.download(onebot, files[0]);
            if (!file?.path) throw new Error();
            media = { type: 'file', path: file.path, name: file.name || files[0].name };
          } catch {
            await sender.send(chat, { bubbles: ['附件没有收到，请重新发送。'] });
            return;
          }
        } else if (wantsMedia) {
          let m = lastQQMedia.get(chat.key);
          const before = m?.at || 0;
          if (!m || Date.now() - before > 5000) {
            for (let i = 0; i < 10; i++) {
              await new Promise((r) => setTimeout(r, 800));
              const nf = lastQQMedia.get(chat.key);
              if (nf && nf.at > before) {
                m = nf;
                break;
              }
            }
          }
          if (m) media = { type: m.type, path: m.path, name: m.name };
        }

        if (cmd.content || media) {
          const targets = [];
          const missing = [];
          for (const n of cmd.names) {
            const t = resolveQQTarget(n);
            if (!t) missing.push(n);
            else if (!isOwner && t.uin !== ownerQQ) missing.push(n);
            else targets.push(t);
          }

          if (!targets.length) {
            if (isOwner && /^(?:发给|转给|传给|转发给)/.test(String(text).trim())) {
              await sender.send(chat, {
                bubbles: [`没找到「${missing.join('、')}」。给我 QQ 号，或让对方先跟我说句话。`],
              });
              return;
            }
          } else if (cmd.isSchedule) {
            const job = addJob({
              senderName: relaySenderName(event.user_id, senderName, ownerQQ),
              channel: 'qq',
              from: String(event.user_id),
              targets,
              text: cmd.content || '',
              media,
              dueAt: cmd.when.at,
              label: cmd.content || media?.name || '传话',
            });
            logger.info(`QQ 定时传话：${job.id} ${fmtWhen(job.dueAt)} → ${targets.map((t) => t.name).join('、')}`);
            await sender.send(chat, {
              bubbles: [
                `好的，${fmtWhen(job.dueAt)} 发给 ${targets.map((t) => t.name).join('、')}` +
                  `${media ? `（带${media.type === 'image' ? '图片' : `《${media.name}》`}）` : ''}。\n要取消就说“取消定时”。`,
              ],
            });
            return;
          } else {
            const sentNames = [];
            for (const t of targets) {
              try {
                if (media) {
                  if (media.type === 'image') await sendQQImage(t.uin, media.path, media.name);
                  else await sendQQFile(t.uin, media.path, media.name);
                }
                if (cmd.content) await notifyFriend(t.uin, attributedRelay(relaySenderName(event.user_id, senderName, ownerQQ), cmd.content));
                sentNames.push(t.name);
              } catch (err) {
                missing.push(`${t.name}（${err.message}）`);
              }
            }
            logger.info(
              `QQ 传话已发送：${sentNames.length}/${targets.length} → ${targets.map((t) => t.name).join('、')}` +
                `${media ? `，附件《${media.name}》` : ''}${missing.length ? `；失败：${missing.join('、')}` : ''}`,
            );
            await sender.send(chat, {
              bubbles: [
                `${sentNames.length ? '已发给 ' + sentNames.join('、') : '未发送'}。${missing.length ? `\n失败：${missing.join('、')}` : ''}`,
              ],
            });
            return;
          }
        }
      }

    }
  }

  const forwardMatch =
    !qqRelayChatOnly && isPrivate && String(event.user_id) === String(cfg.access?.ownerQQ)
      ? /(?:传给|转给|发给)\s*([^\s，。,.!?！？]{1,24})/.exec(String(text || ''))
      : null;
  if (forwardMatch && !files.length) {
    // 刚收到、还没解析的原始文件：只转发，不读正文
    const rawFile = lastQQMedia.get(chat.key);
    if (rawFile?.type === 'file' && Date.now() - rawFile.at < 10 * 60 * 1000) {
      const contact = findContact(forwardMatch[1]);
      if (contact) {
        try {
          await sendQQFile(contact.uin, rawFile.path, rawFile.name);
          await sender.send(chat, { bubbles: [`已发给 ${contact.name}。`] });
          logger.info(`按指令转发原始文件（不解析）：${rawFile.name} → ${contact.name}`);
          lastQQMedia.delete(chat.key);
          return;
        } catch (err) {
          logger.warn(`原始文件转发失败：${err.message}`);
        }
      }
    }
    const doc = latestDoc({ chatKey: chat.key, hours: 0.5 });
    if (doc) {
      try {
        const res = await tools.run('forward_file', { to: forwardMatch[1], file: doc.name }, {
          chatKey: chat.key,
          peerName: senderName,
          files: [],
          images: [],
          voices: [],
        });
        await sender.send(chat, { bubbles: [res] });
        logger.info(`按指令转发：${doc.name} → ${forwardMatch[1]}`);
        return;
      } catch (err) {
        logger.warn(`按指令转发失败：${err.message}`);
      }
    }
  }

  let body = text;

  // 刚收到、还没解析的文件：只有明确要求看内容时才解析
  const pendingRawFile = lastQQMedia.get(chat.key);
  if (isPrivate && !files.length && pendingRawFile?.type === 'file-pending' &&
      Date.now() - pendingRawFile.at < 10 * 60 * 1000 && asksAboutFile(text)) {
    await sender.send(chat, { bubbles: [pendingRawFile.failed ? '上一个附件下载失败，请重新发送文件。' : '我还在接收刚发来的文件，请稍后再问。'] });
    return;
  }
  if (
    isPrivate && !files.length &&
    pendingRawFile?.type === 'file' &&
    Date.now() - pendingRawFile.at < 10 * 60 * 1000 &&
    asksAboutFile(text)
  ) {
    try {
      if (wantsSlideReport(pendingRawFile,text)) {
        const report = await makeSlideReport(pendingRawFile,{python:fileReader.python,llm,model:cfg.llm.visionModel});
        await sender.sendFile(chat,report.path,report.name,undefined,{allowVoiceFallback:false});
        return;
      }
      const r = await fileReader.extractText(pendingRawFile, text);
      const documentImages = r.answer == null ? await fileReader.documentImages(pendingRawFile, text) : [];
      images.push(...documentImages);
      if (r?.ok && r.text) {
        body = `${body}\n【文件内容：${pendingRawFile.name}】\n${r.text}`;
        addDoc({
          uin: String(event.user_id),
          senderName,
          chatKey: chat.key,
          name: pendingRawFile.name,
          filePath: pendingRawFile.path,
          text: r.text,
          chars: r.chars,
          images: documentImages.length,
        });
        if (r.answer != null) {
          await sender.send(chat, { bubbles: [r.answer] });
          return;
        }
      } else {
        body = `${body}\n（这份文件我读不出正文：${r?.error || '格式不支持'}）`;
      }
    } catch (err) {
      logger.warn(`按需解析文件失败：${err.message}`);
      if (wantsSlideReport(pendingRawFile, text)) {
        await sender.send(chat, { bubbles: ['这份 PPT 的逐页报告未能生成或发送。请重新发送逐页识别请求。'] });
        return;
      }
      body = `${body}\n（这份文件读取失败）`;
    }
  }
  if (!isPrivate) {
    ensureQQGroupSeen(event.group_id);
    const hasWake = (cfg.chat.group.wakeWords ?? []).some((w) => w && text.includes(w));
    const addressed = (cfg.chat.group.replyOnAt && mentioned) || hasWake ||
      brain.hasPendingPart(chat.key, event.user_id);
    if (!addressed) {
      const chance = cfg.chat.group.chanceReply ?? 0;
      if (!(chance > 0 && Math.random() < chance)) return;
      logger.info(`群 ${event.group_id} 随机接话`);
    } else if (hasWake) {
      body = stripWakeWord(body);
    }
    if (mentioned) body = stripWakeWord(body);
  }

  // 用户自己说的话：只用来判断意图（点歌/画图/文档…），
  // 后面会把文件正文、图片说明等拼进 body，那些内容不能触发点歌。
  const userSay = String(body || '');
  // 意图判断只看用户这次真正打的字，不要把文件正文/图片说明混进来。
  const intentSay = String(text || '').trim() || userSay;

  // 刚回过一句，紧接着又发一条纯语气/接话式的短句：不单独再回一次。
  {
    const last = sender.lastSent?.get(chat.key);
    if (last && Date.now() - last.at < 15000 && isShortFollowup(intentSay) && !containsQuestion(last.text)) {
      logger.info(`短接话，不单独回：${intentSay.slice(0, 30)}`);
      return;
    }
  }

  // 提醒：确定性解析，避免模型嘴上答应却不登记
  {
    const rem = tryReminder(intentSay, chat.key);
    if (rem) {
      await sender.send(chat, { bubbles: [rem] });
      return;
    }
  }

  // 意图明显不明：只发一个短问，不分析、不猜梗、不谄媚
  if (!images.length && !files.length && !audios.length && !videos.length && isUnintelligible(intentSay)) {
    const reply = pick(['？', '啥意思']);
    logger.info(`意图不明，短问：${intentSay.slice(0, 30)}`);
    await sender.send(chat, { bubbles: [reply] });
    return;
  }

  // 自动记笔记：行程、考试、承诺、偏好这类信息，直接写进长期记忆
  const noteHints = /(下周|这周|本周|明天|后天|周[一二三四五六日天]|考试|截止|ddl|deadline|proposal|presentation|\bpre\b|作业|论文|报告|会议|面试|约好|答应|提醒我|我喜欢|我讨厌|我住|我在准备|养了|生日)/i;
  if (
    noteHints.test(intentSay) &&
    intentSay.length >= 6 &&
    intentSay.length <= 140 &&
    !/^https?:/i.test(userSay) &&
    !/^\/[a-z]/i.test(userSay)
  ) {
    const clean = userSay.replace(/\s+/g, ' ').trim().slice(0, 120);
    try {
      if (memory.addNote(chat.key, clean, chat.title)) logger.info(`自动记笔记：${clean.slice(0, 40)}`);
    } catch {
      /* ignore */
    }
  }

  // 自己没发图，但引用了一张图（常见的“看看这张”用法）
  let effectiveImages = images;

  // 以“文件”形式发来的图片（原图发送）：先下载成本地文件再交给视觉模型
  for (const img of effectiveImages) {
    if (!img?.fromFile) continue;
    if (img.url && /^https?:/i.test(img.url)) continue;
    try {
      const f = await fileReader.download(onebot, {
        name: img.name,
        file: img.file,
        file_id: img.fileId,
        url: img.url,
      });
      img.url = `file:///${f.path.replace(/\\/g, '/')}`;
      logger.info(`图片文件已下载：${f.name}（${Math.round((f.size || 0) / 1024)}KB）`);
      lastQQMedia.set(chat.key, { type: 'image', path: f.path, name: f.name, at: Date.now() });
      logMedia({ chatKey: chat.key, direction: 'in', kind: 'image', name: f.name, path: f.path });
    } catch (err) {
      logger.warn(`图片文件下载失败：${err.message}`);
    }
  }
  if (!effectiveImages.length && quoteId) {
    const quoted = await fetchQuoted(quoteId);
    if (quoted?.images?.length) {
      effectiveImages = quoted.images;
      if (!body) body = quoted.text;
      logger.info(`引用消息里带图，一起识别（${effectiveImages.length} 张）`);
    }
  }

  // 音频文件（.m4a/.mp3 等）：当成“刚发的音频”，翻唱时直接用
  const AUDIO_FILE_RE = /\.(mp3|m4a|wav|flac|ogg|aac|amr|opus|silk)$/i;
  const audioAttachment = (files || []).find((f) => AUDIO_FILE_RE.test(f.name || f.file || ''));
  if (audioAttachment) {
    try {
      const a = await fileReader.download(onebot, audioAttachment);
      const old = lastAudio.get(chat.key);
      if (old) prevAudio.set(chat.key, old);
      lastAudio.set(chat.key, { path: a.path, at: Date.now() });
      logger.info(`收到音频文件：${a.name}（${Math.round((a.size || 0) / 1024)}KB）`);
    } catch (err) {
      logger.warn(`音频文件下载失败：${err.message}`);
    }
  }

  if (files.length && isPrivate && canRelay(event.user_id, cfg, qqFriend) && await handlePendingRelayFile({ chat, event, files })) return;

  // 文件默认只落盘/转发；明确要“总结/看看/解析”才读正文
  // 收到文件就自动读正文；只有“转给某人”才走转发分支，不再先发收件提示。
  const wantsParseFile = files.length > 0 && !forwardMatch;
  if (files.length && !wantsParseFile) {
    const forwardOnly = Boolean(forwardMatch);
    const downloaded = [];
    let currentBatch = {type:'file-pending',at:Date.now()};
    if (files.some(f => f !== audioAttachment)) lastQQMedia.set(chat.key, currentBatch);
    for (const f of files.slice(0, 4)) {
      if (audioAttachment && f === audioAttachment) continue;
      const name = f.name || '文件';
      try {
        const d = await fileReader.download(onebot, f);
        if (d?.path) {
          if (lastQQMedia.get(chat.key) === currentBatch) {
            currentBatch = { type: 'file', path: d.path, name, at: Date.now() };
            lastQQMedia.set(chat.key, currentBatch);
          }
          downloaded.push({ path: d.path, name });
        }
      } catch (err) {
        logger.warn(`文件下载失败：${err.message}`);
      }
    }

    if (!downloaded.length && files.some(f => f !== audioAttachment)) {
      currentBatch.failed = true;
      await sender.send(chat, { bubbles: ['附件下载失败，请重新发送文件。'] });
      return;
    }
    if (forwardOnly) {
      const contact = findContact(forwardMatch[1]);
      if (!contact) {
        await sender.send(chat, { bubbles: [`没找到「${forwardMatch[1]}」。`] });
        return;
      }
      let sent = 0;
      for (const d of downloaded) {
        try {
          await sendQQFile(contact.uin, d.path, d.name);
          sent++;
        } catch (err) {
          logger.warn(`转发文件给 ${contact.name} 失败：${err.message}`);
        }
      }
      await sender.send(chat, {
        bubbles: [sent ? `已发给 ${contact.name}。` : '文件转发失败。'],
      });
      logger.info(`按指令转发文件（不解析）：${downloaded.map((d) => d.name).join('、')} → ${contact.name}`);
      return;
    }

    return;
  }

  // 文件消息：下载下来抽文字，塞进上下文；读不出来也要回应，不能装死
  if (files.length) {
    const chunks = [];
    for (const f of files.slice(0, 4)) {
      if (audioAttachment && f === audioAttachment) continue;
      const name = f.name || '文件';
      try {
        const r = await fileReader.read(onebot, f, text);
        if (r?.path) lastQQMedia.set(chat.key, { type: 'file', path: r.path, name, at: Date.now() });
        if (files.length === 1 && !forwardMatch && wantsSlideReport(r,text)) {
          const report = await makeSlideReport(r,{python:fileReader.python,llm,model:cfg.llm.visionModel});
          await sender.sendFile(chat,report.path,report.name,undefined,{allowVoiceFallback:false});
          return;
        }
        if (r.ok && r.text) {
          chunks.push(`【对方发来的文件：${name}】\n${r.text}`);
        } else {
          chunks.push(`【对方发来的文件：${name}】（我读不出里面的文字：${r.error || '格式不支持'}）`);
        }
        // Word/PPT/Excel 里的图片也抽出来一起看
        let docImages = 0;
        if (/\.(docx|pptx|xlsx)$/i.test(name)) {
          const pics = r.answer == null ? await fileReader.documentImages(r, text) : [];
          docImages = pics.length;
          if (pics.length) {
            effectiveImages = [...effectiveImages, ...pics];
            chunks.push(`（文件里还有 ${pics.length} 张图，已经一起看了）`);
            logger.info(`从 ${name} 抽出 ${pics.length} 张图`);
          }
          logMedia({ chatKey: chat.key, direction: 'in', kind: 'doc', name, detail: `${r.chars || 0} 字 · ${pics.length} 图`, path: r.path, snippet: String(r.text || '').slice(0, 200) });
        } else {
          logMedia({ chatKey: chat.key, direction: 'in', kind: 'doc', name, detail: `${r.chars || 0} 字`, path: r.path, snippet: String(r.text || '').slice(0, 200) });
        }
        if (isPrivate && r.ok) {
          const added = addDoc({
            uin: String(event.user_id),
            senderName,
            chatKey: chat.key,
            name,
            filePath: r.path,
            text: r.text,
            chars: r.chars,
            images: docImages,
          });
          if (added) chunks.push('（这份文件已经放进待汇总箱，老板要汇总时可以用上）');
        }

        // 随文件一起来的“传给某某”，直接转发这份文件
        if (forwardMatch) {
          try {
            const res = await tools.run('forward_file', { to: forwardMatch[1], file: name }, {
              chatKey: chat.key,
              peerName: senderName,
              files: [],
              images: [],
              voices: [],
            });
            await sender.send(chat, { bubbles: [res] });
            logger.info(`按指令转发（随文件）：${name} → ${forwardMatch[1]}`);
            return;
          } catch (err) {
            logger.warn(`随文件转发失败：${err.message}`);
          }
        }

        // 自动转发默认关闭；只有把 access.forwardFiles 设为 true 才会对白名单广播
        if (
          cfg.access?.forwardFiles === true &&
          isPrivate && String(event.user_id) === String(cfg.access.ownerQQ) &&
          /\.(docx|pptx|xlsx|doc|ppt|xls|pdf)$/i.test(name) &&
          r.path &&
          fs.existsSync(r.path)
        ) {
          try {
            logger.info(`收到文档：${name}，准备转发（解析${r.ok ? '成功' : '失败'}）`);
            const size = fs.statSync(r.path).size;
            const sent = await forwardFileToPeers({
              fromName: senderName,
              fromUin: event.user_id,
              filePath: r.path,
              fileName: name,
              size,
            });
            if (sent > 0) chunks.push(`（已转给 ${sent} 位好友）`);
            else logger.info(`没有可转发的对象（白名单为空或只有发送者自己）`);
          } catch (err) {
            logger.warn(`转发文件失败：${err.message}`);
            chunks.push('（文件收到，但转发失败了）');
          }
        }
        if (files.length === 1 && r.answer != null && !forwardMatch) {
          await sender.send(chat, { bubbles: [r.answer] });
          return;
        }
      } catch (err) {
        if (files.length === 1 && !forwardMatch && wantsSlideReport({name}, text)) {
          logger.warn(`逐页报告失败：${err.message}`);
          await sender.send(chat, { bubbles: ['这份 PPT 的逐页报告未能生成或发送。请重新发送逐页识别请求。'] });
          return;
        }
        chunks.push(`【对方发来的文件：${name}】（读取失败：${err.message}）`);
      }
    }
    body = [body, ...chunks].filter(Boolean).join('\n');
  }

  // 音频：下载留存；要翻唱就直接走变声，不进模型
  let audioNote = '';
  let downloadedAudio = '';
  if (audios.length) {
    try {
      const a = await fileReader.download(onebot, audios[0]);
      downloadedAudio = a.path;
      const old = lastAudio.get(chat.key);
      if (old) prevAudio.set(chat.key, old);
      lastAudio.set(chat.key, { path: a.path, at: Date.now() });
      logger.info(`收到音频：${a.name}（${Math.round((a.size || 0) / 1024)}KB）`);
      const audioSeconds = await probeDuration(a.path, { ffmpeg: cfg.media?.ffmpegPath }).catch(() => 0);
      logMedia({
        chatKey: chat.key,
        direction: 'in',
        kind: 'audio',
        name: a.name,
        detail: `${Math.round(audioSeconds)} 秒`,
        path: a.path,
      });
      if (audioSeconds > 30) {
        // 长音频多半是歌/音乐，不是说话，别硬转写（会转成乱码）
        audioNote = `[对方发来一段约 ${Math.round(audioSeconds)} 秒的音频/歌曲，没有转写]`;
      } else if (wantsCover(userSay)) {
        audioNote = '[对方发来一段音频/语音]';
      } else {
        await sender.send(chat, { bubbles: [pick(['我听听…', '稍等，我听一下～', '唔，让我听清…'])] }).catch(() => {});
        try {
          let asrSource = a.path;
          if (/\.silk$/i.test(a.path) || /\.silk$/i.test(a.name || '')) {
            try {
              asrSource = await silkToWav(a.path, { python: cfg.office?.pythonPath, tag: 'voice' });
              logger.info('SILK 语音已转成 wav');
            } catch (err) {
              logger.warn(`SILK 转码失败：${err.message}`);
            }
          }
          const asrPath = await toMp3(asrSource, { ffmpeg: cfg.media?.ffmpegPath, tag: 'voice' }).catch(() => asrSource);
          let transcript = '';
          let questions = [];
          let readings = [];
          let primary = [];
          // 优先用本地小模型（2~3 秒），不可用再走云端
          try {
            if (cfg.asr?.local?.enabled && (await localAsrHealthy(cfg.asr.local.url))) {
              const result = await localTranscribe(asrPath, { url: cfg.asr.local.url });
              transcript = result.text;
              questions = result.questions;
              readings = result.readings;
              primary = result.primary;
              // 粤语：识别结果里出现粤语用字，就按粤语再认一遍
              if (transcript && /(嘅|咗|唔|係|佢|哋|乜|咁|喺|嚟|冇|畀|睇|啲|嗰)/.test(transcript)) {
                try {
                  const yue = await localTranscribe(asrPath, { url: cfg.asr.local.url, language: 'yue' });
                  if (yue.text && yue.text.length >= transcript.length * 0.6) {
                    transcript = yue.text;
                    questions = yue.questions;
                    readings = yue.readings;
                    primary = [];
                    logger.info('检测到粤语，已用粤语模型重认');
                  }
                } catch (err) {
                  logger.warn(`粤语重认失败：${err.message}`);
                }
              }
            }
          } catch (err) {
            logger.warn(`本地转写失败：${err.message}`);
          }
          if (!transcript) {
            try {
              transcript = await aligner.transcribeFast(asrPath);
            } catch (err) {
              logger.warn(`快速转写失败，改用逐字识别：${err.message}`);
              const words = await aligner.wordsFor(asrPath);
              transcript = words.map((w) => w.word).join('').replace(/\s+/g, '');
            }
          }
          const allFields = questions;
          questions = conversationalFields(transcript, allFields);
          const deferred = allFields.filter(f => !questions.includes(f)).map(f=>({...f}));
          if (transcript && !questions.length && voiceClarifications.answer(voiceKey, transcript)) return;
          const python=cfg.asr?.local?.pythonPath || cfg.office?.pythonPath || process.env.PYTHON_PATH ||
            path.join(process.env.LOCALAPPDATA || '', 'AstrBot/backend/python/python.exe');
          const confirmedWords=[];
          let preview, review={status:'keep'};
          if(transcript && primary.length && cfg.asr?.sentenceReview!==false) {
            try {
              const normalized=OpenCC.Converter({from:'tw',to:'cn'})(transcript.trim());
              const previewFields=questions.length?allFields.filter(f=>f.label==='用词' || !questions.includes(f)):deferred;
              preview=await resolveVoiceVocabulary(voiceNames,voiceKey,normalized,previewFields,undefined,{python,readings,primary});
              review=await reviewSentence(llm,preview.text,primary,{listen:()=>listenAgain(asrPath,python)});
              if(!questions.length && !preview.geoQuestions.length) review=await reviewAmbiguity(llm,preview.text,primary,review);
            } catch {
              logger.warn('语音整句复核不可用，沿用现有转写和追问');
            }
          }
          if (transcript && questions.length) {
            transcript = await voiceClarifications.confirm(voiceKey, transcript, questions,
              question => sender.send(chat, { bubbles: [question] }),
              (field, value) => {
                shiftDeferredFields(deferred,field,value);
                confirmedWords.push(value,...field.options);
                if (field.label === '名字') rememberVoiceName(voiceKey,value,field.options[0]);
              });
            if (transcript === null) return;
          } else if (transcript) {
            voiceClarifications.cancel(voiceKey);
          }
          transcript = String(transcript || '').trim();
          if (transcript) {
            try {
              transcript = OpenCC.Converter({ from: 'tw', to: 'cn' })(transcript);
            } catch {
              /* 转换失败就用原文 */
            }
          }
          if (transcript) {
            const vocabulary = (!questions.length && preview) || await resolveVoiceVocabulary(voiceNames,voiceKey,transcript,deferred,undefined,
              {python:cfg.asr?.local?.pythonPath || cfg.office?.pythonPath, readings:questions.length ? [] : readings,
               primary,confirmed:confirmedWords});
            const protectedWords=[...confirmedWords,...vocabulary.placeEdits.map(e=>e.value),...vocabulary.culturalEdits.map(e=>e.value),...vocabulary.nameEdits.map(e=>e.value),...vocabulary.names,...vocabulary.geoQuestions.flatMap(f=>f.options)];
            const revised=applyBusinessSentenceReview(review,vocabulary.text,{primary,allowQuestion:!questions.length,
              protectedWords,pendingLocation:vocabulary.geoQuestions.length>0});
            transcript = revised.text;
            const followups=vocabulary.geoQuestions.length?vocabulary.geoQuestions:revised.field?[revised.field]:[];
            if (!questions.length && followups.length) {
              transcript = await voiceClarifications.confirm(voiceKey,transcript,followups,
                question=>sender.send(chat,{bubbles:[question]}));
              if (transcript===null) return;
            }
            audioNote = `[对方语音转写] ${transcript}`;
            voiceFollowups.remember(voiceKey, transcript);
            const names = vocabulary.names;
            if (names.length) audioNote += '\n本次对话已确认过的相关人名写法：' + names.join('、') + '。结合人物身份选用。';
            for (const f of deferred) {
              if (vocabulary.culturalEdits.some(e => e.start < f.end && f.start < e.end)) continue;
              audioNote += '\n同一处的识别候选：' + f.options.join(' / ') + '。结合整句和上文理解，直接接话。';
            }
            const places = vocabulary.places;
            if (places.length) audioNote += '\n专名检索来源（结合语音上下文核对）：' + places.map(p=>p.title + ' ' + p.url).join('；');
            logger.info(`语音转写：${transcript.slice(0, 60)}`);
          } else {
            await sender.send(chat, { bubbles: ['这条语音我没听清，可以再说一遍，或者打字告诉我吗？'] });
            return;
          }
        } catch (err) {
          logger.warn(`语音转写失败：${err.message}`);
          await sender.send(chat, { bubbles: ['这条语音没能转成文字，麻烦再发一次，或者打字告诉我。'] });
          return;
        }
      }
    } catch (err) {
      audioNote = '（对方发来音频，但下载失败）';
      logger.warn(`音频下载失败：${err.message}`);
    }
  }

  // 视频：下载留存，要翻唱就从里面抽音轨
  let videoNote = '';
  let downloadedVideo = '';
  if (videos.length) {
    try {
      const v = await fileReader.download(onebot, videos[0]);
      downloadedVideo = v.path;
      lastVideo.set(chat.key, { path: v.path, at: Date.now() });
      videoNote = '[对方发来一段视频]';
      logger.info(`收到视频：${v.name}（${Math.round((v.size || 0) / 1024)}KB）`);
      logMedia({ chatKey: chat.key, direction: 'in', kind: 'video', name: v.name, path: v.path });
      try {
        const frame = await extractFrame(v.path, { ffmpeg: cfg.media?.ffmpegPath, tag: 'frame' });
        const caption = await brain.describeImages([{ file: frame }]);
        if (caption) {
          videoNote += ` 画面：${caption.replace('[对方发来的图片]', '').trim()}`;
          logger.info('视频画面已识别');
        }
      } catch (err) {
        logger.warn(`视频抽帧/识别失败：${err.message}`);
      }
    } catch (err) {
      videoNote = '（对方发来视频，但下载失败）';
      logger.warn(`视频下载失败：${err.message}`);
    }
  }

  // 点歌名：从本地曲库里找，找到就自动翻唱
  const requestedSeconds = /(翻唱|点歌|唱|听|只要)/.test(userSay) ? parseDuration(body) : 0;
  const coverReq = parseCoverRequest(userSay);
  const songQuery = coverReq.title;
  const correction = isCorrection(userSay);

  // 用户说“不是这首/不对”：换下一首或让他确认，别直接放弃
  if (correction) {
    const last = lastCover.get(chat.key);
    if (last?.kind === 'library') {
      const next = library.search(last.title, { limit: 3, excludeTitle: last.title });
      if (next.length) {
        await sender.send(chat, {
          bubbles: [`不是这首呀，那换成《${next[0].title}》${next[0].artist ? `（${next[0].artist}）` : ''}试试～`],
        }).catch(() => {});
        await startLibraryCover(chat, next[0], { startPhrase: last.startPhrase || '', requestedSeconds: last.seconds || 0 });
        return;
      }
      const all = library.search(last.title, { limit: 3 });
      if (all.length) {
        const names = all.map((h) => `${h.artist || '未知'}《${h.title}》`).slice(0, 3).join('、');
        await sender.send(chat, { bubbles: [`我搜到这些：${names}。你说的是哪一个？`] }).catch(() => {});
        return;
      }
    }
  }

  // “我怎么唱你就怎么唱/学我唱/照我这样唱”：让你模仿他的唱法，不是歌名
  const imitate = /(怎么唱你就怎么唱|我唱一句你唱一句|学我唱|照我(这样|那样)唱|跟着我唱|按我唱|模仿我|像我(这样|那样)唱|跟我唱)/.test(
    body,
  );
  if (imitate && !correction) {
    const rec = downloadedAudio
      ? { path: downloadedAudio, at: Date.now() }
      : lastAudio.get(chat.key) || prevAudio.get(chat.key);
    if (rec && Date.now() - rec.at < 60 * 60 * 1000) {
      trackJob('翻唱：学你唱', runCoverJob(chat, rec.path, { title: '学你唱' })).catch((err) =>
        logger.warn(`模仿翻唱异常：${err.message}`),
      );
      return;
    }
  }

  // 自己发了音频 + 说“翻唱”：默认唱他发的这段，不要跑去曲库（除非明确带书名号）
  if (downloadedAudio && /(翻唱|学我|照我|跟我唱)/.test(userSay) && !/[《》]/.test(userSay)) {
    trackJob('翻唱：你发的这段', runCoverJob(chat, downloadedAudio, { title: '你发的这段' })).catch((err) =>
      logger.warn(`翻唱当前音频异常：${err.message}`),
    );
    return;
  }

  // “翻唱我刚刚唱的/上面那段”：这不是歌名，直接用最近发来的音频
  const refersToRecent = /(我(刚|刚才|刚刚)|刚刚|刚才|上面|这段|那条|这版|我的声音)/.test(userSay);
  if (coverReq.coverIntent && refersToRecent && !correction) {
    const probe = songQuery ? library.search(songQuery, { limit: 1 }) : [];
    if (!probe.length) {
      const rec = lastAudio.get(chat.key) || prevAudio.get(chat.key);
      if (rec && Date.now() - rec.at < 60 * 60 * 1000) {
        trackJob('翻唱：刚刚那段', runCoverJob(chat, rec.path, { title: '刚刚那段' })).catch((err) =>
          logger.warn(`翻唱刚发的音频失败：${err.message}`),
        );
        return;
      }
    }
  }

  // “这是你唱的你还记得吗”= 回忆，不是点歌
  const isRecallQuestion =
    /(你还记得|记得吗|记不记得|是不是你(唱|发)|你唱过|你发过|你刚才唱|这不是你唱的)/.test(userSay) &&
    !/(唱一|唱首|翻唱|点歌|再来|唱给我)/.test(userSay);
  if (isRecallQuestion) {
    const sent = lastSent.get(chat.key);
    if (sent?.title) {
      body += `\n[系统提示：你刚给对方发过${sent.kind === 'song' ? '一首原创歌' : '一段翻唱'}《${sent.title}》，他是在问你记不记得，别当成点歌]`;
    }
  }

  if (songQuery && coverReq.coverIntent && library.enabled && !isRecallQuestion) {
    let hits = library.search(songQuery, { limit: 5, artist: coverReq.artist });
    if (!hits.length && coverReq.artist) hits = library.search(songQuery, { limit: 5 });
    if (!hits.length) {
      const short = songQuery.split(/[\s，,。.!！?？]/)[0];
      if (short && short !== songQuery) hits = library.search(short, { limit: 5, artist: coverReq.artist });
    }
    if (hits.length) {
      await startLibraryCover(chat, hits[0], { startPhrase: coverReq.startPhrase, requestedSeconds });
      return;
    }
    if (songQuery.length >= 2) {
      const songLabel = coverReq.artist ? `${coverReq.artist}的《${songQuery}》` : `《${songQuery}》`;
      if (coverReq.artist) {
        const byArtist = library.search(coverReq.artist, { limit: 5 });
        const names = byArtist.map((h) => `《${h.title}》`).slice(0, 3);
        if (names.length) {
          await sender.send(chat, {
            bubbles: [`${songLabel}我这儿没有呀。不过${coverReq.artist}的我存了${names.join('、')}，想听哪首？`],
          }).catch(() => {});
          return;
        }
      }
      const lines = [
        `${songLabel}我翻了一圈没翻到…要不换一首？或者我给你写一首同味道的原创？`,
        `唔，${songLabel}不在我曲库里诶。要不换一首？或者我现写一首类似的给你听？`,
        `找了一圈，${songLabel}没存下来，有点可惜～要不我给你写一首同味道的原创？`,
        `${songLabel}我暂时唱不了，曲库没这首。要不我给你写一首相似的？`,
        `哎，${songLabel}这首我这儿还没有。你先换一首？或者我现写一首给你？`,
      ];
      await sender.send(chat, { bubbles: [pick(lines)] }).catch(() => {});
      return;
    }
  } else if (coverReq.startPhrase && library.enabled) {
    // 只说了“从某句开始唱”、没带歌名：接着上一首
    const last = lastCover.get(chat.key);
    if (last?.kind === 'library') {
      const hits = library.search(last.title, { limit: 3 });
      if (hits.length) {
        await startLibraryCover(chat, hits[0], { startPhrase: coverReq.startPhrase, requestedSeconds });
        return;
      }
    }
  }

  // “再做一遍/重来/再来唱”：没带歌名时，重复上一次翻唱（音频优先）
  if (
    !songQuery &&
    /(再做一遍|再试一次|重来|再唱一次|重新唱|再来一遍|再做一次|再试一下|再来唱|再唱|继续唱|接着唱|还唱)/.test(userSay)
  ) {
    const last = lastCover.get(chat.key);
    if (last?.kind === 'library') {
      const hits = library.search(last.title, { limit: 3 });
      if (hits.length) {
        await startLibraryCover(chat, hits[0], { startPhrase: last.startPhrase || '', requestedSeconds: last.seconds || 0 });
        return;
      }
    } else if (last?.kind === 'audio' && last.path && fs.existsSync(last.path)) {
      trackJob('翻唱：再来一遍', runCoverJob(chat, last.path, { seconds: last.seconds || 0, title: '刚刚那段' })).catch((err) =>
        logger.warn(`重试变声异常：${err.message}`),
      );
      return;
    } else {
      const rec = lastAudio.get(chat.key);
      if (rec && Date.now() - rec.at < 60 * 60 * 1000) {
        trackJob('翻唱：刚刚那段', runCoverJob(chat, rec.path, { title: '刚刚那段' })).catch((err) =>
          logger.warn(`继续翻唱异常：${err.message}`),
        );
        return;
      }
    }
  }

  if (wantsCover(userSay) && !isRecallQuestion) {
    let src = downloadedAudio;
    let fromVideo = false;
    if (!src && downloadedVideo) {
      try {
        await sender.send(chat, { bubbles: ['收到视频，我先把音轨抽出来～'] }).catch(() => {});
        src = await extractAudio(downloadedVideo, { ffmpeg: cfg.media?.ffmpegPath, tag: 'fromvideo' });
        fromVideo = true;
      } catch (err) {
        logger.warn(`抽音轨失败：${err.message}`);
        await sender.send(chat, { bubbles: [`这个视频里没找到能用的声音：${err.message.slice(0, 60)}`] });
        return;
      }
    }

    if (!src) {
      const recentAudio = lastAudio.get(chat.key);
      if (recentAudio && Date.now() - recentAudio.at < 30 * 60 * 1000) src = recentAudio.path;
    }
    if (!src) {
      const recentVideo = lastVideo.get(chat.key);
      if (recentVideo && Date.now() - recentVideo.at < 30 * 60 * 1000) {
        try {
          src = await extractAudio(recentVideo.path, { ffmpeg: cfg.media?.ffmpegPath, tag: 'fromvideo' });
          fromVideo = true;
        } catch (err) {
          logger.warn(`抽音轨失败：${err.message}`);
        }
      }
    }

    if (!src) {
      await sender.send(chat, { bubbles: ['先发一段语音、一个视频或 mp3 给我，我才能帮你变声呀。'] });
      return;
    }
    if (requestedSeconds > 0) {
      try {
        src = await trimAudio(src, requestedSeconds, { ffmpeg: cfg.media?.ffmpegPath, tag: 'cut' });
      } catch (err) {
        logger.warn(`裁剪失败：${err.message}`);
      }
    }
    const seconds = await probeDuration(src, { ffmpeg: cfg.media?.ffmpegPath });
    lastCover.set(chat.key, { kind: 'audio', path: src, seconds: requestedSeconds || 0 });
    logger.info(`开始变声（来源：${fromVideo ? '视频音轨' : '音频'}，约 ${Math.round(seconds)} 秒）`);
    runCoverJob(chat, src, { seconds }).catch((err) => logger.warn(`变声任务异常：${err.message}`));
    return;
  }

  if (audioNote) body = [body, audioNote].filter(Boolean).join('\n');
  if (videoNote) body = [body, videoNote].filter(Boolean).join('\n');

  // 问“写好了吗”时告诉模型真实状态，避免它继续演
  if (/(写好了吗|唱好了吗|写完了吗|写好了没|唱好了没|好了吗)/.test(userSay)) {
    const active = activeSongs.get(chat.key);
    body += active
      ? '\n[系统提示：这首歌确实还在生成中，还没好，可以安抚对方再等等]'
      : '\n[系统提示：目前并没有在生成歌曲，别装作在写；可以问对方想听什么，或直接开始写]';
  }

  // 主人来了：把别人托她传的话带进上下文
  const ownerId = String(cfg.access?.ownerQQ || '');
  if (isPrivate && ownerId && String(event.user_id) === ownerId) {
    for (const item of peekPending().slice(0, 5)) {
      try { await notifyOwnerRelay(item); }
      catch (err) { logger.warn(`补送 QQ 传话未确认：${err.message}`); }
    }
  }

  if (!body && !effectiveImages.length) return;
  if (rateLimited(chat.key)) {
    logger.warn(`${chat.key} 触发频率限制，跳过`);
    return;
  }

  const senderInfo = event.sender ?? {};
  const peerName = String(senderInfo.card || senderInfo.nickname || event.user_id);
  const meta = {
    scene: isPrivate ? '私聊' : '群聊',
    qqFriend,
    senderId: event.user_id,
    peerName: isPrivate ? peerName : `${peerName}（群友）`,
    groupName: isPrivate ? '' : await groupName(event.group_id),
  };

  const noAdminConfigured = (cfg.access.adminQQ ?? []).length === 0;
  if (isPrivate && body.startsWith('/') && (isAdmin(event.user_id) || noAdminConfigured)) {
    const reply = await handleCommand(chat, userSay);
    if (reply) await sender.send(chat, { bubbles: [reply] });
    return;
  }

  await runSerial(chat.key, async () => {
    try {
      logger.info(`收到 ${chat.key}：${body.slice(0, 60)}${effectiveImages.length ? ` [图片x${effectiveImages.length}]` : ''}`);
      const isOwnerChat = chat.key === `private:${cfg.access?.ownerQQ || ''}`;
      const mediaDigest = formatMediaDigest(chat.key);
      if (mediaDigest) body += `\n\n${mediaDigest}`;
      let result = await brain.respond({
        chatKey: chat.key,
        title: isPrivate ? `私聊 ${peerName}` : meta.groupName || `群 ${event.group_id}`,
        userText: body,
        images: effectiveImages,
        imageDescription: userSay,
        replyOnly: qqRelayChatOnly,
        meta,
        onProgress: async (ev) => {
          if (ev.type === 'draw_start') {
            const ack = ['等我一下，我画给你。', '好，我这就画，稍等一下。', '唔，给我一点时间，马上画。'];
            await sender.send(chat, { bubbles: [ack[Math.floor(Math.random() * ack.length)]] });
          }
        },
      });
      // 兜底：对方让唱歌、模型却没哼，就替它补一段旋律
      if (wantsSing(userSay) && !(result.voices ?? []).length) {
        try {
          const m = cfg.music || {};
          const min = m.minSeconds ?? 18;
          const max = Math.max(min, m.maxSeconds ?? 30);
          const seconds = min + Math.floor(Math.random() * (max - min + 1));
          const hum = renderHum({ seconds, tempo: m.tempo, noise: m.noise });
          result = { ...result, voices: [...(result.voices ?? []), { file: hum.file, name: hum.name, hum: true }] };
          logger.info(`模型没哼歌，兜底补了一段 ${seconds} 秒旋律`);
        } catch (err) {
          logger.warn(`兜底哼唱失败：${err.message}`);
        }
      }

      // 兜底：对方要表情包（或发了表情包来斗图）、模型却没发，就替它补一张
      const wantSticker = wantsSticker(userSay) || stickerCount > 0;
      if (wantSticker && tools.stickerCats.length && !(result.images ?? []).some((i) => i.sticker)) {
        const category = pickStickerCategory(userSay);
        const ctx = { chatKey: chat.key, images: [], voices: [], memory };
        await tools.run('send_sticker', { category }, ctx);
        if (ctx.images.length) {
          logger.info(`模型没发表情包，兜底补了一张（${category}）`);
          result = { ...result, images: [...(result.images ?? []), ...ctx.images] };
        }
      }
      // 对方要“发条语音/说句话”，但模型没调 send_voice：用回复正文合成一条语音补上（必须在发送前）
      const wantsVoice = /(发条?语音|来条?语音|说句话|说句|用语音|语音说|发语音)/.test(userSay);
      if (wantsVoice && !(result.voices ?? []).length && cfg.tts?.enabled && tts) {
        const spoken = (result.bubbles ?? [])
          .join('，')
          .replace(/（[^）]*）/g, '')
          .replace(/\([^)]*\)/g, '')
          .slice(0, 120);
        if (spoken) {
          try {
            const audio = await tts.synthesize(spoken);
            result = { ...result, voices: [{ ...audio, fallback: true }] };
            logger.info('模型没发语音，已按回复内容补一条语音');
          } catch (err) {
            logger.warn(`补语音失败：${err.message}`);
          }
        }
      }

      // 兜底：对方要画图，模型却没调 draw_image
      if (wantsDraw(userSay) && !(result.images ?? []).length) {
        try {
          const dctx = { chatKey: chat.key, images: [], voices: [], memory };
          await tools.run('draw_image', { prompt: extractDrawPrompt(userSay) }, dctx);
          if (dctx.images.length) {
            result = { ...result, images: [...(result.images ?? []), ...dctx.images] };
            logger.info('模型没画图，兜底补了一张');
          }
        } catch (err) {
          logger.warn(`兜底画图失败：${err.message}`);
        }
      }

      // 兜底：对方要视频，模型没调 fetch_video，就自己去找一段
      if (wantsVideoRequest(userSay) && !(result.videos ?? []).length) {
        const q = extractVideoQuery(userSay);
        try {
          const list = await searchBili(q, 10);
          const pick = pickVideo(list, 300);
          if (pick) {
            const py = findPython(cfg.office?.pythonPath || cfg.tts?.pythonPath || cfg.tts?.pythonPath || '');
            const f = await downloadBili(pick.bvid, py);
            result = { ...result, videos: [{ file: f.file, name: videoFileName(pick.title), title: pick.title }] };
            logger.info(`模型没发起视频，兜底下载：${pick.title}`);
          }
        } catch (err) {
          logger.warn(`兜底找视频失败：${err.message}`);
        }
      }

      // 兜底：说了“翻唱/变声/用我刚唱的”，但模型没真的发起翻唱
      if (/(翻唱|变声|唱成|用我(刚|刚才)?(唱|录|发)的)/.test(userSay) && !(result.voices ?? []).length) {
        const rec = prevAudio.get(chat.key) || lastAudio.get(chat.key);
        if (rec && Date.now() - rec.at < 15 * 60 * 1000) {
          trackJob('翻唱：刚刚那段', runCoverJob(chat, rec.path, { title: '刚刚那段' })).catch((err) =>
            logger.warn(`自动翻唱异常：${err.message}`),
          );
          logger.info('模型没发起翻唱，兜底用刚发的音频开唱');
        }
      }

      for (const f of result.files ?? []) {
        logMedia({
          chatKey: chat.key,
          direction: 'out',
          kind: 'doc',
          name: f.name,
          path: f.path,
          detail: `${Math.round((f.size || 0) / 1024)}KB`,
        });
      }

      await sender.send(chat, result, {
        quoteId: isPrivate && cfg.chat?.quoteReply ? event.message_id : undefined,
      });
      for (const v of result.videos ?? []) {
        sender
          .sendVideo(chat, v.file, v.name, pick(['视频来啦～', '找到啦，发你看看', '给你搬过来了～']))
          .then(() => logMedia({ chatKey: chat.key, direction: 'out', kind: 'video', name: v.name, title: v.title || '', path: v.file }))
          .catch((err) => logger.warn(`发送视频失败：${err.message}`));
      }
      for (const job of result.songs ?? []) {
        trackJob(`写歌：${job.title || '新歌'}`, runSongJob(chat, job)).catch((err) => logger.warn(`歌曲任务异常：${err.message}`));
      }
      // 兜底：对方明确要 PPT/Word/Excel，模型却没调工具，就替它排队生成
      // 只是“提到/回忆某个文档”不算，别自作主张做文件
      const docKinds = wantsDocCreation(intentSay) ? wantDocTypes(intentSay) : [];
      if (docKinds.length && !(result.documents ?? []).length) {
        const jobs = docKinds.map((kind) => {
          const topic = kind === 'docx' ? intentSay.trim() : extractDocTopic(intentSay, kind) || intentSay.replace(/\[[^\]]*\]/g, '').trim().slice(0, 60);
          return { kind, topic, pages: 12, theme: cfg.office?.theme || 'history', sections: 5, rows: 10, columns: 5 };
        }).filter((j) => j.topic);
        if (jobs.length) {
          result = { ...result, documents: jobs };
          logger.info(`模型没调文档工具，兜底生成 ${jobs.map((j) => j.kind).join('+')}：${jobs.map((j) => j.topic).join(' / ')}`);
        }
      }

      for (const job of result.documents ?? []) {
        if (job.kind === 'docx') job.topic = wordRequest(userSay, job.topic);
        trackJob(`文档：${job.kind} ${job.topic || ''}`, runOfficeJob(chat, job)).catch((err) => logger.warn(`文档任务异常：${err.message}`));
      }

      // 兜底：嘴上答应“这就唱/稍等两分钟”，但实际没调 sing_song，就替它真的写一首
      const said = (result.bubbles ?? []).join('');
      const promised =
        /(这就唱|唱给你|马上唱|写一首|写首歌|给你写|我写|这就写|在写|正在写|马上写|编一首|谱一首)/.test(said) ||
        (/(写|唱|编|谱)/.test(said) && /(歌|曲|段|首)/.test(said) && /(稍等|等我|一会儿|马上|很快|几分钟)/.test(said));
      if (!(result.songs?.length) && songGen.enabled && promised) {
        const theme = body.replace(/\[[^\]]*\]/g, '').trim().slice(-80) || '海边的小安';
        const lyrics = await writeLyrics(theme);
        if (lyrics) {
          logger.info('模型口头答应唱歌但没调工具，自动补一首');
          runSongJob(chat, {
            lyrics,
            style: 'gentle pop, soft female vocal, warm, acoustic',
            title: theme.slice(0, 20) || '给你的歌',
            seconds: cfg.song.defaultSeconds || 30,
          }).catch((err) => logger.warn(`补歌任务异常：${err.message}`));
        }
      }
      stats.replied++;
    } catch (err) {
      stats.errors++;
      logger.error(`处理消息失败：${err.stack || err.message}`);
      const netErr = /fetch failed|timeout|ECONNRESET|EAI_AGAIN|network|socket/i.test(err.message || '');
      if (netErr) {
        const key = chat.key;
        if (Date.now() - (lastNetNotice.get(key) || 0) > 60000) {
          lastNetNotice.set(key, Date.now());
          await sender.send(chat, { bubbles: ['网有点卡，我缓一下，你再说一句？'] }).catch(() => {});
        }
      }
      const admin = Number(cfg.access.adminQQ?.[0] ?? 0);
      if (admin) {
        try {
          await onebot.sendPrivate(admin, [{ type: 'text', data: { text: `出错了：${err.message}` } }]);
        } catch {
          /* 发不出去就只写日志 */
        }
      }
    }
  });
}

// ---------- 加好友 / 拉群 ----------

async function onRequest(event) {
  try {
    const uid = Number(event.user_id ?? 0);
    if (event.request_type === 'friend') {
      if (!cfg.access.autoAcceptFriend) {
        logger.info(`收到好友申请（${uid}${event.comment ? `，附言：${event.comment}` : ''}），自动通过已关闭`);
        return;
      }
      await onebot.call('set_friend_add_request', { flag: event.flag, approve: true }, 10000);
      logger.info(`已自动通过好友申请：${uid}${event.comment ? `（附言：${event.comment}）` : ''}`);
      if (cfg.access.greeting && Number(uid) > 0) {
        await sleep(800);
        await onebot.sendPrivate(uid, [{ type: 'text', data: { text: cfg.access.greeting } }]);
      } else if (cfg.access.greeting) {
        logger.warn('好友申请事件没有可用 user_id，欢迎语改到对方第一条消息时发送');
      }
      return;
    }
    if (event.request_type === 'group') {
      if (!cfg.access.autoAcceptGroupInvite) {
        logger.info(`收到入群邀请（群 ${event.group_id}），自动通过已关闭`);
        return;
      }
      await onebot.call(
        'set_group_add_request',
        { flag: event.flag, sub_type: event.sub_type || 'invite', approve: true },
        10000,
      );
      logger.info(`已自动通过入群邀请：群 ${event.group_id}`);
    }
  } catch (err) {
    logger.warn(`处理好友/入群申请失败：${err.message}`);
  }
}

onebot.on('notice', (event) => {
  onNotice(event).catch((err) => logger.warn(`群通知处理异常：${err.message}`));
});

onebot.on('request', (event) => {
  onRequest(event).catch((err) => logger.warn(`好友申请处理异常：${err.message}`));
});

onebot.on('message', (event) => {
  onMessage(event).catch((err) => logger.error(`消息处理异常：${err.stack || err.message}`));
});

onebot.on('ready', ({ selfId, nickname }) => {
  logger.info(`机器人就绪：${nickname}（${selfId}）`);
  startQQDirectorySync();
  ensureLocalAsr().catch(() => {});
  if (cfg.qzone?.enabled) {
    if (!qzone) {
      qzone = new Qzone({
        onebot,
        cfg: cfg.qzone,
        llm,
        imageGen,
        logger: logger.child('qzone'),
        selfId,
        persona: readPersona(),
        memory,
        journal: actionJournal,
      });
      qzone.startAuto();
      tools = createTools({ cfg, llm, imageGen, tts, songGen, qzone, office, onebot, getWecom: () => wecom, wecomDirectory, wecomUsers, relayNotify: notifyOwnerRelay, friendNotify: notifyFriend, jobTracker: { begin: beginJob, end: endJob }, logger: logger.child('tools') });
    } else {
      qzone.updateConfig(cfg.qzone);
    }
  }
});

onebot.on('status', () => {
  /* 控制台通过 /api/status 读取 */
});

// ---------- 配置热更新 ----------

async function applyConfig(rawPatch) {
  const patch = structuredClone(rawPatch ?? {});
  // 控制台回传的是打码后的密钥，原样返回时不要覆盖真实值
  if (patch?.llm?.apiKey && patch.llm.apiKey.includes('••••')) delete patch.llm.apiKey;
  if (patch?.onebot?.accessToken && patch.onebot.accessToken.includes('••••')) delete patch.onebot.accessToken;
  if (patch?.console?.token && patch.console.token.includes('••••')) delete patch.console.token;
  if (patch?.image?.apiKey && patch.image.apiKey.includes('••••')) delete patch.image.apiKey;
  if (patch?.song?.token && patch.song.token.includes('••••')) delete patch.song.token;

  const next = deepMerge(cfg, patch);
  const oldWs = cfg.onebot.wsUrl;
  const oldToken = cfg.onebot.accessToken;

  Object.assign(cfg, next);
  applyEnvOverrides(cfg);

  // 落盘时不要把环境变量里的密钥写回 config.json
  const disk = structuredClone(cfg);
  if (disk.llm) disk.llm.apiKey = '';
  if (disk.image) disk.image.apiKey = '';
  if (disk.song) disk.song.token = '';
  if (disk.voice) disk.voice.token = '';
  if (disk.onebot) disk.onebot.accessToken = '';
  if (disk.console) disk.console.token = '';
  saveConfig(disk);
  llm.updateConfig(cfg.llm);
  brain.visionModel = cfg.llm.visionModel;
  imageGen.updateConfig(cfg.image);
  tts.updateConfig(cfg.tts);
  songGen.updateConfig(cfg.song);
  voiceConvert.updateConfig({ ...cfg.voice, token: cfg.voice.token || cfg.song.token });
  library.updateConfig(cfg.library);
  aligner.updateConfig({ ...cfg.asr, token: cfg.asr.token || cfg.song.token });
  qzone?.updateConfig(cfg.qzone);
  fileReader.updateConfig({ pythonPath: cfg.tts.pythonPath });
  brain.updateConfig(cfg.chat);
  memory.updateConfig(cfg.chat);
  sender.updateConfig(cfg.chat);
  tools = createTools({ cfg, llm, imageGen, tts, songGen, qzone, office, onebot, getWecom: () => wecom, wecomDirectory, wecomUsers, relayNotify: notifyOwnerRelay, friendNotify: notifyFriend, jobTracker: { begin: beginJob, end: endJob }, logger: logger.child('tools') });
  brain.tools = tools;
  if (cfg.llm.maxTokens) llm.cfg.maxTokens = cfg.llm.maxTokens;

  if (cfg.onebot.wsUrl !== oldWs || cfg.onebot.accessToken !== oldToken) {
    onebot.wsUrl = cfg.onebot.wsUrl;
    onebot.accessToken = cfg.onebot.accessToken;
    onebot.stop();
    setTimeout(() => onebot.start(), 300);
  }
  logger.info('配置已更新');
  return { ok: true };
}

function status() {
  const s = onebot.status();
  return {
    onebot: s,
    wecom: wecom.status(),
    llm: { model: cfg.llm.model, baseUrl: cfg.llm.baseUrl, hasKey: Boolean(cfg.llm.apiKey), stats: llm.stats },
    stats: { ...stats, uptimeMs: Date.now() - stats.startedAt, jobs: busyList() },
    personaChars: readPersona().length,
    botName: cfg.bot.name,
    image: { enabled: cfg.image.enabled, provider: cfg.image.provider },
    song: { enabled: songGen.enabled, model: cfg.song.model },
    voice: { enabled: voiceConvert.enabled, model: cfg.voice.model, rvcModel: cfg.voice.rvcModel },
    library: {
      enabled: library.enabled,
      dir: cfg.library.dir,
      tracks: (library.ensureScanned(), library.tracks.length),
    },
    asr: { enabled: aligner.enabled },
    office: { enabled: true, theme: cfg.office?.theme || 'history' },
    qzone: {
      enabled: Boolean(qzone?.enabled),
      autoPost: Boolean(cfg.qzone?.autoPost),
      lastPostAt: qzone?.state?.lastPostAt || 0,
    },
    tts: { enabled: cfg.tts.enabled, voice: tts.voice },
    stickerCats: tools.stickerCats,
    sessions: memory.list().slice(0, 50),
  };
}

function previewImages(images) {
  return images
    .filter((img) => img.file && fs.existsSync(img.file))
    .slice(0, 4)
    .map((img) => {
      const buf = fs.readFileSync(img.file);
      const ext = img.file.toLowerCase().endsWith('.png') ? 'png' : 'jpeg';
      return { name: img.name, dataUrl: `data:image/${ext};base64,${buf.toString('base64')}` };
    });
}

const consoleServer = new ConsoleServer({
  cfg,
  logger,
  hooks: {
    status,
    getPersona: () => readPersona(),
    setPersona: (text) => writePersona(text),
    listSessions: () => memory.list(),
    getSession: (key) => memory.get(key),
    deleteSession: (key) => { brain.clearPhotos(key); memory.remove(key); },
    logs: (n) => logger.tail(n),
    reconnect: () => {
      onebot.stop();
      setTimeout(() => onebot.start(), 300);
    },
    applyConfig,
    testChat: async (text) => {
      const result = await brain.respond({
        chatKey: 'console:test',
        title: '控制台测试',
        userText: text,
        images: [],
        meta: { scene: '控制台测试', peerName: '控制台' },
      });
      return {
        bubbles: result.bubbles,
        images: previewImages(result.images),
        ms: result.ms,
        toolCalls: result.toolCalls,
      };
    },
  },
});

// ---------- 启动 ----------

logger.info('==========================================');
logger.info(`  小安 | 智能助手启动（${cfg.bot.name}）`);
logger.info(`  模型：${cfg.llm.model}  出图：${cfg.image.enabled ? cfg.image.provider : '关闭'}  语音：${cfg.tts.enabled ? tts.voice : '关闭'}`);
logger.info('==========================================');

onebot.start();
consoleServer.start();

/** 每天定时把日报发给老板（WECOM_DAILY_DIGEST_TIME，默认 21:00）。 */
function startWecomDigest() {
  if (String(process.env.WECOM_DAILY_DIGEST || 'on') === 'off') return;
  const at = String(process.env.WECOM_DAILY_DIGEST_TIME || '21:00').trim();
  if (!/^\d{1,2}:\d{2}$/.test(at)) return;
  const bossId = String(cfg.wecom?.ownerUserId || process.env.WECOM_OWNER_USERID || '').trim();
  if (!bossId) return;
  const sentFile = path.join(DATA_DIR, 'wecom-digest.json');
  setInterval(async () => {
    const now = new Date();
    const hhmm = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
    if (hhmm !== at) return;
    const day = now.toLocaleDateString('zh-CN');
    try {
      const last = JSON.parse(fs.readFileSync(sentFile, 'utf8')).last || '';
      if (last === day) return;
    } catch {
      /* 第一次 */
    }
    try {
      const text = await buildDailyDigest();
      await wecom.sendTo(bossId, text);
      fs.writeFileSync(sentFile, JSON.stringify({ last: day, at: Date.now() }), 'utf8');
      logger.info('企微日报已发送给老板');
    } catch (err) {
      logger.warn(`企微日报发送失败：${err.message}`);
    }
  }, 60 * 1000);
}

try {
  wecom.start();
  const backfilled = backfillFromActivity({ botId: process.env.WECOM_BOT_ID || '', days: 7 });
  if (backfilled) logger.info(`企微原文档案回填：${backfilled} 条`);
  startWecomDigest();
  startRelayQueue({ logger: logger.child('relay-queue'), send: sendRelayJob, onResult: notifyRelayResult });
  startReminderQueue({
    logger: logger.child('reminders'),
    send: async (job) => {
      const key = String(job.chatKey || '');
      const text = `⏰ 提醒你：${job.text}`;
      try {
        if (key.startsWith('private:')) {
          await onebot.sendPrivate(Number(key.split(':')[1]), [{ type: 'text', data: { text } }]);
        } else if (key.startsWith('wecom:user:')) {
          await wecom.sendTo(key.split(':')[2], text);
        } else if (key.startsWith('wecom:group:')) {
          await wecom.sendTo(key.split(':')[2], `⏰ 提醒：${job.text}`);
        } else {
          return { ok: false, error: `未知会话：${key}` };
        }
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err.message };
      }
    },
  });
} catch (err) {
  logger.warn(`企业微信启动失败：${err.message}`);
}

let stopping = false;
function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  logger.info(`收到 ${signal}，正在退出…`);
  onebot.stop();
  consoleServer.stop();
  setTimeout(() => process.exit(0), 500);
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (err) => logger.error(`未处理的 Promise 异常：${err?.stack || err}`));
process.on('uncaughtException', (err) => logger.error(`未捕获异常：${err?.stack || err}`));

export { cfg, logger };
