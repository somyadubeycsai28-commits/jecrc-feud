/**
 * Tests for "what comes after this round?".
 *
 * Every NEXT ROUND control in the show — the thank-you screen on the projector,
 * the same screen in the control panel, the corner button on a live board, the
 * flow arrows — asks this one question, so it has to answer the awkward cases
 * the same way each time. The awkward case is a current round that is not in
 * the list of rounds holding questions, which happens the moment a round's last
 * question is deleted or a round is opened by number.
 *
 * Run with:  npm test
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultState, nextRoundAfter, type GameState } from '../lib/types.ts';

/** A game whose questions sit in exactly these rounds. */
function gameWithRounds(rounds: number[]): GameState {
  const s = defaultState();
  s.questions = rounds.map((round, i) => ({
    id: `q${i}`,
    round,
    text: `question ${i}`,
    answers: [],
  }));
  return s;
}

test('the next round is the one after it in the running order', () => {
  const s = gameWithRounds([1, 2, 3]);
  assert.equal(nextRoundAfter(s, 1), 2);
  assert.equal(nextRoundAfter(s, 2), 3);
});

test('the last round has nothing after it', () => {
  const s = gameWithRounds([1, 2, 3]);
  assert.equal(nextRoundAfter(s, 3), null);
});

test('the special round is only the end of the show when it is the last round', () => {
  // The student council round sits in the middle of the running order here, so
  // the thank-you screen must still offer a way onward.
  const s = gameWithRounds([1, 2, 3, 4]);
  s.settings.special.round = 2;
  assert.equal(nextRoundAfter(s, 2), 3);

  s.settings.special.round = 4;
  assert.equal(nextRoundAfter(s, 4), null);
});

test('gaps in the round numbers are skipped', () => {
  const s = gameWithRounds([1, 3, 7]);
  assert.equal(nextRoundAfter(s, 1), 3);
  assert.equal(nextRoundAfter(s, 3), 7);
});

test('a round with no questions of its own still points forward, not back to the start', () => {
  // Round 3 holds nothing — the operator deleted its last question, or opened
  // it by number. Counting places along the list used to fall through to the
  // first round and offer "next → Round 1" in the middle of the show.
  const s = gameWithRounds([1, 2, 4, 5]);
  assert.equal(nextRoundAfter(s, 3), 4);
});

test('a round past the end of the show has nothing after it', () => {
  const s = gameWithRounds([1, 2]);
  assert.equal(nextRoundAfter(s, 9), null);
});

test('a show with no questions at all has nowhere to go', () => {
  const s = gameWithRounds([]);
  assert.equal(nextRoundAfter(s, 1), null);
});
