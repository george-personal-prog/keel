import { describe, expect, it } from 'vitest';
import { missedDays, nextTrainingDate, projectedBlockEnd, todayStatus, trainingDates, weekPlan, weekday } from '../schedule';
import type { History } from '../types';
import { calibratedState, ex, log, settings } from './helpers';

// Owner's plan: Mon, Tue, Wed, Thu, Sat
const DAYS = [1, 2, 3, 4, 6];
const s = { ...settings, trainingDays: DAYS };
const done = (date: string): History['sessions'][number] => log(date, [ex('back-squat', [{}])], { dayTypeId: 'off-upper-press' });
const H = (sessions: History['sessions'] = [], skips: History['skips'] = []): History => ({ sessions, skips });

// 2026-11-16 is a Monday
describe('planned training days', () => {
  it('weekday maths', () => {
    expect(weekday('2026-11-16')).toBe(1);
    expect(nextTrainingDate('2026-11-19', DAYS)).toBe('2026-11-21'); // Thu → Sat (Fri is rest)
    expect(nextTrainingDate('2026-11-21', DAYS)).toBe('2026-11-23'); // Sat → Mon
    expect(trainingDates('2026-11-20', DAYS, 3)).toEqual(['2026-11-21', '2026-11-23', '2026-11-24']);
  });

  it('today: train on a planned day, rest otherwise, done once logged', () => {
    expect(todayStatus(s, H(), '2026-11-16').kind).toBe('train');
    expect(todayStatus(s, H(), '2026-11-20')).toMatchObject({ kind: 'rest', nextDate: '2026-11-21' });
    expect(todayStatus(s, H([done('2026-11-16')]), '2026-11-16')).toMatchObject({ kind: 'done', nextDate: '2026-11-17' });
    // no planned days: the old behaviour
    expect(todayStatus(settings, H(), '2026-11-20').kind).toBe('free');
  });

  it('missed planned days are noticed unless a skip reason was given', () => {
    const h = H([done('2026-11-16')], [{ date: '2026-11-18', reason: 'busy' }]);
    expect(missedDays(s, h, '2026-11-20')).toEqual(['2026-11-17', '2026-11-19']);
    expect(missedDays(settings, h, '2026-11-20')).toEqual([]);
  });

  it('week view maps the queue onto planned days, past from the log', () => {
    const state = calibratedState({ focus: 'off-season', frequency: 5 }, { cursor: 1 });
    const week = weekPlan(state, s, H([done('2026-11-16')]), '2026-11-17');
    expect(week.map((d) => d.kind)).toEqual(['done', 'today', 'planned', 'planned', 'rest', 'planned', 'rest']);
    expect(week[1].title).toBe('Lower · Squat');
    expect(week[2].title).toBe('Engine · Shoulders');
    expect(week[5].title).toBe('Lower · Hinge');
  });

  it('a missed day slides the queue to the next planned day', () => {
    const state = calibratedState({ focus: 'off-season', frequency: 5 }, { cursor: 1 });
    const week = weekPlan(state, s, H([done('2026-11-16')]), '2026-11-18'); // missed Tue
    expect(week[1].kind).toBe('missed');
    expect(week[2]).toMatchObject({ kind: 'today', title: 'Lower · Squat' });
  });

  it('projects the end of the block from planned days', () => {
    // block = 6 weeks × 5; 5 done → 25 left, from Monday on Mon–Thu + Sat
    const state = calibratedState({ focus: 'off-season', frequency: 5 }, { completedSessions: 5, blockStartSession: 0 });
    expect(projectedBlockEnd(state, s, H(), '2026-11-16', 'hypertrophy')).toBe('2026-12-19');
    expect(projectedBlockEnd(state, settings, H(), '2026-11-16', 'hypertrophy')).toBeUndefined();
  });
});
