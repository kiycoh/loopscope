import type { TurnLanes } from '../types'

/** A lane's samples at most: past them every other one goes and the step doubles. */
export const MAX_SAMPLES = 120
export const FIRST_STEP_MS = 1000

/** What an agent was doing at a sample's instant: waiting for the model, thinking, writing, calling, waiting on you. */
export type LaneKind = 'w' | 't' | 'o' | 'c' | 'y'
/** A turn's start and, for `main` once the turn has ended, its end: nothing is painted outside them. */
export type TurnBounds = { startedAt: number; endsAt?: number }

// A sample: nothing, then the kinds from the weakest; upper case (`x` on nothing) when a failure ended in it. A failure
// is a mark on its sample, which keeps its kind: the cells beside its `✗` that share the sample draw that kind.
const KINDS = ' wtocy'
const FAILED = 'xWTOCY'
const kindOf = (sample: string) => KINDS[Math.max(0, KINDS.indexOf(sample), FAILED.indexOf(sample))]!
const hasFailure = (sample: string) => FAILED.includes(sample)
const sampleOf = (kind: string, isFailed: boolean) => (isFailed ? FAILED : KINDS)[KINDS.indexOf(kind)]!
const stronger = (x: string, y: string) => (KINDS.indexOf(x) >= KINDS.indexOf(y) ? x : y)
const isBlank = (samples: string) => !/[^ ]/.test(samples)

// A record a write could not have made (a step of zero would never double) is left as it is.
const isSound = (lanes: TurnLanes) => Number.isFinite(lanes.stepMs) && lanes.stepMs > 0

/**
 * Every other sample kept and the step doubled: a failure in a sample dropped moves to the one kept before it. A lane
 * painted keeps one sample: where every one kept is blank, its first painted one stays, in the sample that holds it.
 */
function halved(lanes: TurnLanes): TurnLanes {
  return {
    stepMs: lanes.stepMs * 2,
    rows: lanes.rows.map(row => {
      let samples = ''
      for (let j = 0; 2 * j < row.samples.length; j += 1) {
        const kept = row.samples[2 * j]!
        samples += sampleOf(kindOf(kept), hasFailure(kept) || hasFailure(row.samples[2 * j + 1] ?? ' '))
      }
      const first = [...row.samples].findIndex(sample => sample !== ' ')
      if (first >= 0 && isBlank(samples)) {
        const at = Math.floor(first / 2)
        samples = samples.slice(0, at) + row.samples[first]! + samples.slice(at + 1)
      }
      return { ...row, samples }
    }),
  }
}

/** Halved until `samplesFor(stepMs)` samples hold in MAX_SAMPLES. */
function fitting(lanes: TurnLanes, samplesFor: (stepMs: number) => number): TurnLanes {
  let fitted = lanes
  while (samplesFor(fitted.stepMs) > MAX_SAMPLES) fitted = halved(fitted)
  return fitted
}

const withRow = (lanes: TurnLanes, row: number, samples: string): TurnLanes =>
  ({ ...lanes, rows: lanes.rows.map((r, i) => (i === row ? { ...r, samples } : r)) })

/**
 * A span painted on a lane: each sample whose instant falls in it takes the stronger of its kind and `kind`. On a lane
 * with nothing else a span that holds no instant takes the sample it falls in, so a lane painted shows. A wait that
 * begins in the turn's first second counts from its start: no turn's first request is at its very first instant.
 */
export function paintSpan(lanes: TurnLanes, row: number, turn: TurnBounds, from: number, to: number, kind: LaneKind): TurnLanes {
  const start = kind === 'w' && from - turn.startedAt < FIRST_STEP_MS ? turn.startedAt : Math.max(from, turn.startedAt)
  const end = Math.min(to, turn.endsAt ?? to)
  if (!isSound(lanes) || lanes.rows[row] === undefined || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) return lanes
  const fitted = fitting(lanes, stepMs => Math.ceil((end - turn.startedAt) / stepMs))
  const length = Math.ceil((end - turn.startedAt) / fitted.stepMs)
  const samples = [...fitted.rows[row]!.samples.padEnd(length, ' ')]
  const first = Math.ceil((start - turn.startedAt) / fitted.stepMs)
  for (let i = first === length && isBlank(fitted.rows[row]!.samples) ? length - 1 : first; i < length; i += 1) {
    samples[i] = sampleOf(stronger(kindOf(samples[i]!), kind), hasFailure(samples[i]!))
  }
  return withRow(fitted, row, samples.join(''))
}

