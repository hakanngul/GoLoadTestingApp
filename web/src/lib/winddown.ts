// The end of a run: the load profile is over but virtual users still finish
// the iteration they are in (an iteration can take many seconds when steps
// have think times), so the run keeps going for a while after its planned
// length with a target of 0.

/** The part of a per-second metric point this helper needs. */
export interface WindPoint {
  target: number;
  active: number;
}

/**
 * True while a running run is finishing its last iterations: the planned
 * duration has passed, the target is 0 and iterations are still in flight.
 * `elapsedS` and `totalS` are in seconds; `totalS` 0 means unknown.
 */
export function isWindingDown(status: string, elapsedS: number, totalS: number, last: WindPoint | undefined): boolean {
  if (status !== 'running' || !last || totalS <= 0) return false;
  return elapsedS >= totalS - 1 && last.target === 0 && last.active > 0;
}
