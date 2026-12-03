import assert from 'node:assert/strict';
import test from 'node:test';
import { buildEnglishIndex, englishScores } from '../src/memory-index.js';

test('English recall matches case and noun inflections without embedded substring matches', () => {
  const turns = [
    {role:'user', content:'This device records a timestamp.'},
    {role:'user', content:'I collect vintage Stamps.'},
    {role:'user', content:'What did I do with it?'},
  ];
  const scores = englishScores(buildEnglishIndex(turns), turns, 'What is my STAMP?');
  assert.equal(scores[0], 0);
  assert.ok(scores[1] > 0);
  assert.equal(scores[2], 0);
});

test('English recall distinguishes personal statements and advice given by the assistant', () => {
  const turns = [
    {role:'user', content:'Bring the blue folder.'},
    {role:'assistant', content:'Bring the blue folder.'},
  ];
  const index = buildEnglishIndex(turns);
  const self = englishScores(index, turns, 'What folder did I mention?');
  const advice = englishScores(index, turns, 'What folder did you recommend?');
  assert.ok(self[0] > self[1]);
  assert.ok(advice[1] > advice[0]);
});
