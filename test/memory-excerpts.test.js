import assert from 'node:assert/strict';
import test from 'node:test';
import { recalledExcerpts } from '../src/memory-excerpts.js';

const candidate = (i, content) => ({i, turn:{role:'user', content}});
const summarize = (rows, query) => recalledExcerpts(rows, query, new Map());

test('a short selected message remains intact, including details beyond character 120', () => {
  const text = 'We went over the handover plans. '.repeat(10) + 'The spare key is in locker B7.';
  const [hit] = summarize([candidate(5, text)], 'Where is the spare key?');
  assert.deepEqual(hit, {role:'user', sourceIndex:5, content:text});
});

test('long English and Chinese messages retain their lead and a later relevant passage', () => {
  const lead = '[2024-04-03 18:00] ';
  const english = lead + 'We compared the paint samples. '.repeat(160)
    + 'The garden gate combination was changed to 8132. ' + 'The bus left on time. '.repeat(160);
  const chinese = lead + '上午去买东西然后回家。'.repeat(500)
    + '茶杯礼盒后来转交给安宁收取。' + '今天下午一直在下雨。'.repeat(500);
  for (const [text, query, answer] of [[english,'garden gate combination','8132'],[chinese,'茶杯礼盒谁收取','安宁']]) {
    const [hit] = summarize([candidate(3,text)],query);
    assert.ok(hit.content.startsWith(lead));
    assert.ok(hit.content.includes(answer));
    assert.ok(hit.content.length <= 2400);
    assert.ok(hit.content.length < text.length);
  }
});

test('allocation respects the aggregate budget and source chronology', () => {
  const rows = Array.from({length:16}, (_,i) => candidate(16-i, 'fact '.repeat(850)+'🦭'));
  rows[0].turn.content = 'Keep 🦭 intact';
  const hits = summarize(rows,'fact');
  assert.equal(hits.length,rows.length);
  assert.equal(hits.at(-1).content,'Keep 🦭 intact');
  assert.deepEqual(hits.map(h=>h.sourceIndex), rows.map(r=>r.i).reverse());
  assert.ok(hits.reduce((total,h)=>total+h.content.length,0)<=12000);
  assert.ok(hits.every(h=>h.content.isWellFormed()));
});
