/**
 * Smoke tests for the importers — the one place where losing the tech team's
 * work is a real risk.
 *
 * Run with:  npm test
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import { parseAudience, parseBulkText, parseQuestionsCsv, questionsToCsv } from '../lib/parse.ts';

test('CSV: a quoted comma stays inside one field', () => {
  const csv = `round,question,answer,points
1,"Chai, coffee or nothing?","Chai, obviously",40
1,"Chai, coffee or nothing?","Coffee",25`;
  const { questions } = parseQuestionsCsv(csv);
  assert.equal(questions.length, 1);
  assert.equal(questions[0].text, 'Chai, coffee or nothing?');
  assert.equal(questions[0].answers[0].text, 'Chai, obviously');
  assert.equal(questions[0].answers[0].points, 40);
});

test('CSV: a quoted newline does not split the record', () => {
  const csv = `round,question,answer,points
1,"Line one
line two","An answer",30`;
  const { questions } = parseQuestionsCsv(csv);
  assert.equal(questions.length, 1);
  assert.match(questions[0].text, /Line one\s+line two/);
  assert.equal(questions[0].answers[0].text, 'An answer');
});

test('CSV: a UTF-8 BOM from Excel is stripped', () => {
  const csv = `﻿round,question,answer,points\n1,"Q","A",10`;
  const { questions } = parseQuestionsCsv(csv);
  assert.equal(questions.length, 1);
  assert.equal(questions[0].answers[0].points, 10);
});

test('CSV: CRLF line endings parse identically', () => {
  const csv = 'round,question,answer,points\r\n1,"Q","A",10\r\n1,"Q","B",5\r\n';
  const { questions } = parseQuestionsCsv(csv);
  assert.equal(questions.length, 1);
  assert.equal(questions[0].answers.filter((a) => a.text).length, 2);
});

test('CSV: one stray extra column does not flip a long file to wide', () => {
  // The header says long; a trailing note column must not explode every answer
  // row into its own junk question.
  const csv = `round,question,answer,points,note
1,"Q","A",10,ignore me
1,"Q","B",5,ignore me
1,"Q","C",3,ignore me`;
  const { questions } = parseQuestionsCsv(csv);
  assert.equal(questions.length, 1, 'should stay a single question');
  assert.equal(questions[0].answers.filter((a) => a.text).length, 3);
});

test('CSV: same question text in different rounds stays separate', () => {
  const csv = `round,question,answer,points
1,"Same wording","A",10
2,"Same wording","B",20`;
  const { questions } = parseQuestionsCsv(csv);
  assert.equal(questions.length, 2);
  assert.deepEqual(
    questions.map((q) => q.round),
    [1, 2]
  );
});

test('CSV: wide format still works', () => {
  const csv = `round,question,a1,p1,a2,p2
1,"Q","First",30,"Second",20`;
  const { questions } = parseQuestionsCsv(csv);
  assert.equal(questions.length, 1);
  assert.equal(questions[0].answers[0].text, 'First');
  assert.equal(questions[0].answers[1].points, 20);
});

test('CSV: export round-trips back through the importer', () => {
  const original = `round,question,answer,points
1,"Tricky, question","Answer ""quoted""",40
2,"Second one","Plain",12`;
  const first = parseQuestionsCsv(original).questions;
  const round2 = parseQuestionsCsv(questionsToCsv(first)).questions;
  assert.equal(round2.length, first.length);
  assert.equal(round2[0].text, first[0].text);
  assert.equal(round2[0].answers[0].text, first[0].answers[0].text);
  assert.equal(round2[1].round, 2);
});

test('bulk: an answer starting with Q is not read as a new question', () => {
  const text = `Q: Name something you do in class
Quick maths | 30
Quietly sleep | 22`;
  const { questions } = parseBulkText(text);
  assert.equal(questions.length, 1);
  assert.equal(questions[0].text, 'Name something you do in class');
  assert.equal(questions[0].answers[0].text, 'Quick maths');
  assert.equal(questions[0].answers[1].text, 'Quietly sleep');
});

test('bulk: ROUND markers switch rounds', () => {
  const text = `ROUND 2
Q: First
A one | 10
---
Q: Second
B one | 8`;
  const { questions } = parseBulkText(text);
  assert.equal(questions.length, 2);
  assert.ok(questions.every((q) => q.round === 2));
});

test('bulk: always pads to exactly 8 answer slots', () => {
  const { questions } = parseBulkText('Q: Short one\nOnly answer | 50');
  assert.equal(questions[0].answers.length, 8);
  assert.equal(questions[0].answers.filter((a) => a.text).length, 1);
});

test('audience: detail is optional and duplicates are dropped', () => {
  const people = parseAudience(`Aayush, CSE-B
Priya
Aayush, CSE-B
Rohan - ME-1`);
  assert.equal(people.length, 3);
  assert.equal(people[0].detail, 'CSE-B');
  assert.equal(people[1].detail, '');
  assert.equal(people[2].name, 'Rohan');
  assert.ok(people.every((p) => p.score === 0));
});
