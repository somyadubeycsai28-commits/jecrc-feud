'use client';

/**
 * ADMIN / CONTENT MANAGER
 *
 * The tech team owns 100% of the content, so this screen is the only place it
 * comes from. Nothing here is pre-filled and nothing is invented.
 *
 * Losing work is the one unacceptable failure mode, so:
 *  - every change writes straight through to the shared store (no "unsaved" state
 *    beyond the single question currently in the form),
 *  - every destructive action is behind a confirm(),
 *  - export is always one click away on the Settings tab,
 *  - importers report their warnings instead of dropping rows quietly.
 */

import Link from 'next/link';
// Aliased because React's DragEvent would otherwise be shadowed by the DOM one.
import { useRef, useState, type ChangeEvent, type DragEvent as ReactDragEvent } from 'react';
import { hardReset, useGame, useStorageHealth } from '@/lib/store';
import {
  downloadFile,
  parseAudience,
  parseBulkText,
  parseQuestionsCsv,
  questionsToCsv,
} from '@/lib/parse';
import {
  ANSWERS_PER_QUESTION,
  MAX_STRIKES,
  defaultState,
  emptyAnswer,
  makeId,
  swapQuestions,
  type Answer,
  type GameState,
  type Phase,
  type Player,
  type Question,
} from '@/lib/types';

/* ------------------------------------------------------------------ */
/* Local types                                                         */
/* ------------------------------------------------------------------ */

type Tab = 'questions' | 'audience' | 'settings';

/** What every panel shows back to the operator after an action. */
type Report = { ok: string; warnings: string[]; errors: string[] };

/** Points are held as a string so the number box can be emptied while typing. */
type DraftAnswer = { id: string; text: string; points: string; revealed: boolean };

type FileMode = 'add' | 'replace';

const PHASES: Phase[] = ['title', 'question', 'roundbreak', 'thanks', 'blackout'];

/* ------------------------------------------------------------------ */
/* Small pure helpers                                                  */
/* ------------------------------------------------------------------ */

function report(ok: string, warnings: string[] = [], errors: string[] = []): Report {
  return { ok, warnings, errors };
}

function fail(...errors: string[]): Report {
  return { ok: '', warnings: [], errors };
}

function s(n: number, one: string, many: string): string {
  return n === 1 ? one : many;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function blankDraftAnswers(): DraftAnswer[] {
  return Array.from({ length: ANSWERS_PER_QUESTION }, () => ({
    id: makeId('da'),
    text: '',
    points: '',
    revealed: false,
  }));
}

function filledCount(q: Question): number {
  return q.answers.reduce((n, a) => (a.text.trim() ? n + 1 : n), 0);
}

function questionPoints(q: Question): number {
  return q.answers.reduce((sum, a) => (a.text.trim() ? sum + a.points : sum), 0);
}

function toPoints(raw: string | number | undefined): number {
  const n = Math.round(Number(raw));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** The board can only play a question that still exists. */
function keepCurrentValid(d: GameState): void {
  if (d.currentQuestionId && !d.questions.some((q) => q.id === d.currentQuestionId)) {
    d.currentQuestionId = null;
  }
}

/** The spotlight can only point at somebody still on the list. */
function keepSpotlightValid(d: GameState): void {
  if (d.spotlight.playerId && !d.audience.some((p) => p.id === d.spotlight.playerId)) {
    d.spotlight = { ...d.spotlight, playerId: null, spinning: false };
  }
}

/* ------------------------------------------------------------------ */
/* JSON coercion — hand-edited or half-broken files must not crash us  */
/* ------------------------------------------------------------------ */

function coerceQuestions(
  raw: unknown,
  opts: { keepIds: boolean; keepRevealed: boolean }
): { questions: Question[]; warnings: string[] } {
  const warnings: string[] = [];
  const questions: Question[] = [];
  if (!Array.isArray(raw)) return { questions, warnings };

  raw.forEach((item, i) => {
    if (!item || typeof item !== 'object') {
      warnings.push(`Entry ${i + 1} is not a question object — skipped.`);
      return;
    }
    const q = item as Partial<Question>;
    const text = typeof q.text === 'string' ? q.text.trim() : '';
    if (!text) {
      warnings.push(`Entry ${i + 1} has no question text — skipped.`);
      return;
    }

    const source = Array.isArray(q.answers) ? q.answers : [];
    const answers: Answer[] = [];
    for (const entry of source) {
      if (answers.length >= ANSWERS_PER_QUESTION) {
        warnings.push(`"${text.slice(0, 40)}" had more than 8 answers — extras ignored.`);
        break;
      }
      if (!entry || typeof entry !== 'object') continue;
      const a = entry as Partial<Answer>;
      answers.push({
        id: opts.keepIds && typeof a.id === 'string' && a.id ? a.id : makeId('a'),
        text: typeof a.text === 'string' ? a.text.trim() : '',
        points: toPoints(a.points),
        revealed: opts.keepRevealed ? a.revealed === true : false,
      });
    }
    while (answers.length < ANSWERS_PER_QUESTION) answers.push(emptyAnswer());

    if (!answers.some((a) => a.text !== '')) {
      warnings.push(`"${text.slice(0, 40)}" has no answers — skipped.`);
      return;
    }

    const round = Math.max(1, Math.round(Number(q.round)) || 1);
    questions.push({
      id: opts.keepIds && typeof q.id === 'string' && q.id ? q.id : makeId('q'),
      round,
      text,
      answers,
    });
  });

  return { questions, warnings };
}

function coercePlayers(raw: unknown): Player[] {
  if (!Array.isArray(raw)) return [];
  const out: Player[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const p = item as Partial<Player>;
    const name = typeof p.name === 'string' ? p.name.trim() : '';
    if (!name) continue;
    out.push({
      id: typeof p.id === 'string' && p.id ? p.id : makeId('p'),
      name,
      detail: typeof p.detail === 'string' ? p.detail.trim() : '',
      score: Math.round(Number(p.score)) || 0,
    });
  }
  return out;
}

/** Rebuilds a complete, sane GameState from whatever was in the backup file. */
function coerceState(raw: unknown): { next: GameState | null; warnings: string[]; errors: string[] } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { next: null, warnings: [], errors: ['That file is not a JECRC FRENZY backup.'] };
  }
  const p = raw as Partial<GameState>;
  if (!Array.isArray(p.questions) && !Array.isArray(p.audience)) {
    return {
      next: null,
      warnings: [],
      errors: ['That JSON has no "questions" and no "audience" list, so it is not a backup from this app.'],
    };
  }

  const base = defaultState();
  const parsed = coerceQuestions(p.questions, { keepIds: true, keepRevealed: true });

  const next: GameState = {
    ...base,
    ...p,
    version: base.version,
    questions: parsed.questions,
    audience: coercePlayers(p.audience),
    settings: {
      ...base.settings,
      ...(p.settings ?? {}),
      answersPerQuestion: ANSWERS_PER_QUESTION,
    },
    spotlight: { ...base.spotlight, ...(p.spotlight ?? {}) },
    sound: { ...base.sound, ...(p.sound ?? {}) },
  };

  next.settings.eventTitle =
    typeof next.settings.eventTitle === 'string' && next.settings.eventTitle.trim()
      ? next.settings.eventTitle
      : base.settings.eventTitle;
  next.settings.eventSubtitle =
    typeof next.settings.eventSubtitle === 'string'
      ? next.settings.eventSubtitle
      : base.settings.eventSubtitle;
  next.settings.totalRounds = Math.max(1, Math.min(10, Math.round(Number(next.settings.totalRounds)) || 1));
  next.currentRound = Math.max(1, Math.round(Number(next.currentRound)) || 1);
  next.strikes = Math.max(0, Math.min(MAX_STRIKES, Math.round(Number(next.strikes)) || 0));
  next.phase = PHASES.includes(next.phase) ? next.phase : 'title';
  next.spotlight.spinning = false;
  if (typeof next.currentQuestionId !== 'string') next.currentQuestionId = null;
  keepCurrentValid(next);
  keepSpotlightValid(next);

  return { next, warnings: parsed.warnings, errors: [] };
}

