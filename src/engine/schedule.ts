/**
 * Planned training days on top of the session queue.
 *
 * The queue still decides WHAT comes next (so missed days never lose structure); the planned
 * weekdays decide WHEN: rest days, "done for today", the week view and the projected end of
 * the block. A missed planned day simply moves the queue to the next planned day.
 */

import { phaseLength } from './periodisation';
import { splitFor } from './templates';
import type { History, Settings, SkipReason, TrackState } from './types';
import { addDays, parseDate } from './util';

export const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function weekday(iso: string): number {
  return new Date(parseDate(iso)).getUTCDay();
}

export function isTrainingDay(iso: string, days: number[] | undefined): boolean {
  return !days?.length || days.includes(weekday(iso));
}

/** First planned training date on/after (`inclusive`) or strictly after `from`. */
export function nextTrainingDate(from: string, days: number[] | undefined, inclusive = false): string {
  let d = inclusive ? from : addDays(from, 1);
  for (let i = 0; i < 8; i++, d = addDays(d, 1)) if (isTrainingDay(d, days)) return d;
  return d;
}

/** The next `n` planned training dates starting at `from` (inclusive). */
export function trainingDates(from: string, days: number[] | undefined, n: number): string[] {
  const out: string[] = [];
  let d = nextTrainingDate(from, days, true);
  while (out.length < n) {
    out.push(d);
    d = nextTrainingDate(d, days);
  }
  return out;
}

export type TodayKind = 'train' | 'rest' | 'done' | 'free';

export interface TodayStatus {
  kind: TodayKind;
  /** Planned date of the next session (rest / done). */
  nextDate?: string;
  /** Planned days since the last session with nothing logged and no skip reason (oldest first). */
  missed: string[];
}

export function todayStatus(settings: Settings, history: History, today: string): TodayStatus {
  const days = settings.trainingDays;
  const doneToday = history.sessions.some((s) => s.date === today);
  const missed = missedDays(settings, history, today);
  if (!days?.length) return { kind: doneToday ? 'done' : 'free', missed, nextDate: doneToday ? addDays(today, 1) : undefined };
  if (doneToday) return { kind: 'done', nextDate: nextTrainingDate(today, days), missed };
  if (isTrainingDay(today, days)) return { kind: 'train', missed };
  return { kind: 'rest', nextDate: nextTrainingDate(today, days), missed };
}

/** Planned days in the last 7 days, after the last session, with neither a session nor a skip. */
export function missedDays(settings: Settings, history: History, today: string): string[] {
  const days = settings.trainingDays;
  if (!days?.length || !history.sessions.length) return [];
  const last = history.sessions.reduce((m, s) => (s.date > m ? s.date : m), '');
  const out: string[] = [];
  for (let i = 7; i >= 1; i--) {
    const d = addDays(today, -i);
    if (d <= last || !isTrainingDay(d, days)) continue;
    if (history.skips.some((s) => s.date === d)) continue;
    out.push(d);
  }
  return out;
}

export interface PlannedDay {
  date: string;
  kind: 'done' | 'skipped' | 'missed' | 'rest' | 'planned' | 'today';
  title?: string;
  skipReason?: SkipReason;
}

/**
 * Monday-to-Sunday view of the current week: past days from the log, today and the future from
 * the queue mapped onto planned training days.
 */
export function weekPlan(state: TrackState, settings: Settings, history: History, today: string): PlannedDay[] {
  const dow = (weekday(today) + 6) % 7;
  const monday = addDays(today, -dow);
  const status = todayStatus(settings, history, today);
  const days = settings.trainingDays;
  const split = splitFor(state.track.focus, state.track.frequency);
  const startFrom = status.kind === 'done' || status.kind === 'rest' ? addDays(today, 1) : today;
  const upcoming = days?.length ? trainingDates(startFrom, days, 8) : [];
  const out: PlannedDay[] = [];
  for (let i = 0; i < 7; i++) {
    const date = addDays(monday, i);
    const session = history.sessions.find((s) => s.date === date);
    const skip = history.skips.find((s) => s.date === date);
    if (date < today || (date === today && session)) {
      if (session) out.push({ date, kind: 'done', title: split.find((d) => d.id === session.dayTypeId)?.title });
      else if (skip) out.push({ date, kind: 'skipped', skipReason: skip.reason });
      else if (days?.length && isTrainingDay(date, days) && status.missed.includes(date)) out.push({ date, kind: 'missed' });
      else out.push({ date, kind: 'rest' });
      continue;
    }
    const k = upcoming.indexOf(date);
    if (k >= 0) out.push({ date, kind: date === today ? 'today' : 'planned', title: split[(state.cursor + k) % split.length].title });
    else out.push({ date, kind: date === today && !days?.length ? 'today' : 'rest' });
  }
  return out;
}

/** Projected date of the last session of the current block (session-counted phases only). */
export function projectedBlockEnd(state: TrackState, settings: Settings, history: History, today: string, phase: Parameters<typeof phaseLength>[0]): string | undefined {
  const days = settings.trainingDays;
  if (!days?.length) return undefined;
  const per = state.track.frequency;
  const left = state.calibrated
    ? phaseLength(phase) * per - (state.completedSessions - state.blockStartSession)
    : splitFor(state.track.focus, per).length - state.cursor;
  if (left <= 0) return undefined;
  const status = todayStatus(settings, history, today);
  const startFrom = status.kind === 'train' ? today : addDays(today, 1);
  return trainingDates(startFrom, days, left)[left - 1];
}
