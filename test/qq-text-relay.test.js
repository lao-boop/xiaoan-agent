import assert from 'node:assert/strict';
import test from 'node:test';
import { understandQQTextRelay } from '../src/qq-text-relay.js';

const friend = {kind:'friend', id:'71000001', name:'小梅', aliases:[]};
const group = {kind:'group', id:'81000001', name:'维修群', aliases:[]};
const targets = [friend, group];

test('a deadline inside the recipient message is sent now and kept verbatim', async () => {
  const body = '四点前把清单给我，别漏 B-421。';
  assert.deepEqual(await understandQQTextRelay('通知小梅：' + body, {targets}), {target:friend, body});
});

test('a single named group can receive quoted text including recipient instructions', async () => {
  const body = '请把记录发给我，缺了一张也提醒我。';
  assert.deepEqual(await understandQQTextRelay('发到维修群：“' + body + '”', {targets}), {target:group, body});
});

test('a bare address after an upload belongs to the file workflow', async () => {
  assert.equal(await understandQQTextRelay('发给小梅', {targets, hasRecentMedia:true}), null);
});

test('a semantic decision can only select verbatim parts of the source', async () => {
  const body = '箱数请再点一遍。';
  const route = '请抽空把这句话捎给小梅';
  const plan = {action:'send', key:'1', address:'小梅', parts:[['body',body],['route',route]], schedule:''};
  const llm = {chat:async () => ({content:JSON.stringify(plan)})};
  assert.deepEqual(await understandQQTextRelay(body + route, {targets,llm}), {target:friend,body});
  plan.parts[0][1] = '箱数已经点好。';
  assert.ok((await understandQQTextRelay(body + route, {targets,llm})).clarification);
});

test('an ambiguous private recipient is not selected when the model is unavailable', async () => {
  const twin = {...friend, id:'71000009'};
  const result = await understandQQTextRelay('告诉小梅：到货了。', {targets:[friend, twin]});
  assert.ok(result.clarification);
});

test('a draft instruction after the proposed body prevents the fast send', async () => {
  const result = await understandQQTextRelay('发给小梅：今天不收货。以上只当拟稿，现在不要发。', {targets});
  assert.ok(result.clarification);
});

test('a group address cannot be shortened to a personal recipient', async () => {
  const boss = {...friend, aliases:['老板']};
  const text = '发给老板群：备件已到。';
  const llm = {chat:async () => ({content:JSON.stringify({action:'send', key:'1', address:'老板',
    parts:[['route','发给老板群：'],['body','备件已到。']]})})};
  const result = await understandQQTextRelay(text, {targets:[boss],llm});
  assert.ok(result.clarification);
});