/** A failure ended at `at`: a mark on the sample whose span holds it. */
export function markFailure(lanes: TurnLanes, row: number, turn: TurnBounds, at: number): TurnLanes {
  if (!isSound(lanes) || lanes.rows[row] === undefined || !Number.isFinite(at) || at < turn.startedAt || at >= (turn.endsAt ?? Infinity)) return lanes
  const fitted = fitting(lanes, stepMs => Math.floor((at - turn.startedAt) / stepMs) + 1)
  const i = Math.floor((at - turn.startedAt) / fitted.stepMs)
  const samples = [...fitted.rows[row]!.samples.padEnd(i + 1, ' ')]
  samples[i] = sampleOf(kindOf(samples[i]!), true)
  return withRow(fitted, row, samples.join(''))
}

/**
 * A lane drawn in `width` cells over `spanMs` from the turn's start, a character a cell: a kind, `' '`, or `x` for a
 * failure. A cell is the sample at its start, so each kind keeps its share however long the turn; a failure shows in
 * the cell its sample's instant falls in. A lane with anything painted shows at least one cell.
 */
export function laneCells(samples: string, stepMs: number, spanMs: number, width: number): string {
  const span = Math.max(1, spanMs)
  if (!(stepMs > 0) || width <= 0) return ' '.repeat(Math.max(0, width))
  const cellOf = (i: number) => Math.floor((i * stepMs * width) / span)
  const cells = Array.from({ length: width }, (_, c) => kindOf(samples[Math.floor((c * span) / width / stepMs)] ?? ' '))
  for (let i = 0; i < samples.length; i += 1) if (hasFailure(samples[i]!) && cellOf(i) < width) cells[cellOf(i)] = 'x'
  const first = [...samples].findIndex(sample => sample !== ' ')
  if (first >= 0 && !cells.some(cell => cell !== ' ')) {
    const sample = samples[first]!
    cells[Math.min(width - 1, cellOf(first))] = kindOf(sample) === ' ' ? 'x' : kindOf(sample)
  }
  return cells.join('')
}

const SCALE_STEPS_MS = [10_000, 30_000, 60_000, 120_000, 300_000, 600_000, 1_800_000, 3_600_000, 7_200_000]
// Marks this many cells apart at least: six cells between two.
const MIN_MARK_CELLS = 7

const markLabel = (ms: number) => {
  const h = Math.floor(ms / 3_600_000)
  const m = Math.floor((ms % 3_600_000) / 60_000)
  const s = Math.floor((ms % 60_000) / 1000)
  return `${h > 0 ? `${h}h` : ''}${m > 0 ? `${m}m` : ''}${s > 0 ? `${s}s` : ''}` || '0'
}

/** The scale over `width` cells of `spanMs`: marks at the shortest round step that leaves six cells between two. */
export function scaleMarks(spanMs: number, width: number): string {
  const span = Math.max(1, spanMs)
  let step = SCALE_STEPS_MS.find(ms => (ms * width) / span >= MIN_MARK_CELLS) ?? SCALE_STEPS_MS[SCALE_STEPS_MS.length - 1]!
  while ((step * width) / span < MIN_MARK_CELLS) step *= 2
  const line = Array.from({ length: Math.max(0, width) }, () => ' ')
  for (let ms = 0; Math.floor((ms * width) / span) < width; ms += step) {
    const at = Math.floor((ms * width) / span)
    const label = markLabel(ms)
    // A mark that does not fit whole is left out.
    if (at + label.length <= width) line.splice(at, label.length, ...label)
  }
  return line.join('')
}
