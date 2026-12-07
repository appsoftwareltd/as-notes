/**
 * A set of ranges that answers "does anything overlap this?" and "what holds this?" by binary
 * search, where a scan of every range for every question made the parser's time grow with the
 * square of the document.
 *
 * A range is `[start, end)`. The ranges may overlap or nest.
 */
export class RangeIndex<R extends { start: number; end: number }> {
  /** The ranges by start. */
  private readonly ranges: R[];
  /** `reach[i]` is the furthest end among `ranges[0..i]`. */
  private readonly reach: number[];

  constructor(ranges: readonly R[]) {
    this.ranges = [...ranges].sort((a, b) => a.start - b.start);
    this.reach = new Array<number>(this.ranges.length);
    let furthest = -Infinity;
    for (let i = 0; i < this.ranges.length; i++) {
      furthest = Math.max(furthest, this.ranges[i].end);
      this.reach[i] = furthest;
    }
  }

  get size(): number {
    return this.ranges.length;
  }

  /** The index of the last range that starts before `limit`, or -1. */
  private lastStartingBefore(limit: number): number {
    let low = 0;
    let high = this.ranges.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.ranges[middle].start < limit) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    return low - 1;
  }

  /** Whether any range shares a position with `[start, end)`. */
  overlaps(start: number, end: number): boolean {
    const last = this.lastStartingBefore(end);
    return last >= 0 && this.reach[last] > start;
  }

  /** Whether any range holds the position `pos`. */
  covers(pos: number): boolean {
    return this.overlaps(pos, pos + 1);
  }

  /**
   * The first range, in order of start, that holds all of `[start, end)`, or undefined.
   */
  firstContaining(start: number, end: number): R | undefined {
    let found: R | undefined;
    // Ranges that start at or before `start`, from the last one back, for as long as one of
    // those before can still reach `end`.
    for (let i = this.lastStartingBefore(start + 1); i >= 0 && this.reach[i] >= end; i--) {
      if (this.ranges[i].end >= end) {
        found = this.ranges[i];
      }
    }
    return found;
  }
}