/** One clearly-labelled template row so the shape of a question is obvious. */
function exampleQuestion(round: number): Question {
  const points = [40, 30, 25, 20, 15, 10, 5, 5];
  return {
    id: makeId('q'),
    round,
    text: 'EXAMPLE - replace me',
    answers: points.map((pts, i) => ({
      id: makeId('a'),
      text: `Placeholder answer ${i + 1} - replace me`,
      points: pts,
      revealed: false,
    })),
  };
}

/* ------------------------------------------------------------------ */
/* Shared notice block                                                 */
/* ------------------------------------------------------------------ */

function ReportBlock({ data }: { data: Report | null }) {
  if (!data) return null;
  const { ok, warnings, errors } = data;
  if (!ok && warnings.length === 0 && errors.length === 0) return null;

  return (
    <>
      {ok ? <div className="notice notice-ok">{ok}</div> : null}

      {errors.length > 0 ? (
        <div className="notice notice-bad">
          <b>
            {errors.length} {s(errors.length, 'problem', 'problems')}
          </b>
          <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
            {errors.map((m, i) => (
              <li key={`e${i}-${m}`}>{m}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {warnings.length > 0 ? (
        <div className="notice notice-warn">
          <b>
            {warnings.length} {s(warnings.length, 'warning', 'warnings')} &mdash; listed so nothing is
            dropped silently
          </b>
          <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
            {warnings.map((m, i) => (
              <li key={`w${i}-${m}`}>{m}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

const BULK_SAMPLE = `ROUND 1
Q: Your first question here
First answer | 32
Second answer | 24
---
Q: Your second question here
First answer | 40
Second answer | 18`;

export default function AdminPage() {
  const { state, update, replace } = useGame();
  // Probed on mount, so a browser that silently refuses to persist is caught
  // BEFORE a night of typing is lost rather than after.
  const storageOk = useStorageHealth();

  const [tab, setTab] = useState<Tab>('questions');

  // Question form
  const [draftText, setDraftText] = useState('');
  const [draftRound, setDraftRound] = useState(1);
  const [draftAnswers, setDraftAnswers] = useState<DraftAnswer[]>(() => blankDraftAnswers());
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formReport, setFormReport] = useState<Report | null>(null);

  // Drag-to-swap. `dragId` is the question in hand, `overId` the one it is
  // hovering over and would trade places with.
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);

  // Bulk paste
  const [bulkText, setBulkText] = useState('');
  const [bulkReport, setBulkReport] = useState<Report | null>(null);

  // File import
  const [fileMode, setFileMode] = useState<FileMode>('add');
  const [fileReport, setFileReport] = useState<Report | null>(null);

  // Audience
  const [audienceText, setAudienceText] = useState('');
  const [audienceReport, setAudienceReport] = useState<Report | null>(null);

  // Settings / backup
  const [settingsReport, setSettingsReport] = useState<Report | null>(null);

  const formRef = useRef<HTMLDivElement | null>(null);

  // Never read localStorage during render — useGame hands back null until the
  // browser has hydrated, and this placeholder is what keeps SSR and client
  // markup identical.
  if (!state) {
    return (
      <main className="app-shell">
        <p className="empty-note">Loading&hellip;</p>
      </main>
    );
  }

  /* ---------------- derived ---------------- */

  const questions = state.questions;
  const audience = state.audience;
  const roundCount = Math.max(1, Math.min(10, Math.round(state.settings.totalRounds) || 1));

  const roundOptions: number[] = Array.from({ length: roundCount }, (_, i) => i + 1);
  if (!roundOptions.includes(draftRound)) roundOptions.push(draftRound);
  roundOptions.sort((a, b) => a - b);

  const usedRounds = [...new Set(questions.map((q) => q.round))].sort((a, b) => a - b);

  /* ---------------- question form ---------------- */

  function resetForm(): void {
    setDraftText('');
    setDraftAnswers(blankDraftAnswers());
    setEditingId(null);
  }

  function setAnswerField(id: string, patch: Partial<DraftAnswer>): void {
    setDraftAnswers((prev) => prev.map((a) => (a.id === id ? { ...a, ...patch } : a)));
  }

  function saveQuestion(): void {
    const text = draftText.trim();
    if (!text) {
      setFormReport(fail('The question text cannot be blank.'));
      return;
    }

    const built: Answer[] = draftAnswers.map((a) => {
      const answerText = a.text.trim();
      return {
        id: a.id,
        text: answerText,
        points: toPoints(a.points),
        revealed: answerText ? a.revealed : false,
      };
    });

    const filled = built.filter((a) => a.text !== '');
    if (filled.length === 0) {
      setFormReport(fail('Add at least one answer before saving.'));
      return;
    }

    // A survey board always reads highest first; blanks sink to the bottom.
    const answers = [
      ...filled.sort((x, y) => y.points - x.points),
      ...built.filter((a) => a.text === ''),
    ];

    const wasEditing = editingId;
    update((d) => {
      if (wasEditing) {
        const idx = d.questions.findIndex((q) => q.id === wasEditing);
        if (idx >= 0) {
          d.questions[idx] = { id: wasEditing, round: draftRound, text, answers };
          return;
        }
      }
      d.questions.push({ id: makeId('q'), round: draftRound, text, answers });
    });

    const warnings =
      filled.length < ANSWERS_PER_QUESTION
        ? [
            `Only ${filled.length} of ${ANSWERS_PER_QUESTION} answers are filled in — the board will show ${
              ANSWERS_PER_QUESTION - filled.length
            } empty ${s(ANSWERS_PER_QUESTION - filled.length, 'slot', 'slots')}.`,
          ]
        : [];

    setFormReport(
      report(wasEditing ? 'Question updated and saved.' : 'Question saved.', warnings)
    );
    resetForm();
  }

  function editQuestion(q: Question): void {
    const loaded: DraftAnswer[] = q.answers.slice(0, ANSWERS_PER_QUESTION).map((a) => ({
      id: a.id,
      text: a.text,
      points: a.text.trim() ? String(a.points) : '',
      revealed: a.revealed,
    }));
    while (loaded.length < ANSWERS_PER_QUESTION) {
      loaded.push({ id: makeId('da'), text: '', points: '', revealed: false });
    }

    setEditingId(q.id);
    setDraftText(q.text);
    setDraftRound(Math.max(1, q.round));
    setDraftAnswers(loaded);
    setFormReport(report(`Editing "${q.text.slice(0, 50)}". Press Save question to keep the changes.`));
    setTab('questions');
    formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function duplicateQuestion(id: string): void {
    update((d) => {
      const idx = d.questions.findIndex((q) => q.id === id);
      if (idx < 0) return;
      const src = d.questions[idx];
      const copy: Question = {
        id: makeId('q'),
        round: src.round,
        text: `${src.text} (copy)`,
        answers: src.answers.map((a) => ({
          id: makeId('a'),
          text: a.text,
          points: a.points,
          revealed: false,
        })),
      };
      d.questions.splice(idx + 1, 0, copy);
    });
    setFormReport(report('Question duplicated.'));
  }

  function deleteQuestion(q: Question): void {
    if (!window.confirm(`Delete "${q.text.slice(0, 60)}"? This cannot be undone.`)) return;
    if (editingId === q.id) resetForm();
    update((d) => {
      d.questions = d.questions.filter((item) => item.id !== q.id);
      keepCurrentValid(d);
    });
    setFormReport(report('Question deleted.'));
  }

  /** Swaps with the neighbouring question inside the same round. */
  function moveQuestion(id: string, dir: -1 | 1): void {
    update((d) => {
      const idx = d.questions.findIndex((q) => q.id === id);
      if (idx < 0) return;
      const round = d.questions[idx].round;
      const sameRound = d.questions
        .map((q, i) => ({ id: q.id, round: q.round, i }))
        .filter((x) => x.round === round);
      const pos = sameRound.findIndex((x) => x.id === id);
      const target = sameRound[pos + dir];
      if (!target) return;
      const held = d.questions[idx];
      d.questions[idx] = d.questions[target.i];
      d.questions[target.i] = held;
    });
  }

  /* ---------------- drag to swap ---------------- */

  /**
   * Drag swaps two questions inside one round — the same move the arrows make,
   * just over any distance instead of one step.
   *
   * A question never changes round by being dragged. Rounds are the running
   * order of the show, and silently moving a question into a different one is
   * not something a drag should be able to do by accident.
   */
  function onRowDragOver(e: ReactDragEvent<HTMLDivElement>, q: Question): void {
    if (!dragId) return;
    const dragged = questions.find((x) => x.id === dragId);
    const ok = Boolean(dragged) && dragged!.round === q.round && dragId !== q.id;
    if (!ok) {
      e.dataTransfer.dropEffect = 'none';
      // Only clear when it is actually ours, or we fight the row we are over.
      if (overId !== null) setOverId(null);
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    // dragover fires continuously; re-rendering the whole page on every event
    // is what made the drag feel like it was sticking.
    if (overId !== q.id) setOverId(q.id);
  }

  function onRowDrop(e: ReactDragEvent<HTMLDivElement>, q: Question): void {
    e.preventDefault();
    if (dragId && dragId !== q.id) {
      update((d) => swapQuestions(d.questions, dragId, q.id));
    }
    clearDrag();
  }

  function clearDrag(): void {
    setDragId(null);
    setOverId(null);
  }

  function deleteAllQuestions(): void {
    if (questions.length === 0) return;
    if (
      !window.confirm(
        `Delete ALL ${questions.length} ${s(questions.length, 'question', 'questions')}? ` +
          'Export a backup first if you are not certain. This cannot be undone.'
      )
    ) {
      return;
    }
    resetForm();
    update((d) => {
      d.questions = [];
      keepCurrentValid(d);
    });
    setFormReport(report('All questions deleted.'));
  }

  /* ---------------- bulk paste ---------------- */

  function applyBulk(mode: FileMode): void {
    if (!bulkText.trim()) {
      setBulkReport(fail('Paste your questions into the box first.'));
      return;
    }
    const res = parseBulkText(bulkText);
    if (res.questions.length === 0) {
      setBulkReport({
        ok: '',
        warnings: res.warnings,
        errors: res.errors.length > 0 ? res.errors : ['No questions could be read from that text.'],
      });
      return;
    }
    if (
      mode === 'replace' &&
      !window.confirm(
        `Replace all ${questions.length} saved ${s(questions.length, 'question', 'questions')} with the ` +
          `${res.questions.length} in the box? This cannot be undone.`
      )
    ) {
      return;
    }

    update((d) => {
      d.questions = mode === 'replace' ? res.questions : [...d.questions, ...res.questions];
      keepCurrentValid(d);
    });

    setBulkReport(
      report(
        `${mode === 'replace' ? 'Replaced everything with' : 'Added'} ${res.questions.length} ` +
          `${s(res.questions.length, 'question', 'questions')}. Saved.`,
        res.warnings,
        res.errors
      )
    );
  }

  /* ---------------- file import (questions) ---------------- */

  async function importQuestionFile(e: ChangeEvent<HTMLInputElement>): Promise<void> {
    const input = e.currentTarget;
    const file = input.files && input.files[0];
    if (!file) return;

    try {
      const text = await file.text();
      const name = file.name.toLowerCase();
      let parsed: Question[] = [];
      let warnings: string[] = [];
      let errors: string[] = [];

      if (name.endsWith('.json')) {
        const json: unknown = JSON.parse(text);
        let list: unknown[] | null = null;
        if (Array.isArray(json)) {
          list = json as unknown[];
        } else if (json && typeof json === 'object') {
          const holder = (json as { questions?: unknown }).questions;
          if (Array.isArray(holder)) list = holder as unknown[];
        }
        if (!list) {
          errors = ['That JSON is neither a list of questions nor a backup containing a "questions" list.'];
        } else {
          const res = coerceQuestions(list, { keepIds: false, keepRevealed: false });
          parsed = res.questions;
          warnings = res.warnings;
        }
      } else if (name.endsWith('.csv')) {
        const res = parseQuestionsCsv(text);
        parsed = res.questions;
        warnings = res.warnings;
        errors = res.errors;
      } else {
        const res = parseBulkText(text);
        parsed = res.questions;
        warnings = res.warnings;
        errors = res.errors;
      }

      if (parsed.length === 0) {
        setFileReport({
          ok: '',
          warnings,
          errors: errors.length > 0 ? errors : [`No usable questions were found in ${file.name}.`],
        });
        return;
      }

      if (
        fileMode === 'replace' &&
        !window.confirm(
          `Replace all ${questions.length} saved ${s(questions.length, 'question', 'questions')} with the ` +
            `${parsed.length} from ${file.name}? This cannot be undone.`
        )
      ) {
        setFileReport(report('Import cancelled. Nothing was changed.'));
        return;
      }

      const imported = parsed;
      update((d) => {
        d.questions = fileMode === 'replace' ? imported : [...d.questions, ...imported];
        keepCurrentValid(d);
      });

      setFileReport(
        report(
          `${fileMode === 'replace' ? 'Replaced everything with' : 'Added'} ${imported.length} ` +
            `${s(imported.length, 'question', 'questions')} from ${file.name}. Saved.`,
          warnings,
          errors
        )
      );
    } catch (err) {
      setFileReport(fail(`Could not read ${file.name}: ${errorMessage(err)}`));
    } finally {
      // Reset so the same file can be picked again.
      input.value = '';
    }
  }

  function addExampleQuestion(): void {
    update((d) => {
      d.questions.push(exampleQuestion(draftRound));
    });
    setFileReport(
      report(
        'A template question called "EXAMPLE - replace me" was added to the list below.',
        ['This is a dummy row to show the shape only. Delete it before the event.']
      )
    );
  }

  /* ---------------- audience ---------------- */

  function mergeAudience(incoming: Player[], mode: FileMode, source: string): void {
    if (incoming.length === 0) {
      setAudienceReport(fail(`No names could be read from ${source}.`));
      return;
    }

    if (
      mode === 'replace' &&
      !window.confirm(
        `Replace the whole audience list (${audience.length} ${s(audience.length, 'person', 'people')}) ` +
          `with these ${incoming.length}? Scores are carried over for anyone who appears in both lists.`
      )
    ) {
      return;
    }

    let added = 0;
    let skipped = 0;
    let carried = 0;

    update((d) => {
      const key = (p: Player) => `${p.name.toLowerCase()}|${p.detail.toLowerCase()}`;

      if (mode === 'replace') {
        const oldScores = new Map(d.audience.map((p) => [key(p), p] as const));
        d.audience = incoming.map((p) => {
          const prev = oldScores.get(key(p));
          if (prev) {
            carried += 1;
            return { ...p, id: prev.id, score: prev.score };
          }
          added += 1;
          return p;
        });
      } else {
        const existing = new Set(d.audience.map(key));
        for (const p of incoming) {
          if (existing.has(key(p))) {
            skipped += 1;
            continue;
          }
          existing.add(key(p));
          d.audience.push(p);
          added += 1;
        }
      }
      keepSpotlightValid(d);
    });

    const warnings: string[] = [];
    if (skipped > 0) {
      warnings.push(
        `${skipped} ${s(skipped, 'name was', 'names were')} already on the list and ${s(
          skipped,
          'was',
          'were'
        )} skipped — their existing scores are untouched.`
      );
    }
    if (carried > 0) {
      warnings.push(`${carried} ${s(carried, 'person', 'people')} kept their existing score.`);
    }

    setAudienceReport(
      report(
        mode === 'replace'
          ? `Audience list replaced with ${incoming.length} ${s(incoming.length, 'person', 'people')}. Saved.`
          : `Added ${added} new ${s(added, 'person', 'people')}. Saved.`,
        warnings
      )
    );
  }

  function applyAudienceText(mode: FileMode): void {
    if (!audienceText.trim()) {
      setAudienceReport(fail('Paste the names into the box first, one per line.'));
      return;
    }
    mergeAudience(parseAudience(audienceText), mode, 'that text');
  }

  async function importAudienceFile(e: ChangeEvent<HTMLInputElement>): Promise<void> {
    const input = e.currentTarget;
    const file = input.files && input.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      mergeAudience(parseAudience(text), 'add', file.name);
    } catch (err) {
      setAudienceReport(fail(`Could not read ${file.name}: ${errorMessage(err)}`));
    } finally {
      input.value = '';
    }
  }

  function removePlayer(p: Player): void {
    update((d) => {
      d.audience = d.audience.filter((item) => item.id !== p.id);
      keepSpotlightValid(d);
    });
    setAudienceReport(report(`${p.name} was removed from the list.`));
  }

  function clearAudience(): void {
    if (audience.length === 0) return;
    if (
      !window.confirm(
        `Clear the whole audience list (${audience.length} ${s(audience.length, 'person', 'people')}) ` +
          'including every score? This cannot be undone.'
      )
    ) {
      return;
    }
    update((d) => {
      d.audience = [];
      keepSpotlightValid(d);
    });
    setAudienceReport(report('The audience list is now empty.'));
  }

  /* ---------------- settings & backup ---------------- */

  function exportBackup(): void {
    downloadFile('jecrc-frenzy-backup.json', JSON.stringify(state, null, 2), 'application/json');
    setSettingsReport(report('Backup downloaded. Keep it somewhere safe.'));
  }

  function exportCsv(): void {
    if (questions.length === 0) {
      setSettingsReport(fail('There are no questions to export yet.'));
      return;
    }
    downloadFile('jecrc-frenzy-questions.csv', questionsToCsv(questions), 'text/csv');
    setSettingsReport(report('Questions exported as CSV.'));
  }

  async function importBackup(e: ChangeEvent<HTMLInputElement>): Promise<void> {
    const input = e.currentTarget;
    const file = input.files && input.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const { next, warnings, errors } = coerceState(JSON.parse(text) as unknown);
      if (!next) {
        setSettingsReport({ ok: '', warnings, errors });
        return;
      }
      if (
        !window.confirm(
          `Restore this backup? It replaces everything currently on this laptop: ` +
            `${next.questions.length} ${s(next.questions.length, 'question', 'questions')} and ` +
            `${next.audience.length} ${s(next.audience.length, 'person', 'people')}.`
        )
      ) {
        setSettingsReport(report('Restore cancelled. Nothing was changed.'));
        return;
      }
      replace(next);
      resetForm();
      setBulkText('');
      setAudienceText('');
      setSettingsReport(
        report(
          `Backup restored from ${file.name}: ${next.questions.length} ` +
            `${s(next.questions.length, 'question', 'questions')} and ${next.audience.length} ` +
            `${s(next.audience.length, 'person', 'people')}. Saved.`,
          warnings,
          errors
        )
      );
    } catch (err) {
      setSettingsReport(fail(`Could not read ${file.name}: ${errorMessage(err)}`));
    } finally {
      input.value = '';
    }
  }

  function resetEverything(): void {
    if (
      !window.confirm(
        'RESET EVERYTHING? This wipes every question, the whole audience list, all scores and all ' +
          'settings on this browser. Export a backup first if you are not certain.'
      )
    ) {
      return;
    }
    const fresh = hardReset();
    replace(fresh);
    resetForm();
    setBulkText('');
    setAudienceText('');
    setBulkReport(null);
    setFileReport(null);
    setAudienceReport(null);
    setFormReport(null);
    setDraftRound(1);
    setFileMode('add');
    setTab('questions');
    setSettingsReport(report('Everything was reset. You are starting from a blank slate.'));
  }

  /* ---------------- render ---------------- */

  const tabs: { id: Tab; label: string }[] = [
    { id: 'questions', label: `Questions (${questions.length})` },
    { id: 'audience', label: `Audience (${audience.length})` },
    { id: 'settings', label: 'Settings and backup' },
  ];

  return (
    <main className="app-shell">
      <header className="app-head">
        <div className="app-title">
          ADMIN
          <small>Questions, audience and backups</small>
        </div>
        <nav className="nav-links">
          <Link href="/board" className="btn btn-ghost btn-sm">
            Board
          </Link>
          <Link href="/control" className="btn btn-ghost btn-sm">
            Control
          </Link>
          <Link href="/" className="btn btn-ghost btn-sm">
            Home
          </Link>
        </nav>
      </header>

      {!storageOk && (
        <div className="notice notice-bad" role="alert">
          <b>THIS BROWSER IS NOT SAVING YOUR WORK.</b> Site data is blocked or the
          storage quota is full, so nothing you type here will survive a refresh.
          Export a backup now, then switch browser or leave private/incognito mode
          before you carry on.
        </div>
      )}

      <div className="row" style={{ marginBottom: 16 }}>
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            className={`btn ${tab === t.id ? 'btn-gold' : 'btn-ghost'}`}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* ================= QUESTIONS ================= */}
      {tab === 'questions' ? (
        <>
          <div className="grid-2">
            <div>
              {/* A. form editor */}
              <div className="panel" ref={formRef}>
                <div className="panel-title">
                  <span>Add / edit a question</span>
                  {editingId ? <span className="tag tag-warn">Editing</span> : null}
                </div>

                <ReportBlock data={formReport} />

                <label className="field">
                  <span>Question text</span>
                  <textarea
                    className="textarea"
                    style={{ minHeight: 76 }}
                    value={draftText}
                    onChange={(e) => setDraftText(e.target.value)}
                    placeholder="Type your survey question here"
                  />
                </label>

                <label className="field" style={{ maxWidth: 240 }}>
                  <span>Round</span>
                  <select
                    className="select"
                    value={draftRound}
                    onChange={(e) => setDraftRound(Math.max(1, Number(e.target.value) || 1))}
                  >
                    {roundOptions.map((r) => (
                      <option key={r} value={r}>
                        Round {r}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="field">
                  <span>Answers and points &mdash; sorted highest first when you save</span>
                  {draftAnswers.map((a, i) => (
                    <div
                      key={a.id}
                      style={{
                        display: 'grid',
                        gridTemplateColumns: '26px 1fr 92px',
                        gap: 8,
                        alignItems: 'center',
                        marginBottom: 8,
                      }}
                    >
                      <span className="ctrl-num">{i + 1}</span>
                      <input
                        className="input"
                        type="text"
                        aria-label={`Answer ${i + 1}`}
                        value={a.text}
                        onChange={(e) => setAnswerField(a.id, { text: e.target.value })}
                        placeholder={i === 0 ? 'Top survey answer' : `Answer ${i + 1}`}
                      />
                      <input
                        className="input input-sm"
                        type="number"
                        min={0}
                        step={1}
                        aria-label={`Points for answer ${i + 1}`}
                        value={a.points}
                        onChange={(e) => setAnswerField(a.id, { points: e.target.value })}
                        placeholder="pts"
                      />
                    </div>
                  ))}
                </div>

                <div className="row">
                  <button type="button" className="btn btn-gold" onClick={saveQuestion}>
                    Save question
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => {
                      resetForm();
                      setFormReport(null);
                    }}
                  >
                    Clear form
                  </button>
                  {editingId ? (
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={() => {
                        resetForm();
                        setFormReport(report('Edit cancelled. Nothing was changed.'));
                      }}
                    >
                      Cancel edit
                    </button>
                  ) : null}
                </div>
              </div>

              {/* B. bulk paste */}
              <div className="panel">
                <div className="panel-title">
                  <span>Bulk paste</span>
                </div>

                <ReportBlock data={bulkReport} />

                <textarea
                  className="textarea"
                  value={bulkText}
                  onChange={(e) => setBulkText(e.target.value)}
                  placeholder={BULK_SAMPLE}
                  aria-label="Bulk question text"
                />

                <div className="row" style={{ margin: '10px 0 12px' }}>
                  <button type="button" className="btn btn-gold" onClick={() => applyBulk('add')}>
                    Add to existing
                  </button>
                  <button type="button" className="btn btn-red" onClick={() => applyBulk('replace')}>
                    Replace everything
                  </button>
                </div>

                <div className="hint">
                  <b>Accepted format</b>
                  <pre
                    className="mono"
                    style={{
                      background: 'rgba(0,0,0,0.4)',
                      padding: '10px 12px',
                      borderRadius: 9,
                      overflowX: 'auto',
                      margin: '6px 0 10px',
                      fontSize: 12,
                      lineHeight: 1.6,
                    }}
                  >
                    {BULK_SAMPLE}
                  </pre>
                  <ul style={{ margin: 0, paddingLeft: 18 }}>
                    <li>
                      A line reading <code>ROUND 2</code> switches every question after it to that round.
                    </li>
                    <li>
                      The <code>Q:</code> prefix is optional &mdash; the first line of a block is treated as
                      the question.
                    </li>
                    <li>
                      The separator between an answer and its points can be a pipe <code>|</code>, a comma{' '}
                      <code>,</code> or a tab.
                    </li>
                    <li>
                      <code>---</code> or a blank line starts the next question. Up to{' '}
                      {ANSWERS_PER_QUESTION} answers each.
                    </li>
                  </ul>
                </div>
              </div>

              {/* C. file import */}
              <div className="panel">
                <div className="panel-title">
                  <span>Import a file</span>
                </div>

                <ReportBlock data={fileReport} />

                <div className="field">
                  <span>What should the file do?</span>
                  <div className="row">
                    <button
                      type="button"
                      className={`btn btn-sm ${fileMode === 'add' ? 'btn-gold' : 'btn-ghost'}`}
                      onClick={() => setFileMode('add')}
                    >
                      Add to existing
                    </button>
                    <button
                      type="button"
                      className={`btn btn-sm ${fileMode === 'replace' ? 'btn-red' : 'btn-ghost'}`}
                      onClick={() => setFileMode('replace')}
                    >
                      Replace everything
                    </button>
                  </div>
                </div>

                <label className="field">
                  <span>Choose a .csv, .json or .txt file</span>
                  <input
                    className="input"
                    type="file"
                    accept=".csv,.json,.txt"
                    onChange={importQuestionFile}
                  />
                </label>

                <div className="hint">
                  <b>CSV can be either shape</b>
                  <ul style={{ margin: '6px 0 10px', paddingLeft: 18 }}>
                    <li>
                      long &mdash; one row per answer: <code>round,question,answer,points</code>
                    </li>
                    <li>
                      wide &mdash; one row per question:{' '}
                      <code>round,question,a1,p1,a2,p2,...</code>
                    </li>
                  </ul>
                  A header row is detected and skipped. <code>.json</code> accepts either a plain array of
                  questions or a full backup exported from this app. <code>.txt</code> uses the bulk paste
                  format above.
                </div>

                <div className="row" style={{ marginTop: 12 }}>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={addExampleQuestion}>
                    Load a format example
                  </button>
                  <span className="hint">
                    Adds one dummy question so you can see the shape. Delete it before the event.
                  </span>
                </div>
              </div>
            </div>

            {/* D. the list */}
            <div>
              <div className="panel">
                <div className="panel-title">
                  <span>Your questions ({questions.length})</span>
                  <button
                    type="button"
                    className="btn btn-red btn-sm"
                    onClick={deleteAllQuestions}
                    disabled={questions.length === 0}
                  >
                    Delete all questions
                  </button>
                </div>

                {questions.length > 0 ? (
                  <p className="hint" style={{ marginBottom: 10 }}>
                    Drag a question onto another one in the same round to swap the two. The
                    arrows do the same thing one step at a time. Use Edit to change a
                    question&rsquo;s round.
                  </p>
                ) : null}

                {questions.length === 0 ? (
                  <p className="empty-note">
                    No questions yet.
                    <br />
                    Type one into the form, paste a block, or import a CSV/JSON file.
                    <br />
                    Nothing is pre-filled &mdash; every question here is yours.
                  </p>
                ) : (
                  <div className="scroll-y">
                    {usedRounds.map((r) => {
                      const list = questions.filter((q) => q.round === r);
                      return (
                        <div key={`round-${r}`} className="round-group">
                          <div className="panel-title" style={{ marginTop: 6 }}>
                            <span>Round {r}</span>
                            <span className="muted">
                              {list.length} {s(list.length, 'question', 'questions')}
                              {r > roundCount ? ' · outside the round count' : ''}
                            </span>
                          </div>

                          {list.map((q, i) => {
                            const filled = filledCount(q);
                            return (
                              <div
                                key={q.id}
                                className={
                                  'q-row' +
                                  (editingId === q.id ? ' is-active' : '') +
                                  (dragId === q.id ? ' is-dragging' : '') +
                                  (overId === q.id ? ' is-swap-target' : '')
                                }
                                draggable
                                onDragStart={(e) => {
                                  setDragId(q.id);
                                  e.dataTransfer.effectAllowed = 'move';
                                  // Firefox refuses to start a drag without payload.
                                  e.dataTransfer.setData('text/plain', q.id);
                                }}
                                onDragEnd={clearDrag}
                                onDragOver={(e) => onRowDragOver(e, q)}
                                onDrop={(e) => onRowDrop(e, q)}
                              >
                                <div className="q-handle">
                                  <span
                                    className="q-grip"
                                    aria-hidden="true"
                                    title="Drag onto another question in this round to swap them"
                                  >
                                    &#8942;&#8942;
                                  </span>
                                  <span className="q-badge">R{q.round}</span>
                                </div>

                                <div>
                                  <div className="q-text">{q.text}</div>
                                  <div className="q-meta">
                                    {filled} of {ANSWERS_PER_QUESTION} answers &middot;{' '}
                                    {questionPoints(q)} pts total{' '}
                                    {filled < ANSWERS_PER_QUESTION ? (
                                      <span className="tag tag-warn" style={{ marginLeft: 6 }}>
                                        Incomplete
                                      </span>
                                    ) : null}
                                  </div>
                                </div>

                                <div
                                  className="row"
                                  style={{ gap: 6, justifyContent: 'flex-end', maxWidth: 210 }}
                                >
                                  <button
                                    type="button"
                                    className="btn btn-ghost btn-sm"
                                    onClick={() => editQuestion(q)}
                                  >
                                    Edit
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-ghost btn-sm"
                                    onClick={() => duplicateQuestion(q.id)}
                                  >
                                    Duplicate
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-ghost btn-sm"
                                    title="Move up"
                                    aria-label={`Move "${q.text.slice(0, 30)}" up`}
                                    disabled={i === 0}
                                    onClick={() => moveQuestion(q.id, -1)}
                                  >
                                    &uarr;
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-ghost btn-sm"
                                    title="Move down"
                                    aria-label={`Move "${q.text.slice(0, 30)}" down`}
                                    disabled={i === list.length - 1}
                                    onClick={() => moveQuestion(q.id, 1)}
                                  >
                                    &darr;
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-red btn-sm"
                                    onClick={() => deleteQuestion(q)}
                                  >
                                    Delete
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        </>
      ) : null}

      {/* ================= AUDIENCE ================= */}
      {tab === 'audience' ? (
        <div className="grid-2">
          <div>
            <div className="panel">
              <div className="panel-title">
                <span>Paste the audience list</span>
              </div>

              <ReportBlock data={audienceReport} />

              <textarea
                className="textarea"
                value={audienceText}
                onChange={(e) => setAudienceText(e.target.value)}
                aria-label="Audience names"
                placeholder={'Aayush Sharma, CSE-B\nRhea Gupta, ECE-A\nKabir Singh, MECH-C'}
              />

              <div className="row" style={{ margin: '10px 0 12px' }}>
                <button type="button" className="btn btn-gold" onClick={() => applyAudienceText('add')}>
                  Add to list
                </button>
                <button type="button" className="btn btn-red" onClick={() => applyAudienceText('replace')}>
                  Replace list
                </button>
              </div>

              <div className="hint">
                One person per line. Anything after a comma, a pipe or a tab becomes the detail shown under
                their name &mdash; branch, section, roll number, whatever you upload.
                <br />
                <code>Aayush Sharma, CSE-B</code>
                <br />
                Adding never touches anyone already on the list, so scores earned during the game are safe.
              </div>

              <label className="field" style={{ marginTop: 14 }}>
                <span>Or import a .csv / .txt file (adds to the list)</span>
                <input
                  className="input"
                  type="file"
                  accept=".csv,.txt"
                  onChange={importAudienceFile}
                />
              </label>
            </div>
          </div>

          <div>
            <div className="panel">
              <div className="panel-title">
                <span>
                  On the list: {audience.length} {s(audience.length, 'person', 'people')}
                </span>
                <button
                  type="button"
                  className="btn btn-red btn-sm"
                  onClick={clearAudience}
                  disabled={audience.length === 0}
                >
                  Clear the whole audience list
                </button>
              </div>

              {audience.length === 0 ? (
                <p className="empty-note">
                  Nobody on the list yet.
                  <br />
                  The wheel picks one random person from this list, so upload it before the event starts.
                </p>
              ) : (
                <div className="scroll-y">
                  {audience.map((p) => (
                    <div className="q-row" key={p.id}>
                      <span className="q-badge">{p.score} pts</span>
                      <div>
                        <div className="q-text">{p.name}</div>
                        {p.detail ? <div className="q-meta">{p.detail}</div> : null}
                      </div>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => removePlayer(p)}
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      ) : null}

      {/* ================= SETTINGS ================= */}
      {tab === 'settings' ? (
        <div className="grid-2">
          <div>
            <div className="panel">
              <div className="panel-title">
                <span>Event details</span>
              </div>

              <ReportBlock data={settingsReport} />

              <label className="field">
                <span>Event title</span>
                <input
                  className="input"
                  type="text"
                  value={state.settings.eventTitle}
                  onChange={(e) => {
                    const v = e.target.value;
                    update((d) => {
                      d.settings.eventTitle = v;
                    });
                  }}
                  placeholder="JECRC FRENZY"
                />
              </label>

              <label className="field">
                <span>Event subtitle</span>
                <input
                  className="input"
                  type="text"
                  value={state.settings.eventSubtitle}
                  onChange={(e) => {
                    const v = e.target.value;
                    update((d) => {
                      d.settings.eventSubtitle = v;
                    });
                  }}
                  placeholder="Optional — shown under the title"
                />
              </label>

              <label className="field" style={{ maxWidth: 240 }}>
                <span>Total rounds (1&ndash;10)</span>
                <input
                  className="input"
                  type="number"
                  min={1}
                  max={10}
                  step={1}
                  value={state.settings.totalRounds}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    if (!Number.isFinite(n) || e.target.value === '') return;
                    const clamped = Math.max(1, Math.min(10, Math.round(n)));
                    update((d) => {
                      d.settings.totalRounds = clamped;
                    });
                  }}
                />
              </label>

              <div className="hint">
                These write through the moment you type them. The round count only controls the dropdown and
                the round buttons &mdash; questions already saved to a higher round keep their round number.
              </div>
            </div>

            {/* --- SPECIAL ROUND --- */}
            <div className="panel">
              <div className="panel-title">
                <span>Special round</span>
                <span
                  className={
                    state.settings.special.round === null ? 'tag' : 'tag tag-ok'
                  }
                >
                  {state.settings.special.round === null
                    ? 'off'
                    : `Round ${state.settings.special.round}`}
                </span>
              </div>

              <p className="hint" style={{ marginBottom: 12 }}>
                One round can get its own entrance &mdash; the projector blacks out, a
                light sweeps across and the callout lands word by word &mdash; and its
                own ending line, shown whether they win or lose.
              </p>

              <label className="field" style={{ maxWidth: 260 }}>
                <span>Which round is special?</span>
                <select
                  className="select"
                  value={state.settings.special.round ?? ''}
                  onChange={(e) => {
                    const v = e.target.value;
                    update((d) => {
                      d.settings.special.round = v === '' ? null : Number(v);
                    });
                  }}
                >
                  <option value="">No special round</option>
                  {Array.from({ length: roundCount }, (_, i) => i + 1).map((r) => (
                    <option key={`sp-${r}`} value={r}>
                      Round {r}
                    </option>
                  ))}
                </select>
              </label>

              <label className="field">
                <span>Name shown in place of &ldquo;Round N&rdquo;</span>
                <input
                  className="input"
                  value={state.settings.special.label}
                  placeholder="SPECIAL ROUND"
                  onChange={(e) => {
                    const v = e.target.value;
                    update((d) => {
                      d.settings.special.label = v;
                    });
                  }}
                />
              </label>

              <label className="field">
                <span>Big callout (animates in word by word)</span>
                <input
                  className="input"
                  value={state.settings.special.callout}
                  placeholder="YOUR TURN, BLACK T-SHIRTS"
                  onChange={(e) => {
                    const v = e.target.value;
                    update((d) => {
                      d.settings.special.callout = v;
                    });
                  }}
                />
              </label>

              <label className="field">
                <span>Smaller line underneath</span>
                <input
                  className="input"
                  value={state.settings.special.subCallout}
                  placeholder="Student Council"
                  onChange={(e) => {
                    const v = e.target.value;
                    update((d) => {
                      d.settings.special.subCallout = v;
                    });
                  }}
                />
              </label>

              <label className="field">
                <span>Ending line (win or lose)</span>
                <input
                  className="input"
                  value={state.settings.special.endingLine}
                  placeholder="NO REWARDS GUYS"
                  onChange={(e) => {
                    const v = e.target.value;
                    update((d) => {
                      d.settings.special.endingLine = v;
                    });
                  }}
                />
              </label>

              <p className="hint">
                Keep the callout to a few short words &mdash; each one flies in
                separately, and a long sentence loses the punch.
              </p>
            </div>
          </div>

          <div>
            <div className="panel">
              <div className="panel-title">
                <span>Backups</span>
              </div>

              <div className="notice notice-warn">
                Everything lives in this browser, on this laptop only. There is no server and no account.
                <b> Export a backup before the event</b>, and on the day use the <b>same browser</b> on the{' '}
                <b>same laptop</b>. Clearing site data or using a private window loses the lot.
              </div>

              <div className="row" style={{ marginBottom: 12 }}>
                <button type="button" className="btn btn-gold" onClick={exportBackup}>
                  Export everything (.json)
                </button>
                <button type="button" className="btn btn-ghost" onClick={exportCsv}>
                  Export questions (.csv)
                </button>
              </div>

              <label className="field">
                <span>Import a backup (.json) &mdash; replaces everything</span>
                <input className="input" type="file" accept=".json" onChange={importBackup} />
              </label>

              <div className="hint">
                The backup holds the questions, the audience list, every score and all settings. Restoring
                puts the laptop back exactly where it was.
              </div>
            </div>

            <div className="panel">
              <div className="panel-title">
                <span>Danger zone</span>
              </div>
              <div className="hint" style={{ marginBottom: 12 }}>
                Wipes {questions.length} {s(questions.length, 'question', 'questions')}, {audience.length}{' '}
                {s(audience.length, 'person', 'people')} and every score on this browser. Export a backup
                first.
              </div>
              <button type="button" className="btn btn-red btn-block" onClick={resetEverything}>
                RESET EVERYTHING
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </main>
  );
}
