import assert from 'node:assert/strict';
import test from 'node:test';
import { canRelay, qqRelayBody } from '../src/relay.js';

const base = {access: {ownerQQ:'10001', adminQQ:['10002']}, relay: {enabled:true}};

test('an explicit QQ relay allow-list still takes precedence over friendship', () => {
  const cfg = {...base, relay:{...base.relay, allow:['10003']}};
  for (const id of ['10001','10002','10003']) assert.equal(canRelay(id,cfg), true);
  assert.equal(canRelay('10004',cfg,true), false);
});

test('without an explicit list, employees need QQ friendship and an enabled owner destination', () => {
  assert.equal(canRelay('10004',base,true), true);
  assert.equal(canRelay('10004',base,false), false);
  assert.equal(canRelay('10004',{...base,relay:{enabled:false}},true), false);
  assert.equal(canRelay('10004',{access:{},relay:{enabled:true}},true), false);
});

test('relay tools retain business wording and reject an overlength message in full', () => {
  const text = '请在四点前确认。';
  assert.equal(qqRelayBody(text,{relay:{maxLen:8}}),text);
  assert.throws(() => qqRelayBody(text,{relay:{maxLen:7}}),/尚未发送/);
});
