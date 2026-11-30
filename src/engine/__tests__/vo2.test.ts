import { describe, expect, it } from 'vitest';
import { prescribeNextSession } from '../generate';
import { splitFor, VO2_PLAN } from '../templates';
import type { History, LoggedConditioning } from '../types';
import { addDays } from '../util';
import { chooseProtocol, estimatedMaxHr, maxHr, powerTarget, prescribeVo2, protocolMinutes, underZone, VO2_PROTOCOLS, type Vo2Context } from '../vo2';
import { athlete, emptyHistory, input, log, settings, simulate } from './helpers';

function vo2Log(date: string, wodId: string, splits: number[], extra: Partial<LoggedConditioning> = {}) {
  return log(date, [], {
    conditioning: { wodId, name: 'x', format: 'intervals', scoreType: 'watts', score: { splits }, hr: { avg: 165, max: 180 }, feel: 'right', ...extra },
  });
}
const hist = (...s: ReturnType<typeof vo2Log>[]): History => ({ sessions: s, skips: [] });
const P4 = VO2_PROTOCOLS['4x4'];

describe('Norwegian 4×4: protocols and placement', () => {
  it('protocol durations: full 4×4 ≈ 35 min with warm-up, short 2×4 ≈ 16, 1×4 ≈ 9', () => {
    expect(protocolMinutes(P4, 'full')).toBe(35);
    expect(protocolMinutes(VO2_PROTOCOLS['2x4'], 'short')).toBe(16);
    expect(protocolMinutes(VO2_PROTOCOLS['1x4'], 'short')).toBe(9);
  });

  it('the block ladder builds volume, then density, then volume again', () => {
    const ctx = (week: number, dose: 'full' | 'short'): Vo2Context => ({ dose, phase: 'hypertrophy', weekInBlock: week, history: emptyHistory(), settings, mode: 'normal' });
    expect([1, 2, 3, 4, 5, 6].map((w) => chooseProtocol(ctx(w, 'full')).id.slice(4))).toEqual(['3x4', '4x4', '4x4', '4x4-dense', '5x4', '4x4']);
    expect([1, 3].map((w) => chooseProtocol(ctx(w, 'short')).reps)).toEqual([2, 3]);
    expect(chooseProtocol({ ...ctx(4, 'full'), phase: 'deload' }).id).toBe('vo2:easy');
    expect(chooseProtocol({ ...ctx(5, 'full'), minutes: 20 }).reps).toBeLessThanOrEqual(2);
  });

  it('twice a week, never after leg days, on every off-season frequency', () => {
    for (const f of [3, 4, 5, 6] as const) {
      const plan = VO2_PLAN[f];
      expect(Object.keys(plan)).toHaveLength(2);
      for (const id of Object.keys(plan)) {
        expect(splitFor('off-season', f).some((d) => d.id === id)).toBe(true);
        expect(id).not.toMatch(/lower/);
      }
    }
  });

  it('5×/week: short 4×4 after Upper · Press, full 4×4 on the engine day, nothing else; all within 60 min', () => {
    const r = simulate({ focus: 'off-season', frequency: 5 }, 5 + 30, athlete());
    for (const p of r.prescriptions) {
      const dose = VO2_PLAN[5][p.dayTypeId];
      if (dose) expect(p.conditioning?.id, p.dayTypeId).toMatch(/^vo2:/);
      else expect(p.conditioning, p.dayTypeId).toBeUndefined();
      expect(p.estimatedMin).toBeLessThanOrEqual(60);
    }
    const engine = r.prescriptions.filter((p) => p.dayTypeId === 'off-engine-delts' && p.phase === 'hypertrophy');
    expect(engine.some((p) => p.conditioning!.intervals!.rounds >= 4)).toBe(true);
  });

  it('competition still gets WODs', () => {
    const r = simulate({ focus: 'competition', frequency: 4 }, 8, athlete());
    expect(r.prescriptions.every((p) => !p.conditioning || !p.conditioning.id.startsWith('vo2:'))).toBe(true);
  });
});

