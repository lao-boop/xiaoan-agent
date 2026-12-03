import assert from 'node:assert/strict';
import test from 'node:test';
import { conversationClock, datedMemory } from '../src/memory-calendar.js';

test('a dated replay keeps its own question clock and counts across leap day', () => {
  const now = conversationClock('2024/03/07 (Thu) 13:04');
  assert.equal(now.getFullYear(), 2024);
  assert.equal(now.getHours(), 13);
  const record = {role:'user', content:'[2024/02/29 (Thu) 23:55] I attended the workshop today.'};
  const ctx = {turns:[record], recalled:[]};
  const result = datedMemory('How many weeks ago was the workshop?', now, ctx, [{...record, ts:0}]);
  assert.equal(result.turns[0].content, record.content);
  assert.match(result.guide, /2024-03-07/);
  assert.match(result.guide, /2024-02-29：7 天（1 周）/);
});

test('ordinary chat metadata dates both a recalled excerpt and a recent message without changing history', () => {
  const old = {role:'user', content:'We moved yesterday.', ts:new Date(2024, 2, 10, 22).getTime()};
  const recent = {role:'user', content:'The ceremony was today.', ts:new Date(2024, 2, 11, 1).getTime()};
  const ctx = {turns:[{role:recent.role, content:recent.content}], recalled:[{role:'user', content:old.content, sourceIndex:0}]};
  const result = datedMemory('What day did we move?', new Date(2024, 2, 12), ctx, [old, recent]);
  assert.match(result.recalled[0].content, /^\[2024-03-10 22:00\]/);
  assert.match(result.turns[0].content, /^\[2024-03-11 01:00\]/);
  assert.match(result.guide, /2024-03-10：2 天/);
  assert.equal(ctx.turns[0].content, recent.content);
  assert.equal(ctx.recalled[0].content, old.content);
});

test('a shortened source keeps the original timestamp and untimed requests keep their existing messages', () => {
  const record = {role:'user', content:'[2024/04/12 (Fri) 08:31] I went to the concert yesterday.', ts:7};
  const ctx = {turns:[], recalled:[{role:'user', content:'I went to the concert …', sourceIndex:0}]};
  const now = new Date(2024, 3, 20);
  const temporal = datedMemory('When was the concert?', now, ctx, [record]);
  assert.match(temporal.recalled[0].content, /^\[2024-04-12 08:31\]/);
  assert.match(datedMemory('Who did I meet last Friday?', now, ctx, [record]).guide, /2024-04-12/);
  const normal = datedMemory('Who played at the concert?', now, ctx, [record]);
  assert.equal(normal.recalled, ctx.recalled);
  assert.equal(normal.guide, '');
});
