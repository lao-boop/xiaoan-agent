import test from 'node:test';
import assert from 'node:assert/strict';
import { compoundRelayMode } from '../src/qq-compound-control.js';

const people = ['周明','许青'];
const offline = undefined;

test('识别多收件人传话前后的整体暂缓，不创建发送授权', async () => {
  for (const [text, mode] of [
    ['只是拟稿，先别发送：告诉周明先核数；告诉许青关灯。', 'draft'],
    ['先不要发送。告诉周明核数；告诉许青关灯。', 'hold'],
    ['告诉周明核数；告诉许青关灯；等等，先别发了。', 'hold'],
    ['告诉周明核数；告诉许青关灯。上面两条先不要发送。', 'hold'],
    ['告诉周明核数；告诉许青关灯。以上只当拟稿，现在不要发。', 'draft'],
  ]) assert.equal(await compoundRelayMode(text, people, offline), mode, text);
});

test('员工业务正文中的停发货、引用和数量保持正常转达', async () => {
  for (const text of [
    '告诉周明今天先不要发货；告诉许青核对箱数。',
    '通知周明：先别发车，等卸货区叫号；通知许青：退货单还差一个签字。',
    '告诉周明：“上面两条先别发送”；告诉许青：新箱减两件。',
    '告诉周明：请起草下周报价单；告诉许青：今晚关灯。',
    '告诉周明封箱；告诉许青：报价先复核。这些报价今天不要发送给客户。',
  ]) {
    const review = {chat: async () => ({content:'{"mode":"send"}'})};
    assert.equal(await compoundRelayMode(text, people, review), 'send', text);
  }
});

test('范围不明确时只询问，正文可由语义判断解开', async () => {
  const request = '告诉周明：原箱今天退库；告诉许青：灯牌放在门口，先不要发送。';
  assert.equal(await compoundRelayMode(request, people, offline), 'ask');
  const reviewer = {chat:async ({messages,tools}) => {
    assert.equal(tools, undefined);
    assert.deepEqual(JSON.parse(messages[1].content), {text:request});
    return {content:'{"mode":"send"}'};
  }};
  assert.equal(await compoundRelayMode(request, people, reviewer), 'send');
  assert.equal(await compoundRelayMode(request, people, {chat:async () => {throw Error('unavailable');}}), 'ask');
});
