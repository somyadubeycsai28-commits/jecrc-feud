/**
 * Importers. The tech team owns all content, so these are deliberately
 * forgiving: they accept the three shapes people actually produce — a pasted
 * block, a spreadsheet export, and a JSON backup from this app.
 */

import {
  ANSWERS_PER_QUESTION,
  emptyAnswer,
  makeId,
  type Answer,
  type Player,
  type Question,
} from './types.ts';

export type ParseResult = {
  questions: Question[];
  errors: string[];
  warnings: string[];
};

/** Pads to exactly 8 slots and trims anything past the limit. */
function padAnswers(answers: Answer[], size = ANSWERS_PER_QUESTION): Answer[] {
  const out = answers.slice(0, size);
  while (out.length < size) out.push(emptyAnswer());
  return out;
}

/** Splits "text | 32", "text, 32", "text<TAB>32" or "text 32" into parts. */
function splitAnswerLine(line: string): { text: string; points: number } | null {
  const trimmed = line.trim().replace(/^[-*•]\s*/, '').replace(/^\d+[.)]\s*/, '');
  if (!trimmed) return null;

  for (const sep of ['|', '\t', ';', ',']) {
    const idx = trimmed.lastIndexOf(sep);
    if (idx > 0) {
      const text = trimmed.slice(0, idx).trim();
      const pts = Number(trimmed.slice(idx + 1).trim());
      if (text && Number.isFinite(pts)) return { text, points: Math.round(pts) };
    }
  }

  // Fall back to "some answer 32" — trailing number is the score.
  const m = trimmed.match(/^(.*?)[\s\-–—]+(\d{1,3})$/);
  if (m && m[1].trim()) {
    return { text: m[1].trim(), points: Number(m[2]) };
  }

  return { text: trimmed, points: 0 };
}

/**
 * A question marker must carry punctuation ("Q:", "Q.", "Question -"). Without
 * that requirement an ordinary answer beginning with the letter q — "Quick
 * maths | 20" — was being swallowed as a new question, truncating the previous
 * one and destroying the answer text.
 */
