import assert from "node:assert/strict";
import test from "node:test";

import { dispatchSelections } from "./selectionDispatch.ts";

test("selected paths are dispatched sequentially", async () => {
  const completed: string[] = [];
  let releaseFirst!: () => void;
  const first = new Promise<void>((resolve) => { releaseFirst = resolve; });

  const pending = dispatchSelections(["one", "two"], async (path) => {
    if (path === "one") await first;
    completed.push(path);
  });

  await Promise.resolve();
  assert.deepEqual(completed, []);
  releaseFirst();
  await pending;
  assert.deepEqual(completed, ["one", "two"]);
});
