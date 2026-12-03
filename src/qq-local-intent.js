import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/qq_local_intent.py', import.meta.url));
const weights = fileURLToPath(new URL('../data/models/Qwen2.5-3B-Instruct-GGUF/qwen2.5-3b-instruct-q4_k_m.gguf', import.meta.url));
const queue = [];
let worker, active, idleTimer, sequence = 0;

function python() {
  if (process.env.QQ_LOCAL_INTENT_PYTHON) return process.env.QQ_LOCAL_INTENT_PYTHON;
  if (process.env.PYTHON_PATH && fs.existsSync(process.env.PYTHON_PATH)) return process.env.PYTHON_PATH;
  if (process.platform === 'win32') {
    const locations = [process.env.LOCALAPPDATA, path.join(os.homedir(), 'AppData', 'Local')].filter(Boolean);
    for (const local of locations) {
      const astrbot = path.join(local, 'AstrBot', 'backend', 'python', 'python.exe');
      if (fs.existsSync(astrbot)) return astrbot;
    }
  }
  return process.platform === 'win32' ? 'python' : 'python3';
}

function rejectRequest(request, error) {
  if (request) {
    clearTimeout(request.timer);
    request.reject(error);
  }
}

export function closeLocalQQIntent(reason = 'Local intent worker closed') {
  clearTimeout(idleTimer);
  const child = worker;
  worker = null;
  const err = new Error(reason);
  rejectRequest(active, err);
  active = null;
  for (const pending of queue.splice(0)) rejectRequest(pending, err);
  if (child && !child.killed) child.kill();
}

function startWorker() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
    /^(?:PATH|SystemRoot|WINDIR|PATHEXT|TEMP|TMP|HOME|USERPROFILE|LOCALAPPDATA|SystemDrive|LD_LIBRARY_PATH)$/i.test(k)));
  const child = spawn(python(), ['-u', script], {
    windowsHide: true, env: {...env, PYTHONIOENCODING:'utf-8', PYTHONDONTWRITEBYTECODE:'1'},
    stdio: ['pipe','pipe','pipe'],
  });
  let lastDiagnostic = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', data => { lastDiagnostic = (lastDiagnostic + data).slice(-420); });
  const fail = reason => {
    if (worker === child) closeLocalQQIntent(reason);
  };
  child.on('error', err => fail('Local Qwen could not start: ' + err.message));
  child.on('close', code => fail('Local Qwen exited (' + code + '): ' + lastDiagnostic.trim()));
  child.stdin.on('error', err => fail('Local Qwen input pipe closed: ' + err.message));
  createInterface({input: child.stdout}).on('line', line => {
    if (worker !== child) return;
    let packet;
    try { packet = JSON.parse(line); } catch { fail('Local Qwen returned invalid JSON'); return; }
    if (!active || active.id !== packet.id) { fail('Unexpected local Qwen response ID'); return; }
    const request = active;
    active = null;
    clearTimeout(request.timer);
    if (packet.ok === true && typeof packet.content === 'string') {
      request.resolve({content:packet.content, model:packet.model, usage:packet.usage, elapsedMs:packet.elapsedMs});
    } else request.reject(new Error(packet.error || 'Local Qwen inference failed'));
    pump();
  });
  // An idle CLI need not stay open just because it has a warmed-up selector.
  child.unref();
  for (const pipe of child.stdio) pipe?.unref?.();
  return child;
}

function pump() {
  clearTimeout(idleTimer);
  if (active) return;
  if (!queue.length) {
    idleTimer = setTimeout(() => closeLocalQQIntent(), 90000);
    idleTimer.unref();
    return;
  }
  active = queue.shift();
  clearTimeout(active.timer);
  // If the process hangs or dies, no later request may consume its partial answer.
  active.timer = setTimeout(() => closeLocalQQIntent('Local Qwen timed out during generation'), 150000);
  try {
    worker ??= startWorker();
    worker.stdin.write(JSON.stringify({id:active.id, messages:active.messages}) + '\n');
  } catch (err) {
    closeLocalQQIntent('Local Qwen could not run: ' + err.message);
  }
}

export async function localQQIntent(messages) {
  if (/^(?:off|false|0)$/i.test(process.env.QQ_LOCAL_INTENT || '') || !fs.existsSync(weights)) {
    throw new Error('Local Qwen intent model unavailable');
  }
  if (!Array.isArray(messages) || !messages.length || !messages.every(m =>
    ['system','user','assistant'].includes(m?.role) && typeof m.content === 'string')) {
    throw new TypeError('Local intent requires text-only chat messages');
  }
  if (queue.length >= 32) throw new Error('Local Qwen queue is full');
  return new Promise((resolve, reject) => {
    const request = {id:++sequence, messages:messages.map(({role, content}) => ({role, content})), resolve, reject};
    request.timer = setTimeout(() => {
      const i = queue.indexOf(request);
      if (i >= 0) queue.splice(i, 1);
      reject(new Error('Timed out waiting for local Qwen'));
    }, 240000);
    queue.push(request);
    pump();
  });
}
