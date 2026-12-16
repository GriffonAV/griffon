import assert from "node:assert/strict";
import test from "node:test";

import { isTableValueSelected } from "./tableSelection.ts";

test("table selection reflects the authoritative store value", () => {
  assert.equal(isTableValueSelected(["quarantine.bin"], ["quarantine.bin"]), true);
  assert.equal(isTableValueSelected([], ["quarantine.bin"]), false);
});
