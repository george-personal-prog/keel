/**
 * The owner's real situation when this update shipped: off-season, partway through calibration
 * week, with sessions logged under the old (WOD) conditioning. Nothing logged may be lost,
 * and the plan must carry on sensibly.
 */
import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { db } from '../../data/db';
import { readSnapshot } from '../../sync/local';
import { benchmarkHistories, intervalSeries, liftSeries } from '../../analytics';
import { computeAchievements } from '../../analytics/badges';
import { prescribeNextSession } from '../generate';
import { changeTrack, migrateState } from '../state';
import type { History, SessionLog, TrackState } from '../types';
import { addDays } from '../util';
import { athlete, input, perform, settings } from './helpers';
import { createInitialState, completeSession } from '../state';

/** Three calibration sessions logged the old way (erg test / benchmark conditioning). */
function oldCalibration(frequency: 4 | 5): { state: TrackState; history: History } {
  let state = createInitialState({ focus: 'off-season', frequency }, 3);
  const history: History = { sessions: [], skips: [] };
  const a = athlete();
  const oldTests = ['test:row-2k', 'bm:fran', 'test:air-bike-10'];
  for (let i = 0; i < 3; i++) {
    const date = addDays('2026-11-09', i);
    const p = prescribeNextSession(input(state, history, date));
    const s: SessionLog = perform(a, p, date);
    // what the old app logged for conditioning
    s.conditioning = { wodId: oldTests[i], name: oldTests[i], format: 'test', scoreType: i === 2 ? 'calories' : 'time', score: i === 2 ? { calories: 170 } : { timeSec: 410 + i, rx: true }, hr: { avg: 168, max: 184 } };
    history.sessions.push(s);
    state = completeSession(state, p, date);
  }
  // round-trip through JSON like IndexedDB/Firestore would
  return { state: migrateState(JSON.parse(JSON.stringify(state))), history: JSON.parse(JSON.stringify(history)) };
}

describe('upgrade from mid-calibration (4×/week, 3 sessions logged)', () => {
  it('session 4 carries on as calibration with weights from the logged sessions', () => {
    const { state, history } = oldCalibration(4);
    expect(state).toMatchObject({ cursor: 3, calibrated: false, completedSessions: 3 });
    const p = prescribeNextSession(input(state, history, '2026-11-16'));
    expect(p.phase).toBe('calibration');
    expect(p.dayTypeId).toBe('off-lower-hinge');
    expect(p.conditioning).toBeUndefined(); // no conditioning after legs off-season
  });

  it('switching to 5 days skips the calibration days already done', () => {
    const { state, history } = oldCalibration(4);
    const done = history.sessions.map((s) => s.dayTypeId); // press, squat, pull
    const switched = changeTrack(state, { focus: 'off-season', frequency: 5 }, 'now', done);
    expect(switched.cursor).toBe(2); // press, squat done → next: engine day
    expect(switched.calibrated).toBe(false);
    const p = prescribeNextSession(input(switched, history, '2026-11-18'));
    expect(p.dayTypeId).toBe('off-engine-delts');
    expect(p.conditioning?.id).toMatch(/^vo2:/);
    expect(p.conditioning?.why).toMatch(/Baseline/);
    // 'next-block' mid-calibration also switches immediately (there is no block yet)
    expect(changeTrack(state, { focus: 'off-season', frequency: 5 }, 'next-block', done).track.frequency).toBe(5);
  });

  it('loads already found in calibration carry into the first block', () => {
    const { state, history } = oldCalibration(5);
    let s = state;
    const h = { ...history, sessions: [...history.sessions] };
    const a = athlete();
    for (let i = 0; i < 2; i++) {
      const date = addDays('2026-11-16', i);
      const p = prescribeNextSession(input(s, h, date));
      h.sessions.push(perform(a, p, date));
      s = completeSession(s, p, date);
    }
    expect(s.calibrated).toBe(true);
    const first = prescribeNextSession(input(s, h, '2026-11-23'));
    expect(first.phase).toBe('hypertrophy');
    const incline = first.exercises.find((e) => e.movementId === 'incline-bench-press')!;
    expect(incline.calibrating).toBe(false);
    expect(incline.sets[0].loadKg).toBeGreaterThan(40);
  });

  it('old conditioning results stay visible and nothing crashes on old records', () => {
    const { history } = oldCalibration(4);
    expect(benchmarkHistories(history).map((b) => b.id).sort()).toEqual(['bm:fran', 'test:air-bike-10', 'test:row-2k']);
    expect(intervalSeries(history).size).toBe(0);
    expect(liftSeries(history, 'back-squat').points.length).toBeGreaterThanOrEqual(0);
    expect(() => computeAchievements(history, 4)).not.toThrow();
  });

  it('old settings without the new fields keep working (no fixed days, observed max HR)', () => {
    const { state, history } = oldCalibration(4);
    const legacy = JSON.parse(JSON.stringify(settings));
    delete legacy.trainingDays;
    delete legacy.maxHrBpm;
    expect(() => prescribeNextSession({ settings: legacy, state, history, today: '2026-11-16' })).not.toThrow();
  });

  it('IndexedDB data from before the update reads back unchanged', async () => {
    const { state, history } = oldCalibration(4);
    await Promise.all(db.tables.map((t) => t.clear()));
    await db.sessions.bulkPut(history.sessions);
    await db.meta.put({ key: 'trackState', value: state });
    const snap = await readSnapshot();
    expect(snap.sessions).toEqual(history.sessions);
  });
});
