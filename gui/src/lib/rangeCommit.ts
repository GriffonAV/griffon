export type RangeBounds = {
  min: number;
  max: number;
  step?: number;
};

export function normalizeRangeValue(draft: number, bounds: RangeBounds): number {
  const lower = Math.min(bounds.min, bounds.max);
  const upper = Math.max(bounds.min, bounds.max);
  const step = typeof bounds.step === "number" && bounds.step > 0 ? bounds.step : 1;
  const finiteDraft = Number.isFinite(draft) ? draft : lower;
  const clamped = Math.min(upper, Math.max(lower, finiteDraft));
  const stepped = lower + Math.round((clamped - lower) / step) * step;

  return Number(Math.min(upper, Math.max(lower, stepped)).toFixed(12));
}

export class RangeCommitCoordinator {
  private readonly bounds: RangeBounds;
  private lastSubmitted: number | null = null;

  constructor(bounds: RangeBounds) {
    this.bounds = bounds;
  }

  next(draft: number, authoritative: number): number | null {
    const normalizedDraft = normalizeRangeValue(draft, this.bounds);
    const normalizedAuthoritative = normalizeRangeValue(authoritative, this.bounds);

    if (normalizedDraft === normalizedAuthoritative || normalizedDraft === this.lastSubmitted) {
      return null;
    }

    this.lastSubmitted = normalizedDraft;
    return normalizedDraft;
  }

  reset(): void {
    this.lastSubmitted = null;
  }

  acknowledge(): void {
    this.lastSubmitted = null;
  }
}