describe('Norwegian 4×4: progression', () => {
  const hr = 190;

  it('no history → guidance only; baseline in calibration', () => {
    expect(powerTarget(emptyHistory(), hr, P4).watts).toBeUndefined();
    const w = prescribeVo2({ dose: 'full', phase: 'calibration', weekInBlock: 1, history: emptyHistory(), settings, mode: 'calibration' });
    expect(w.why).toMatch(/Baseline/);
    expect(w.target).toMatch(/HR 162–181 bpm/);
  });

  it('held the target evenly → +2.5% (at least 5 W)', () => {
    const t = powerTarget(hist(vo2Log('2026-01-01', 'vo2:4x4', [200, 200, 200, 200], { targetSplit: 200 })), hr, P4);
    expect(t.watts).toBe(205);
  });

  it('felt easy or HR stayed low → +5%', () => {
    expect(powerTarget(hist(vo2Log('2026-01-01', 'vo2:4x4', [200, 200, 200, 200], { feel: 'easy' })), hr, P4).watts).toBe(210);
    expect(powerTarget(hist(vo2Log('2026-01-01', 'vo2:4x4', [200, 200, 200, 200], { hr: { max: 160 } })), hr, P4).watts).toBe(210);
  });

  it('hard, hot, faded or missed target → hold', () => {
    const base = (x: Partial<LoggedConditioning>, splits = [200, 200, 200, 200]) => powerTarget(hist(vo2Log('2026-01-01', 'vo2:4x4', splits, { targetSplit: 200, ...x })), hr, P4);
    expect(base({ feel: 'hard' }).watts).toBe(200);
    expect(base({ hr: { max: 186 } }).watts).toBe(200);
    expect(base({}, [210, 205, 200, 195]).watts).toBe(200); // 7% fade
    expect(base({}, [200, 200, 190, 200]).watts).toBe(195); // missed: hold at the lower of target/avg
  });

  it('badly faded or hard twice running → 3% easier', () => {
    expect(powerTarget(hist(vo2Log('2026-01-01', 'vo2:4x4', [220, 210, 200, 190])), hr, P4).watts).toBe(200);
    const twice = hist(vo2Log('2026-01-01', 'vo2:4x4', [200, 200, 200, 200], { feel: 'hard' }), vo2Log('2026-01-08', 'vo2:4x4', [200, 200, 200, 200], { feel: 'hard', targetSplit: 200 }));
    expect(powerTarget(twice, hr, P4).watts).toBe(195);
  });

  it('stepping up volume or density holds power for that step', () => {
    const h = hist(vo2Log('2026-01-01', 'vo2:3x4', [200, 200, 200], { targetSplit: 200 }));
    expect(powerTarget(h, hr, P4).watts).toBe(200);
    expect(powerTarget(h, hr, P4).why).toMatch(/More work this week/);
  });

  it('without a power readout it coaches on resistance and heart rate', () => {
    const t = powerTarget(hist(vo2Log('2026-01-01', 'vo2:4x4', [], { feel: 'easy' })), hr, P4);
    expect(t.watts).toBeUndefined();
    expect(t.why).toMatch(/add resistance/);
  });

  it('deload and easy sessions never feed progression', () => {
    const h = hist(vo2Log('2026-01-01', 'vo2:4x4', [200, 200, 200, 200], { targetSplit: 200 }), vo2Log('2026-01-08', 'vo2:easy', [120, 120]));
    expect(powerTarget(h, hr, P4).watts).toBe(205);
  });

  it('the too-hot rule only applies when a real max HR is set', () => {
    const h = hist(vo2Log('2026-01-01', 'vo2:4x4', [200, 200, 200, 200], { targetSplit: 200, hr: { max: 188 } }));
    expect(powerTarget(h, 188, P4, false).watts).toBe(205); // 188 is just the highest seen
    expect(powerTarget(h, 190, P4, true).watts).toBe(200); // 188/190 = 99% → too hot
  });

  it('age estimate: 29 → 188 bpm, zone 160–179; used when higher than anything logged', () => {
    expect(estimatedMaxHr(29)).toBe(188);
    expect(maxHr({ ...settings, ageYears: 29 }, hist(vo2Log('2026-01-01', 'vo2:4x4', [200], { hr: { max: 175 } })))).toBe(188);
    const w = prescribeVo2({ dose: 'full', phase: 'calibration', weekInBlock: 1, history: emptyHistory(), settings: { ...settings, ageYears: 29 }, mode: 'calibration' });
    expect(w.target).toMatch(/HR 160–179 bpm/);
  });

  it('owner data: 3×4 with only 3 of 12 work minutes in zones 4–5 → under zone', () => {
    const c = vo2Log('2026-11-25', 'vo2:3x4', [539, 539, 539], { hr: { avg: 136, max: 156, zonesSec: [120, 360, 480, 180, 0] } }).conditioning!;
    expect(underZone(c, 3)).toEqual({ under: true, minutes: 3, of: 12 });
    const t = powerTarget(hist(vo2Log('2026-11-25', 'vo2:3x4', [539, 539, 539], { hr: { avg: 136, max: 156, zonesSec: [120, 360, 480, 180, 0] } })), 188, VO2_PROTOCOLS['3x4'], false);
    expect(t.watts).toBe(565);
    expect(t.why).toMatch(/only 3 of 12 work minutes in zones 4–5/);
    // no watts logged: coach on resistance
    const nt = powerTarget(hist(vo2Log('2026-11-25', 'vo2:3x4', [], { hr: { zonesSec: [120, 360, 480, 180, 0] } })), 188, VO2_PROTOCOLS['3x4'], false);
    expect(nt.why).toMatch(/add resistance/);
  });

  it('owner data: 2×4 with 6 of 8 work minutes in zone 4 is in the zone', () => {
    const c = vo2Log('2026-11-23', 'vo2:2x4', [], { hr: { avg: 146, max: 162, zonesSec: [0, 120, 300, 360, 0] } }).conditioning!;
    expect(underZone(c, 2).under).toBe(false);
  });

  it('max HR: setting, else highest logged, else 190', () => {
    expect(maxHr({ ...settings, maxHrBpm: 195 }, emptyHistory())).toBe(195);
    expect(maxHr(settings, hist(vo2Log('2026-01-01', 'vo2:4x4', [200], { hr: { max: 188 } })))).toBe(188);
    expect(maxHr(settings, emptyHistory())).toBe(190);
  });

  it('over a block a consistent athlete’s target power climbs', () => {
    const r = simulate({ focus: 'off-season', frequency: 5 }, 5 + 30, athlete());
    const targets = r.prescriptions.map((p) => Number(p.conditioning?.target?.match(/(\d+) W/)?.[1])).filter((x) => x > 0);
    expect(targets.length).toBeGreaterThan(5);
    expect(targets.at(-1)!).toBeGreaterThan(targets[0]);
  });

  it('short on time trims the 4×4 rather than dropping it', () => {
    const r = simulate({ focus: 'off-season', frequency: 5 }, 5 + 2, athlete());
    let s = r.state;
    while (VO2_PLAN[5][prescribeNextSession(input(s, r.history, r.date)).dayTypeId] !== 'full') s = { ...s, cursor: s.cursor + 1 };
    const p = prescribeNextSession(input(s, r.history, addDays(r.date, 1), { availableMin: 30 }));
    expect(p.estimatedMin).toBeLessThanOrEqual(30);
    expect(p.conditioning?.id).toMatch(/^vo2:/);
  });
});
