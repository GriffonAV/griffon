import assert from "node:assert/strict";
import test from "node:test";

import { resolveFromPath } from "./utils.ts";

test("whole event paths preserve structured control payloads", () => {
  const event = { id: "asus_charge_limit", value: 80 };
  assert.equal(resolveFromPath("event", { store: {}, event }), event);
});
