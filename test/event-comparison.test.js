import assert from 'node:assert/strict';
import test from 'node:test';
import { eventQueries, reserveEventHits } from '../src/event-comparison.js';

test('splits comparison questions into the events being compared', () => {
  assert.deepEqual(eventQueries('How many days passed between the rehearsal and the concert?'), ['the rehearsal', 'the concert?']);
  assert.deepEqual(eventQueries('Which came first, "blue moon" or "green hill"?'), ['blue moon', 'green hill']);
  assert.deepEqual(eventQueries('Recommend a concert.'), []);
});

test('keeps a hit for each event as well as the whole-question matches', () => {
  const ranked = Array.from({length:6}, (_,i) => ({i}));
  const rankings = {first:[4,3,2,1,0,0], second:[0,0,0,0,0,5]};
  const mixed = reserveEventHits(ranked, ['first','second'], q=>rankings[q], 4);
  assert.deepEqual(mixed.slice(0,4).map(c=>c.i), [0,5,1,2]);
  assert.equal(reserveEventHits(ranked, [], ()=>[], 4), ranked);
});
