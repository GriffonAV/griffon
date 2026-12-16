import assert from "node:assert/strict";
import test from "node:test";

import { normalizeRangeValue, RangeCommitCoordinator } from "./rangeCommit.ts";

test("normalization clamps drafts to the configured minimum and maximum", () => {
  const bounds = { min: 20, max: 100, step: 1 };

  assert.equal(normalizeRangeValue(-10, bounds), 20);
  assert.equal(normalizeRangeValue(150, bounds), 100);
});

test("normalization rounds to steps relative to the minimum", () => {
  const integerSteps = { min: 10, max: 30, step: 5 };

  assert.equal(normalizeRangeValue(17, integerSteps), 15);
  assert.equal(normalizeRangeValue(18, integerSteps), 20);
  assert.equal(normalizeRangeValue(0.26, { min: 0, max: 1, step: 0.1 }), 0.3);
});

test("an unchanged normalized draft does not produce a commit", () => {
  const commits = new RangeCommitCoordinator({ min: 0, max: 100, step: 5 });

  assert.equal(commits.next(52, 50), null);
});

test("pointer key and blur completion suppress duplicate commits for one draft", () => {
  const commits = new RangeCommitCoordinator({ min: 0, max: 100, step: 1 });

  assert.equal(commits.next(63, 50), 63);
  assert.equal(commits.next(63, 50), null);
  assert.equal(commits.next(63, 50), null);
});

test("reset allows the same value to be retried after a failed write", () => {
  const commits = new RangeCommitCoordinator({ min: 0, max: 100, step: 1 });

  assert.equal(commits.next(63, 50), 63);
  commits.reset();
  assert.equal(commits.next(63, 50), 63);
});

test("acknowledging a write allows the same value after authoritative reconciliation", () => {
  const commits = new RangeCommitCoordinator({ min: 0, max: 100, step: 1 });
  assert.equal(commits.next(63, 50), 63);
  commits.acknowledge();
  assert.equal(commits.next(63, 50), 63);
});
