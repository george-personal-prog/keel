/**
 * Off-season conditioning: the Norwegian 4×4 method (Helgerud et al.) on a stationary bike.
 *
 * Classic protocol: 4 × 4 min at 85–95% HRmax, 3 min easy spinning between.
 * Time-saving variants from the same family: 1×4 (Tjønna et al.: one 4-min bout still improves
 * VO2max), 2×4, 3×4; progression variants: 4×4 with 2-min recoveries (density), 5×4 (volume).
 *
 * Progression (driven by what's logged):
 *   - Power: average watts per interval. Hit target + "about right" → +2.5%; easy, or peak HR
 *     under 88% HRmax → +5%; hard, faded > 6% from first to last rep, peak HR > 97%, or missed
 *     target → hold; badly faded (> 10%) or "hard" twice in a row → −3%.
 *     Adding reps or shortening recoveries holds power for that step.
 *   - Volume/density: a ladder through the block (3×4 → 4×4 → 4×4 short rests → 5×4).
 *   - No watts logged (bike without a power readout): heart-rate zone + feel only.
 */

import type { History, LoggedConditioning, Phase, Settings, WodPrescription } from './types';
import { daysBetween } from './util';

export type Vo2Dose = 'full' | 'short';

export interface Vo2Protocol {
  id: string;
  name: string;
  reps: number;
  workSec: number;
  restSec: number;
  /** Fraction of HRmax the reps should reach (low end of the zone). */
  zone: [number, number];
}

const P = (id: string, name: string, reps: number, restSec: number, zone: [number, number] = [0.85, 0.95]): Vo2Protocol => ({
  id: `vo2:${id}`,
  name,
  reps,
  workSec: 240,
  restSec,
  zone,
});

export const VO2_PROTOCOLS = {
  '1x4': P('1x4', 'Norwegian 1×4', 1, 0, [0.9, 0.95]),
  '2x4': P('2x4', 'Norwegian 2×4', 2, 180),
  '3x4': P('3x4', 'Norwegian 3×4', 3, 180),
  '4x4': P('4x4', 'Norwegian 4×4', 4, 180),
  '4x4-dense': P('4x4-dense', 'Norwegian 4×4 · 2-min recoveries', 4, 120),
  '5x4': P('5x4', 'Norwegian 5×4', 5, 180),
  easy: P('easy', 'Norwegian 2×4 · easy', 2, 180, [0.8, 0.85]),
} as const satisfies Record<string, Vo2Protocol>;

type Key = keyof typeof VO2_PROTOCOLS;

/** Week-by-week ladder for an off-season block. */
const LADDER: Record<Vo2Dose, Key[]> = {
  full: ['3x4', '4x4', '4x4', '4x4-dense', '5x4', '4x4'],
  short: ['2x4', '2x4', '3x4', '3x4', '3x4', '3x4'],
};

const WARMUP_MIN: Record<Vo2Dose, number> = { full: 8, short: 3 }; // short follows lifting: already warm
const COOLDOWN_MIN = 2;

export function protocolMinutes(p: Vo2Protocol, dose: Vo2Dose): number {
  return Math.round(WARMUP_MIN[dose] + (p.reps * p.workSec + (p.reps - 1) * p.restSec) / 60 + COOLDOWN_MIN);
}

/** Tanaka et al. (2001): HRmax ≈ 208 − 0.7 × age. */
export function estimatedMaxHr(age: number): number {
  return Math.round(208 - 0.7 * age);
}

/** Max HR: the entered value; else the higher of the age estimate and the highest logged; else 190. */
export function maxHr(settings: Settings, history: History): number {
  if (settings.maxHrBpm) return settings.maxHrBpm;
  const seen = history.sessions.map((s) => s.conditioning?.hr?.max ?? 0).filter((x) => x > 120);
  const observed = seen.length ? Math.max(...seen) : 0;
  const estimate = settings.ageYears ? estimatedMaxHr(settings.ageYears) : 0;
  return Math.max(observed, estimate) || 190;
}

/**
 * Did the work reps actually reach the zone? Uses logged Polar time-in-zones (zones 4–5 ≈ 80–100%
 * of max): under half the work time there means the reps were too easy.
 */
