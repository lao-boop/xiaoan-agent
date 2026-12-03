import assert from 'node:assert/strict';
import test from 'node:test';
import { preferenceEvidence, preferencePrompt } from '../src/preference-memory.js';

test('quotes a user constraint from a follow-up in the same conversation', () => {
  const turns = [
    { role: 'assistant', content: 'For stargazing I would try a long lens.', session: 0 },
    { role: 'user', content: 'My bag only has space for a compact one.', session: 0 },
    { role: 'user', content: 'I like accordion music.', session: 1 },
  ];
  const evidence = preferenceEvidence(turns, 'Any stargazing tips?');
  assert.deepEqual(evidence, [{ sourceIndex: 1, content: turns[1].content }]);
  assert.doesNotMatch(preferencePrompt(evidence), /long lens/);
});

test('leaves ordinary chat, past advice recall and unrelated queries alone', () => {
  const turns = [{ role: 'user', content: 'I have a red accordion.' }];
  for (const query of ['I liked your recommendation.', 'What did you recommend for accordion?', 'Can you suggest telescopes?']) {
    assert.deepEqual(preferenceEvidence(turns, query), []);
  }
  assert.equal(preferencePrompt([]), '');
});

test('preserves the time order of Chinese preferences and handles legacy empty turns', () => {
  const turns = [
    { role: 'user', content: '我喜欢徒步时戴宽檐帽。' },
    null,
    { role: 'user', content: '我现在更喜欢徒步戴棒球帽。' },
  ];
  const result = preferenceEvidence(turns, '徒步帮我选个帽子？');
  assert.deepEqual(result.map(row => row.sourceIndex), [0, 2]);
});

test('caps and deduplicates evidence, preserving topical text from long messages', () => {
  const turns = Array.from({ length: 14 }, (_, i) => ({
    role: 'user', content: 'I like trail running on route ' + i + '.',
  }));
  const long = 'Unrelated background '.repeat(30) + '. My trail running route is very steep.';
  turns.push({ role: 'user', content: long }, { role: 'user', content: long });
  const rows = preferenceEvidence(turns, 'Any trail running tips?');
  assert.equal(rows.length, 8);
  assert.ok(rows.every(row => row.content.length <= 430));
  assert.equal(new Set(rows.map(row => row.content)).size, rows.length);
  assert.match(preferenceEvidence([{ role: 'user', content: long }], 'Trail running tips?')[0].content, /very steep/);
});
