import test from 'node:test';
import assert from 'node:assert/strict';
import {Brain} from '../src/brain.js';

const first = 'data:image/jpeg;base64,YQ==';
const second = 'data:image/jpeg;base64,Yg==';

function fixture() {
  const requests = [];
  const chat = async req => {
    requests.push(req);
    return {content:'测试回复'};
  };
  const brain = new Brain({
    cfg:{}, tools:{specs:[]}, logger:{info(){}, warn(){}}, llm:{chat},
    memory:{context:()=>({notes:[],turns:[]}), append(){}, maybeSummarize:async()=>{}},
    lookupParts:async()=>{throw Error('unexpected parts lookup');}
  });
  brain.buildSystem = () => '测试';
  const turn = (text, urls=[], sender='one', chatKey='group:test') => brain.respond({
    chatKey, meta:{scene:'测试',senderId:sender}, replyOnly:true,
    imageDescription:text, userText:text+'\n【最近的文件往来】维修报价明细.xlsx',
    images:urls.map(base64 => ({base64}))
  });
  const pictures = () => requests.splice(0).flatMap(req => req.messages.flatMap(msg =>
    Array.isArray(msg.content) ? msg.content.filter(p => p.type === 'image_url').map(p => p.image_url.url) : []));
  return {brain,turn,pictures};
}

test('old quotation filenames do not suppress a screenshot; a later question reads the original pixels', async () => {
  const {turn,pictures} = fixture();
  await turn('帮我做一下第一题',[first]);
  assert.deepEqual(pictures(),[first]);
  await turn('图片里的呀');
  assert.deepEqual(pictures(),[first]);
  await turn('question1');
  assert.deepEqual(pictures(),[first]);
  await turn('你好');
  assert.deepEqual(pictures(),[]);
});

test('explicit document instructions keep the image available for a later turn', async () => {
  const {turn,pictures} = fixture();
  await turn('先别认图，按我给的数据做 Excel',[first]);
  assert.deepEqual(pictures(),[]);
  await turn('帮我做一下第一题');
  assert.deepEqual(pictures(),[first]);
});

test('ten originals can be recalled by number and the eleventh displaces only the oldest', async () => {
  const {turn,pictures} = fixture();
  const urls = Array.from({length:11}, (_,i) =>
    'data:image/jpeg;base64,' + Buffer.from([i]).toString('base64'));
  const store = batch => turn('先别认图，按我给的数据做 Excel', batch);
  await store(urls.slice(0,10));
  await turn('看看第一张');
  assert.deepEqual(pictures(),[urls[0]]);
  await turn('看看第十张');
  assert.deepEqual(pictures(),[urls[9]]);
  await store(urls.slice(-1));
  for (let i = 1; i <= 10; i++) {
    await turn(`看看第 ${i} 张`);
    assert.deepEqual(pictures(),[urls[i]]);
  }
  await store(urls);
  await turn('第1张图是什么？');
  assert.deepEqual(pictures(),[urls[1]]);
});

test('new images take priority, older originals can be compared, and recall respects sender, chat and reset', async () => {
  const {brain,turn,pictures} = fixture();
  await turn('第一题',[first]);
  await turn('第二题',[second]);
  pictures();
  await turn('question1');
  assert.deepEqual(pictures(),[second]);
  await turn('对比第一张图和第二张图');
  assert.deepEqual(pictures(),[first,second]);
  await turn('图片里的呀',[],'two');
  await turn('图片里的呀',[],'one','group:other');
  assert.deepEqual(pictures(),[]);
  brain.clearPhotos('group:test');
  await turn('图片里的呀');
  assert.deepEqual(pictures(),[]);
});