export function underZone(c: LoggedConditioning, reps: number, workSec = 240): { under: boolean; minutes?: number; of?: number } {
  const z = c.hr?.zonesSec;
  if (!z || z.length < 5 || z.every((x) => !x)) return { under: false };
  const hot = (z[3] ?? 0) + (z[4] ?? 0);
  const work = reps * workSec;
  return { under: hot < work * 0.5, minutes: Math.round(hot / 60), of: Math.round(work / 60) };
}

export function isVo2(c: { wodId: string }): boolean {
  return c.wodId.startsWith('vo2:');
}

function recentVo2Sessions(history: History): { date: string; c: LoggedConditioning }[] {
  return [...history.sessions]
    .sort((a, b) => a.date.localeCompare(b.date) || a.sessionNumber - b.sessionNumber)
    .filter((s) => !s.deload && s.conditioning && isVo2(s.conditioning) && s.conditioning.wodId !== VO2_PROTOCOLS.easy.id)
    .map((s) => ({ date: s.date, c: s.conditioning! }))
    .reverse();
}

function recentVo2(history: History): LoggedConditioning[] {
  return recentVo2Sessions(history).map((x) => x.c);
}

/** Is `next` more work than anything done in the 14 days before the last session? */
function isNewPeak(history: History, next: Vo2Protocol): boolean {
  const xs = recentVo2Sessions(history);
  if (!xs.length) return false;
  const last = xs[0].date;
  const protos = xs
    .filter((x) => daysBetween(x.date, last) <= 14)
    .map((x) => Object.values(VO2_PROTOCOLS).find((p) => p.id === x.c.wodId))
    .filter((p): p is Vo2Protocol => !!p);
  const maxReps = Math.max(0, ...protos.map((p) => p.reps));
  const minRestAtMax = Math.min(...protos.filter((p) => p.reps === maxReps).map((p) => p.restSec));
  return next.reps > maxReps || (next.reps === maxReps && next.restSec < minRestAtMax);
}

const roundW = (w: number) => Math.round(w / 5) * 5;
const floorW = (w: number) => Math.floor(w / 5) * 5;
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

export interface PowerTarget {
  watts?: number;
  why: string;
}

/**
 * Target average watts for the next session's work reps.
 * `hrMaxKnown`: max HR was entered in Settings. When it's only "highest seen so far", a hard
 * session naturally sits at that ceiling, so the "too hot" rule is skipped.
 */
export function powerTarget(history: History, hrMax: number, next: Vo2Protocol, hrMaxKnown = true): PowerTarget {
  const recent = recentVo2(history);
  const last = recent[0];
  if (!last) {
    return { why: 'First session: pick a resistance you can hold for all 4 minutes that brings heart rate into the zone by minute 2–3.' };
  }
  const splits = last.score.splits?.filter((x) => x > 0) ?? [];
  const peak = last.hr?.max;
  const lastReps = Object.values(VO2_PROTOCOLS).find((p) => p.id === last.wodId)?.reps ?? splits.length ?? 4;
  const zone = underZone(last, lastReps);
  const zoneNote = zone.under ? `only ${zone.minutes} of ${zone.of} work minutes in zones 4–5` : '';
  if (!splits.length) {
    if (zone.under) return { why: `Last time ${zoneNote}: add resistance so heart rate reaches the zone by minute 2 of each rep.` };
    if (last.feel === 'easy' || (peak && peak < hrMax * 0.88)) return { why: 'Last time was comfortable: add resistance so heart rate climbs above 90% by the end of each rep.' };
    if (last.feel === 'hard' || (hrMaxKnown && peak && peak > hrMax * 0.97)) return { why: 'Last time ran very hot: same resistance, settle into the zone rather than over it.' };
    return { why: 'Same resistance as last time; log average watts to get exact power targets.' };
  }

  const avg = mean(splits);
  const prevTarget = last.targetSplit;
  const fade = (splits[0] - splits[splits.length - 1]) / splits[0];
  const hit = prevTarget == null || splits.every((x) => x >= prevTarget * 0.98);
  const tooHot = hrMaxKnown && peak != null && peak > hrMax * 0.97;
  const easy = last.feel === 'easy' || (peak != null && peak < hrMax * 0.88) || zone.under;
  const hardTwice = last.feel === 'hard' && recent[1]?.feel === 'hard';
  const base = prevTarget != null ? Math.min(prevTarget, avg) : avg;
  const harderStep = isNewPeak(history, next);

  if (fade > 0.1 || hardTwice) {
    return { watts: roundW(base * 0.97), why: `${fade > 0.1 ? `Power faded ${Math.round(fade * 100)}% across the reps` : 'Felt hard two sessions running'} → 3% easier, aim for even reps.` };
  }
  if (last.feel === 'hard' || fade > 0.06 || tooHot || !hit) {
    const reason = !hit ? `missed ${prevTarget} W on some reps` : tooHot ? 'heart rate went above 97% of max' : fade > 0.06 ? `faded ${Math.round(fade * 100)}% by the last rep` : 'felt hard';
    return { watts: floorW(base), why: `Last time ${reason} → hold ${floorW(base)} W.` };
  }
  if (harderStep) {
    return { watts: roundW(Math.max(base, avg)), why: `More work this week (${next.name.replace('Norwegian ', '')}) → same power as last time.` };
  }
  if (easy) {
    const w = roundW(Math.max(avg, base) * 1.05);
    return { watts: w, why: zone.under ? `Last time ${zoneNote} at ${Math.round(avg)} W → +5%: push into the zone.` : `Last time was comfortable (${Math.round(avg)} W) → +5%.` };
  }
  const w = Math.max(roundW(avg * 1.025), roundW(avg) + 5);
  return { watts: w, why: `Held ${Math.round(avg)} W evenly → +2.5%.` };
}

