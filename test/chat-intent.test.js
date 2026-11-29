import test from 'node:test';
import assert from 'node:assert/strict';
import { isUnintelligible } from '../src/chat-intent.js';

test('明显乱码/外星语只回短问', () => {
  for (const s of ['bibilabu', 'bibbibiblabu 我的我的我的刀盾', '阿巴阿巴量子土豆', '？？？', 'asdfgh', '啊啊啊积极了我的hsjsj']) {
    assert.equal(isUnintelligible(s), true, s);
  }
});

test('正常短句和业务句不拦', () => {
  for (const s of ['你好', '在吗', '多少钱', '我是能工智人', '周五下午三点开会', 'hello', 'test', 'hsjsj 是什么意思', 'HTML 是什么']) {
    assert.equal(isUnintelligible(s), false, s);
  }
});
