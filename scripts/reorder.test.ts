/**
 * Tests for dragging questions into order.
 *
 * Drag swaps two questions inside a round. The rule that matters is that a
 * question can never change round by being dragged — that would reshuffle the
 * running order of the show, and it would only be noticed on stage.
 *
 * Run with:  npm test
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { nudgeQuestion, swapQuestions, type Question } from '../lib/types.ts';

/** Minimal questions — only id and round matter to the swap. */
function make(spec: [string, number][]): Question[] {
  return spec.map(([id, round]) => ({ id, round, text: id, answers: [] }));
}

/** "a1 b1 c2" — id and round of every question, in array order. */
function shape(questions: Question[]): string {
  return questions.map((q) => `${q.id}${q.round}`).join(' ');
}

test('swaps two questions in the same round', () => {
  const qs = make([['a', 1], ['b', 1], ['c', 1]]);
  swapQuestions(qs, 'a', 'c');
  assert.equal(shape(qs), 'c1 b1 a1');
});

test('swapping neighbours matches what the arrows do', () => {
  const qs = make([['a', 1], ['b', 1]]);
  swapQuestions(qs, 'a', 'b');
  assert.equal(shape(qs), 'b1 a1');
});

test('a question dropped on itself changes nothing', () => {
  const qs = make([['a', 1], ['b', 1]]);
  swapQuestions(qs, 'a', 'a');
  assert.equal(shape(qs), 'a1 b1');
});

test('a swap across rounds is refused', () => {
  const qs = make([['a', 1], ['b', 2]]);
  swapQuestions(qs, 'a', 'b');
  assert.equal(shape(qs), 'a1 b2');
});

test('no question changes round through a swap', () => {
  const qs = make([['a', 1], ['b', 1], ['c', 2]]);
  swapQuestions(qs, 'b', 'a');
  assert.deepEqual(
    qs.map((q) => q.round).sort(),
    [1, 1, 2]
  );
});

test('rounds keep their sizes', () => {
  const qs = make([['a', 1], ['b', 1], ['c', 1], ['d', 2]]);
  swapQuestions(qs, 'c', 'a');
  assert.equal(qs.filter((q) => q.round === 1).length, 3);
  assert.equal(qs.filter((q) => q.round === 2).length, 1);
});

test('other rounds are left untouched', () => {
  const qs = make([
    ['a', 1],
    ['b', 1],
    ['c', 2],
    ['d', 2],
  ]);
  swapQuestions(qs, 'a', 'b');
  assert.equal(shape(qs), 'b1 a1 c2 d2');
});

test('an unknown id is ignored rather than corrupting the list', () => {
  const qs = make([['a', 1], ['b', 1]]);
  swapQuestions(qs, 'nope', 'a');
  assert.equal(shape(qs), 'a1 b1');
});

test('a swap is its own undo', () => {
  const qs = make([['a', 1], ['b', 1], ['c', 1]]);
  const before = shape(qs);
  swapQuestions(qs, 'a', 'c');
  swapQuestions(qs, 'a', 'c');
  assert.equal(shape(qs), before);
});

/* ------------------------------------------------------------------ */
/* The up / down buttons                                               */
/* ------------------------------------------------------------------ */

test('up swaps with the question above it in the same round', () => {
  const qs = make([['a', 1], ['b', 1], ['c', 1]]);
  assert.equal(nudgeQuestion(qs, 'c', -1), true);
  assert.equal(shape(qs), 'a1 c1 b1');
});

test('down swaps with the question below it in the same round', () => {
  const qs = make([['a', 1], ['b', 1]]);
  assert.equal(nudgeQuestion(qs, 'a', 1), true);
  assert.equal(shape(qs), 'b1 a1');
});

test('up from the top of a round lands at the end of the round above', () => {
  const qs = make([['a', 1], ['b', 2], ['c', 2]]);
  assert.equal(nudgeQuestion(qs, 'b', -1), true);
  assert.equal(shape(qs), 'a1 b1 c2');
});

test('down from the bottom of a round lands at the start of the round below', () => {
  const qs = make([['a', 1], ['b', 1], ['c', 2]]);
  assert.equal(nudgeQuestion(qs, 'b', 1), true);
  assert.equal(shape(qs), 'a1 b2 c2');
});

test('a round holding one question has both arrows live', () => {
  const qs = make([['a', 1], ['b', 2], ['c', 3]]);
  assert.equal(nudgeQuestion(qs, 'b', -1), true);
  assert.equal(shape(qs), 'a1 b1 c3');
  assert.equal(nudgeQuestion(qs, 'b', 1), true);
  assert.equal(shape(qs), 'a1 b3 c3');
});

test('the very first question cannot go up', () => {
  const qs = make([['a', 1], ['b', 1]]);
  assert.equal(nudgeQuestion(qs, 'a', -1), false);
  assert.equal(shape(qs), 'a1 b1');
});

test('the very last question cannot go down', () => {
  const qs = make([['a', 1], ['b', 2]]);
  assert.equal(nudgeQuestion(qs, 'b', 1), false);
  assert.equal(shape(qs), 'a1 b2');
});

test('the only question in the list cannot move either way', () => {
  const qs = make([['a', 1]]);
  assert.equal(nudgeQuestion(qs, 'a', -1), false);
  assert.equal(nudgeQuestion(qs, 'a', 1), false);
  assert.equal(shape(qs), 'a1');
});

test('crossing a round skips over gaps in the round numbers', () => {
  const qs = make([['a', 1], ['b', 5]]);
  assert.equal(nudgeQuestion(qs, 'b', -1), true);
  assert.equal(shape(qs), 'a1 b1');
});

test('an unknown id is ignored', () => {
  const qs = make([['a', 1], ['b', 1]]);
  assert.equal(nudgeQuestion(qs, 'nope', 1), false);
  assert.equal(shape(qs), 'a1 b1');
});

test('a question is never lost by being nudged repeatedly', () => {
  const qs = make([['a', 1], ['b', 2], ['c', 3]]);
  for (let n = 0; n < 12; n += 1) nudgeQuestion(qs, 'a', 1);
  for (let n = 0; n < 12; n += 1) nudgeQuestion(qs, 'a', -1);
  assert.equal(qs.length, 3);
  assert.equal(qs.filter((q) => q.id === 'a').length, 1);
});

test('down then up returns a question to where it started', () => {
  const qs = make([['a', 1], ['b', 1], ['c', 2]]);
  const before = shape(qs);
  nudgeQuestion(qs, 'b', 1);
  nudgeQuestion(qs, 'b', -1);
  assert.equal(shape(qs), before);
});