export interface Vo2Context {
  dose: Vo2Dose;
  phase: Phase;
  weekInBlock: number;
  history: History;
  settings: Settings;
  /** easy: deload, illness or re-entry. */
  mode: 'normal' | 'calibration' | 'easy';
  /** Time available for the piece (trimming): picks the largest protocol that fits. */
  minutes?: number;
}

export function chooseProtocol(ctx: Vo2Context): Vo2Protocol {
  if (ctx.mode === 'easy' || ctx.phase === 'deload') return VO2_PROTOCOLS.easy;
  let key: Key = ctx.mode === 'calibration' ? (ctx.dose === 'full' ? '3x4' : '2x4') : LADDER[ctx.dose][Math.min(5, Math.max(0, ctx.weekInBlock - 1))];
  if (ctx.minutes != null) {
    const order: Key[] = ['5x4', '4x4', '4x4-dense', '3x4', '2x4', '1x4'];
    if (protocolMinutes(VO2_PROTOCOLS[key], ctx.dose) > ctx.minutes) {
      key = order.find((k) => VO2_PROTOCOLS[k].reps <= VO2_PROTOCOLS[key].reps && protocolMinutes(VO2_PROTOCOLS[k], ctx.dose) <= ctx.minutes!) ?? '1x4';
    }
  }
  return VO2_PROTOCOLS[key];
}

const fmtRest = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

export function prescribeVo2(ctx: Vo2Context): WodPrescription {
  const p = chooseProtocol(ctx);
  const hrMax = maxHr(ctx.settings, ctx.history);
  const lo = Math.round(hrMax * p.zone[0]);
  const hi = Math.round(hrMax * p.zone[1]);
  const easy = p.id === VO2_PROTOCOLS.easy.id;
  const target = easy ? undefined : powerTarget(ctx.history, hrMax, p, ctx.settings.maxHrBpm != null);
  const watts = easy ? undefined : target?.watts;
  const structure = p.reps === 1 ? '1 × 4:00 hard' : `${p.reps} × 4:00 hard, ${fmtRest(p.restSec)} easy spin between`;
  const targetText = `${watts ? `Hold ${watts} W · ` : ''}HR ${lo}–${hi} bpm by the end of each rep`;
  const why = easy
    ? ctx.phase === 'deload'
      ? 'Deload: two easy reps at the bottom of the zone keep the adaptation without fatigue.'
      : 'Coming back: two controlled reps at the bottom of the zone.'
    : ctx.mode === 'calibration'
      ? 'Baseline: find a power you can hold for every rep. This sets your targets.'
      : target!.why;
  return {
    id: p.id,
    name: p.name,
    format: 'intervals',
    scoreType: 'watts',
    durationMin: protocolMinutes(p, ctx.dose),
    intervals: { rounds: p.reps, workSec: p.workSec, restSec: p.restSec, target: targetText },
    components: [
      { movementId: 'spin-bike', note: `${WARMUP_MIN[ctx.dose]} min warm-up building to zone 3` },
      { movementId: 'spin-bike', note: `${COOLDOWN_MIN} min easy cool-down` },
    ],
    structure,
    target: targetText,
    why,
  };
}
