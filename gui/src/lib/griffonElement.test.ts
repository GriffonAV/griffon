import assert from "node:assert/strict";
import test from "node:test";

import type { GriffonElement, GriffonStore } from "../components/types.ts";
import type { ActionState } from "./griffonStore.ts";
import { buildElementEvent, prepareElement } from "./griffonElement.ts";

const idleActionState: ActionState = {
  isBusy: false,
  pendingAction: null,
  pendingTarget: null,
  error: null,
};

function prepare<T extends GriffonElement>(
  element: T,
  store: GriffonStore,
  actionState: ActionState = idleActionState
) {
  return prepareElement(element, store, actionState);
}

test("nested bind values become authoritative control values", () => {
  const store = {
    asus: {
      enabled: true,
      profile: "balanced",
      label: 42,
      charge: 75,
    },
  };

  assert.equal(
    prepare({ type: "switch", label: "Panel", bind: "store.asus.enabled" }, store)?.checked,
    true
  );
  assert.equal(prepare({ type: "select", bind: "asus.profile" }, store)?.value, "balanced");
  assert.equal(prepare({ type: "input", bind: "asus.label" }, store)?.value, "42");
  assert.equal(prepare({ type: "progress", bind: "asus.charge", value: 0 }, store)?.value, 75);
});

test("missing bound paths use safe control defaults", () => {
  assert.equal(prepare({ type: "switch", label: "Panel", bind: "missing" }, {})?.checked, false);
  assert.equal(prepare({ type: "select", bind: "missing" }, {})?.value, "");
  assert.equal(prepare({ type: "input", bind: "missing" }, {})?.value, "");
  assert.equal(prepare({ type: "progress", bind: "missing", value: 50 }, {})?.value, 0);
});

test("wrongly typed bound values use safe defaults without throwing", () => {
  assert.equal(
    prepare(
      { type: "switch", label: "Panel", bind: "enabled" },
      { enabled: "false" },
    )?.checked,
    false,
  );
  assert.doesNotThrow(() =>
    prepare(
      { type: "progress", bind: "usage", value: 50 },
      { usage: { toString: null } },
    ),
  );
  assert.equal(
    prepare(
      { type: "progress", bind: "usage", value: 50 },
      { usage: { toString: null } },
    )?.value,
    0,
  );
});

test("control events preserve manifest fields and add target metadata", () => {
  const element: GriffonElement = {
    type: "input",
    id: "threads",
    label: "Thread count",
    bind: "settings.threads",
    action: "scanner.set_threads",
  };

  assert.deepEqual(buildElementEvent(element, { value: "8" }), {
    ...element,
    source: "threads",
    value: "8",
  });
});

test("visible_if renders only for a truthy store path", () => {
  const element: GriffonElement = {
    type: "text",
    name: "Advanced",
    visible_if: "asus.capabilities.tuning",
  };

  assert.equal(prepare(element, { asus: { capabilities: {} } }), null);
  assert.notEqual(prepare(element, { asus: { capabilities: { tuning: true } } }), null);
});

test("disabled_if and global busy disable actionable controls only", () => {
  const button: GriffonElement = {
    type: "button",
    id: "apply",
    name: "Apply",
    action: "asus.apply",
    disabled_if: "asus.locked",
  };

  assert.equal(prepare(button, { asus: { locked: true } })?.disabled, true);
  assert.equal(
    prepare(
      button,
      { asus: { locked: false } },
      {
        ...idleActionState,
        isBusy: true,
        pendingAction: "asus.poll",
        pendingTarget: "poll",
      }
    )?.disabled,
    true
  );
  assert.equal(
    prepare(
      { type: "switch", label: "Read only", disabled: false },
      {},
      { ...idleActionState, isBusy: true }
    )?.disabled,
    false
  );
});

test("pending belongs only to the matching id bind or action target", () => {
  const actionState: ActionState = {
    ...idleActionState,
    isBusy: true,
    pendingAction: "asus.profile",
    pendingTarget: "profile-control",
  };

  assert.equal(
    prepare(
      {
        type: "select",
        id: "profile-control",
        bind: "asus.profile",
        action: "asus.profile",
      },
      {},
      actionState
    )?.pending,
    true
  );
  assert.equal(
    prepare(
      {
        type: "select",
        id: "other-control",
        bind: "asus.profile",
        action: "asus.profile",
      },
      {},
      actionState
    )?.pending,
    false
  );
});

test("options_from normalizes valid entries and discards malformed values", () => {
  const prepared = prepare(
    {
      type: "select",
      options_from: "asus.profiles",
    },
    {
      asus: {
        profiles: [
          { label: "Balanced", value: "balanced" },
          { label: 42, value: true },
          { label: "Missing value" },
          null,
          "performance",
        ],
      },
    }
  );

  assert.deepEqual(prepared?.options, [
    { label: "Balanced", value: "balanced" },
    { label: "42", value: "true" },
  ]);
});

test("range and segmented controls consume prepared store data", () => {
  assert.equal(
    prepare(
      {
        type: "range",
        label: "Charge limit",
        min: 20,
        max: 100,
        value: 20,
        bind: "asus.charge_limit",
      },
      { asus: { charge_limit: 80 } }
    )?.value,
    80
  );

  const segmented = prepare(
    {
      type: "segmented_select",
      bind: "asus.profile",
      options_from: "asus.profiles",
    },
    {
      asus: {
        profile: "balanced",
        profiles: [{ label: "Balanced", value: "balanced" }],
      },
    }
  );
  assert.equal(segmented?.value, "balanced");
  assert.deepEqual(segmented?.options, [{ label: "Balanced", value: "balanced" }]);
});

test("preparation never mutates the manifest element", () => {
  const element: GriffonElement = {
    type: "select",
    id: "profile",
    bind: "asus.profile",
    action: "asus.profile",
    options: [{ label: "Silent", value: "silent" }],
  };
  const before = structuredClone(element);

  const prepared = prepare(element, { asus: { profile: "balanced" } });

  assert.deepEqual(element, before);
  assert.notStrictEqual(prepared, element);
});