const QUESTION_PREFIX = /^(?:q|question|\d+\s*[.)]\s*q(?:uestion)?)\s*[.:)\-]\s*/i;
/** Unambiguously an answer row: a separator followed by a trailing number. */
const ANSWER_SHAPE = /[|;\t,]\s*\d{1,3}\s*$/;
const ROUND_MARKER = /^(?:round|r)\s*[-:# ]?\s*(\d+)\s*$/i;
const DIVIDER = /^\s*(?:-{3,}|={3,}|\*{3,}|#{3,})\s*$/;

/**
 * Bulk paste format:
 *
 *   ROUND 1
 *   Q: Name something every fresher does on day one
 *   Takes selfies | 32
 *   Gets lost | 24
 *   ---
 *   Q: ...
 *
 * Round markers and the `Q:` prefix are both optional; a blank line or a
 * divider starts the next question.
 */
export function parseBulkText(input: string): ParseResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const questions: Question[] = [];

  const lines = input.replace(/\r\n?/g, '\n').split('\n');
  let round = 1;
  let current: Question | null = null;
  let pending: Answer[] = [];

  const commit = () => {
    if (!current) return;
    if (pending.length === 0) {
      warnings.push(`"${current.text.slice(0, 40)}" has no answers — skipped.`);
      current = null;
      return;
    }
    if (pending.length < ANSWERS_PER_QUESTION) {
      warnings.push(
        `"${current.text.slice(0, 40)}" has ${pending.length} answers (8 expected) — blanks added.`
      );
    }
    current.answers = padAnswers(pending);
    questions.push(current);
    current = null;
    pending = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();

    if (!line || DIVIDER.test(line)) {
      // Blank line only ends a question once it has collected answers.
      if (current && pending.length > 0) commit();
      continue;
    }

    const roundMatch = line.match(ROUND_MARKER);
    if (roundMatch) {
      commit();
      round = Math.max(1, Number(roundMatch[1]));
      continue;
    }

    // An answer-shaped line is never a question, whatever it starts with.
    const isExplicitQuestion = QUESTION_PREFIX.test(line) && !ANSWER_SHAPE.test(line);
    if (isExplicitQuestion || (!current && !line.match(/\d+\s*$/))) {
      if (isExplicitQuestion) commit();
      if (!current) {
        current = {
          id: makeId('q'),
          round,
          text: line.replace(QUESTION_PREFIX, '').trim(),
          answers: [],
        };
        pending = [];
        continue;
      }
    }

    if (!current) {
      current = { id: makeId('q'), round, text: line, answers: [] };
      pending = [];
      continue;
    }

    const parsed = splitAnswerLine(line);
    if (!parsed) continue;
    if (pending.length >= ANSWERS_PER_QUESTION) {
      warnings.push(
        `"${current.text.slice(0, 40)}" had more than 8 answers — extras ignored.`
      );
      continue;
    }
    pending.push({ id: makeId('a'), text: parsed.text, points: parsed.points, revealed: false });
  }

  commit();

  if (questions.length === 0) {
    errors.push('No questions found. Check the format and try again.');
  }

  return { questions, errors, warnings };
}

/* ------------------------------------------------------------------ */
/* CSV                                                                 */
/* ------------------------------------------------------------------ */

/** RFC-4180-ish splitter: handles quoted fields and escaped quotes. */
export function splitCsvRow(row: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;

  for (let i = 0; i < row.length; i += 1) {
    const ch = row[i];
    if (inQuotes) {
      if (ch === '"') {
        if (row[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out.map((c) => c.trim());
}

/**
 * Tokenises a whole CSV in one pass.
 *
 * Splitting on newlines first (the obvious approach) corrupts any field that
 * legitimately contains a line break — including files this app exports itself.
 * Tracking quote state across newlines is the only correct way to do it.
 * Also strips a UTF-8 BOM, which Excel puts at the front of every file it saves.
 */
function csvRows(text: string): string[][] {
  const s = text.replace(/^﻿/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let inQuotes = false;

  const endField = () => {
    row.push(cur.trim());
    cur = '';
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
  };

  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (inQuotes) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      endField();
    } else if (ch === '\n') {
      endRow();
    } else if (ch === '\r') {
      if (s[i + 1] === '\n') i += 1;
      endRow();
    } else {
      cur += ch;
    }
  }
  endRow();

  return rows.filter((r) => r.some((c) => c !== ''));
}

/**
 * Two CSV shapes are accepted.
 *
 * Long  — one row per answer:   round, question, answer, points
 * Wide  — one row per question: round, question, a1, p1, a2, p2, ... a8, p8
 *
 * A header row is detected and skipped automatically.
 */
export function parseQuestionsCsv(text: string): ParseResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const rows = csvRows(text);

  if (rows.length === 0) {
    return { questions: [], errors: ['The file is empty.'], warnings };
  }

  const first = rows[0].map((c) => c.toLowerCase());
  const hasHeader =
    first.includes('question') || first.includes('answer') || first.includes('round');
  const body = hasHeader ? rows.slice(1) : rows;

  if (body.length === 0) {
    return { questions: [], errors: ['The file has a header but no rows.'], warnings };
  }

  /**
   * Shape detection. Inferring from row length alone was dangerous: a single
   * stray trailing column anywhere in a long-format file flipped the whole
   * import to wide and exploded every answer row into its own junk question.
   * The header is authoritative when present; otherwise every row must look
   * wide before we treat the file as wide.
   */
  let wide: boolean;
  if (hasHeader && (first.includes('answer') || first.includes('points'))) {
    wide = false;
  } else if (hasHeader && first.some((c) => /^a\d+$/.test(c))) {
    wide = true;
  } else {
    wide = body.every((r) => r.length > 5);
  }
  warnings.push(
    `Read as ${wide ? 'wide' : 'long'} format (${body.length} rows). If that is wrong, check the header row.`
  );

  const questions: Question[] = [];

  if (wide) {
    for (const [i, row] of body.entries()) {
      const round = Math.max(1, Number(row[0]) || 1);
      const text2 = row[1]?.trim();
      if (!text2) {
        warnings.push(`Row ${i + 1} has no question text — skipped.`);
        continue;
      }
      const answers: Answer[] = [];
      for (let c = 2; c < row.length && answers.length < ANSWERS_PER_QUESTION; c += 2) {
        const at = row[c]?.trim();
        if (!at) continue;
        answers.push({
          id: makeId('a'),
          text: at,
          points: Math.round(Number(row[c + 1]) || 0),
          revealed: false,
        });
      }
      if (answers.length === 0) {
        warnings.push(`"${text2.slice(0, 40)}" has no answers — skipped.`);
        continue;
      }
      questions.push({ id: makeId('q'), round, text: text2, answers: padAnswers(answers) });
    }
  } else {
    /**
     * Long format — a new question starts whenever the round or the question
     * text changes from the previous row. Grouping by text alone silently
     * merged two genuinely different questions that happened to share wording
     * (or the same question deliberately reused in another round), which this
     * app's own CSV export could then never round-trip.
     */
    type Group = { round: number; text: string; answers: Answer[] };
    const groups: Group[] = [];
    const seenKeys = new Set<string>();
    let currentGroup: Group | null = null;
    let currentKey = '';

    for (const [i, row] of body.entries()) {
      const round = Math.max(1, Number(row[0]) || 1);
      const qText = row[1]?.trim();
      const aText = row[2]?.trim();
      const pts = Math.round(Number(row[3]) || 0);

      if (!qText) {
        warnings.push(`Row ${i + 1} has no question text — skipped.`);
        continue;
      }

      const key = `${round} ${qText}`;
      if (!currentGroup || key !== currentKey) {
        if (seenKeys.has(key)) {
          warnings.push(
            `"${qText.slice(0, 40)}" (round ${round}) appears in more than one block — kept as separate questions.`
          );
        }
        seenKeys.add(key);
        currentGroup = { round, text: qText, answers: [] };
        currentKey = key;
        groups.push(currentGroup);
      }

      if (aText) {
        if (currentGroup.answers.length < ANSWERS_PER_QUESTION) {
          currentGroup.answers.push({
            id: makeId('a'),
            text: aText,
            points: pts,
            revealed: false,
          });
        } else {
          warnings.push(`"${qText.slice(0, 40)}" had more than 8 answers — extras ignored.`);
        }
      }
    }

    for (const g of groups) {
      if (g.answers.length === 0) {
        warnings.push(`"${g.text.slice(0, 40)}" has no answers — skipped.`);
        continue;
      }
      questions.push({
        id: makeId('q'),
        round: g.round,
        text: g.text,
        answers: padAnswers(g.answers),
      });
    }
  }

  if (questions.length === 0) errors.push('No usable questions found in that file.');
  return { questions, errors, warnings };
}

/* ------------------------------------------------------------------ */
/* Audience list                                                       */
/* ------------------------------------------------------------------ */

/**
 * One person per line. An optional detail (branch/section/roll) can follow a
 * comma, pipe, tab or dash:  "Aayush Sharma, CSE-B"
 */
export function parseAudience(input: string): Player[] {
  const seen = new Set<string>();
  const players: Player[] = [];

  for (const raw of input.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim().replace(/^\d+[.)]\s*/, '');
    if (!line) continue;

    let name = line;
    let detail = '';
    const m = line.match(/^(.*?)\s*[,|\t]\s*(.+)$/) || line.match(/^(.*?)\s+[-–—]\s+(.+)$/);
    if (m) {
      name = m[1].trim();
      detail = m[2].trim();
    }
    if (!name) continue;

    const key = `${name.toLowerCase()}|${detail.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);

    players.push({ id: makeId('p'), name, detail, score: 0 });
  }

  return players;
}

/* ------------------------------------------------------------------ */
/* Export                                                              */
/* ------------------------------------------------------------------ */

export function questionsToCsv(questions: Question[]): string {
  // Collapse any embedded newline so every record stays on one line — belt and
  // braces alongside the quote-aware reader.
  const esc = (v: string) => `"${v.replace(/\r?\n/g, ' ').replace(/"/g, '""')}"`;
  const rows = ['round,question,answer,points'];
  for (const q of questions) {
    for (const a of q.answers) {
      if (!a.text.trim()) continue;
      rows.push([q.round, esc(q.text), esc(a.text), a.points].join(','));
    }
  }
  return rows.join('\n');
}

export function downloadFile(filename: string, contents: string, mime = 'application/json') {
  if (typeof window === 'undefined') return;
  const blob = new Blob([contents], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
