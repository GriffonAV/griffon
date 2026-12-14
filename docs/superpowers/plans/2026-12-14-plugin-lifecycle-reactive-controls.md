# Plugin Lifecycle and Reactive Controls Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add generic, tested lifecycle scheduling and authoritative reactive controls to Griffon's manifest-driven plugin pages.

**Architecture:** Keep plugin calls in the existing request/response path. Extract a pure action coordinator and lifecycle controller that React hooks adapt to `PluginPage`; keep rendering data-driven by resolving store paths before a component renders. No ASUS-specific behavior belongs in this plan.

**Tech Stack:** Rust/Serde/TOML, TypeScript, React 19, Node's built-in test runner, Radix UI, Tailwind CSS.

**Spec:** `docs/superpowers/specs/2026-11-24-asus-control-extension-design.md`

## Global Constraints

- Lifecycle metadata is optional; every existing manifest must retain its current behavior.
- Lifecycle actions name manifest interaction events, not plugin ABI functions.
- Clamp `poll_interval_ms` to at least `1000` milliseconds.
- Only one manifest action that calls a plugin may run for a page at a time; skip rather than queue competing work.
- Pause and deactivate when the route unmounts or `document.visibilityState` is not `visible`.
- Never apply an async result after page disposal or a manifest/plugin generation change.
- Treat a parsed plugin response shaped as `{ "ok": false, "code": number, "message": string }` as an error, not store data.
- `visible_if` and `disabled_if` are truthy store-path checks; they are not authorization boundaries.
- Do not add a frontend dependency for the range control; use the existing React/Radix/Tailwind stack.

## Review Focus

1. A plugin returns malformed JSON or a router error envelope: Task 2 tests that the prior store is preserved and a bounded error is returned.
2. A route or manifest changes while a request is unresolved: Tasks 2 and 3 test generation invalidation and ignored late results.
3. Visibility changes rapidly between hidden and visible: Task 3 tests one deactivate/mount transition with no duplicate poll loop.
4. A manifest references a missing or wrongly typed nested path: Task 4 tests safe omission/defaults without a renderer crash.
5. A range is committed by pointer, keyboard, and blur for one value: Task 5 tests that the same authoritative value is not submitted twice.

---

## File Structure

- `gui/src-tauri/src/manifests/mod.rs`: deserialize optional generic lifecycle metadata and test TOML compatibility.
- `gui/src/components/types.ts`: canonical manifest, lifecycle, element, action-state, range, and segmented-select types.
- `gui/src/bindings/PluginContext.tsx`: consume/re-export the canonical manifest type without changing daemon IPC.
- `gui/src/lib/griffonStore.ts`: pure interaction reducer, plugin-response parsing, nested immutable updates, and action coordination.
- `gui/src/hooks/useGriffonStore.ts`: React adapter around the action coordinator.
- `gui/src/lib/pluginLifecycle.ts`: pure timer/visibility state machine with an injectable clock.
- `gui/src/hooks/usePluginLifecycle.ts`: React/document-visibility adapter around the lifecycle controller.
- `gui/src/lib/griffonElement.ts`: resolve `bind`, conditions, templates, and dynamic options before render.
- `gui/src/renderer/GriffonElementRenderer.tsx`: dispatch prepared elements and shared action state.
- `gui/src/components/griffon/GriffonRange.tsx`: local drag draft with one authoritative commit.
- `gui/src/components/griffon/GriffonSegmentedSelect.tsx`: controlled single-value Radix toggle group.
- Existing `Griffon*` containers and controls: propagate store/action state and become controlled.
- `gui/src/pages/PluginPage.tsx`: connect manifest store, lifecycle, retry, stale/error feedback, and post-write reconciliation.
- `gui/src/lib/*.test.ts`: Node tests for store, lifecycle, element resolution, and range commit behavior.
- `gui/package.json`, `.github/workflows/ci.yml`: run the complete pure frontend test set locally and in CI.

### Task 1: Manifest lifecycle contract

**Files:**
- Modify: `gui/src-tauri/src/manifests/mod.rs`
- Modify: `gui/src/components/types.ts`
- Modify: `gui/src/bindings/PluginContext.tsx`

**Interfaces:**
- Produces Rust `Lifecycle { mount_action, unmount_action, poll_action, poll_interval_ms, pause_when_hidden, status_path, stop_polling_when }` and `PluginManifest.lifecycle: Option<Lifecycle>`.
- Produces matching TypeScript `PluginLifecycle` and `GriffonManifest.lifecycle?: PluginLifecycle` used by later tasks.

- [ ] **Step 1: Add a failing Rust parser test**

Add `manifests::tests::parses_optional_lifecycle_metadata`. Parse a minimal TOML string and assert `mount_action == "asus.bootstrap"`, `poll_interval_ms == Some(2000)`, `pause_when_hidden`, `status_path == Some("asus.availability")`, and all three stop values. Add `existing_manifest_without_lifecycle_still_parses` and assert `lifecycle.is_none()`.

- [ ] **Step 2: Run the focused parser tests and verify failure**

Run: `cargo test --locked -p griffon-gui manifests::tests -- --nocapture`

Expected: FAIL because `Lifecycle` and `PluginManifest.lifecycle` do not exist.

- [ ] **Step 3: Implement the Rust lifecycle schema**

Add `#[derive(Debug, Clone, Serialize, Deserialize)] pub struct Lifecycle` with:

```rust
pub mount_action: String,
pub unmount_action: Option<String>,
pub poll_action: Option<String>,
pub poll_interval_ms: Option<u64>,
pub pause_when_hidden: bool,
pub status_path: Option<String>,
pub stop_polling_when: Vec<String>,
```

Use `#[serde(default)]` on every optional/defaulted field and on `PluginManifest.lifecycle`.

- [ ] **Step 4: Make the TypeScript manifest type canonical**

Define `GriffonStore = Record<string, unknown>`, use it for the optional nested
`GriffonManifest.store`, define the matching `PluginLifecycle`, add it to
`GriffonManifest`, and include the full existing `InteractionStep` shape. Then
import and re-export that manifest type as `PluginManifest` from
`PluginContext.tsx`. Keep normalization of absent `store`, `interactions`, and
`lifecycle` data.

- [ ] **Step 5: Run parser, type, and compatibility checks**

Run: `cargo test --locked -p griffon-gui manifests::tests -- --nocapture`

Expected: PASS.

Run from `gui/`: `npm run build`

Expected: PASS with existing manifests still type-checking.

- [ ] **Step 6: Commit the lifecycle contract**

```bash
git add gui/src-tauri/src/manifests/mod.rs gui/src/components/types.ts gui/src/bindings/PluginContext.tsx
git commit -m "feat(gui): add plugin lifecycle manifest contract"
```

### Task 2: Authoritative action coordinator

**Files:**
- Create: `gui/src/lib/griffonStore.ts`
- Create: `gui/src/lib/griffonStore.test.ts`
- Modify: `gui/src/hooks/useGriffonStore.ts`
- Modify: `gui/src/components/types.ts`
- Modify: `gui/package.json`

**Interfaces:**
- Consumes: `GriffonManifest`, `InteractionStep`, and `GriffonStore` from Task 1.
- Produces `PluginInvocationError`, `ActionOutcome`, `executeManifestAction(...)`, and `ManifestActionCoordinator`.
- Produces `useGriffonStore(...): { store, handleAction, actionState,
  clearActionError }` for Tasks 3-6. `handleAction` keeps the existing
  `(action, event?)` component contract and derives the coordinator target from
  `event.id ?? event.bind ?? event.source ?? action`.

- [ ] **Step 1: Add failing pure store tests**

Cover these named cases in `griffonStore.test.ts`:

- `nested set returns a new store without mutating the manifest store`;
- `execute_function stores parsed JSON at a nested key`;
- `execute_function serializes event objects as one JSON argument`;
- `router error envelopes preserve the previous store and expose code and message`;
- `malformed json requested as json is an action error`;
- `a second action is busy instead of queued`;
- `invalidate causes an unresolved action result to be ignored`.

- [ ] **Step 2: Broaden the frontend test command and verify failure**

Change `gui/package.json` to run `node --experimental-strip-types --test src/lib/*.test.ts`.

Run from `gui/`: `npm test`

Expected: FAIL because `griffonStore.ts` and its interfaces do not exist.

- [ ] **Step 3: Implement the pure reducer and plugin-response parser**

Implement:

```ts
export class PluginInvocationError extends Error {
  constructor(public readonly code: number, message: string);
}

export type ExecuteActionResult = {
  store: GriffonStore;
  didCallPlugin: boolean;
};

export async function executeManifestAction(
  manifest: GriffonManifest,
  action: string,
  store: GriffonStore,
  callPluginFunction: (name: string, args: string[]) => Promise<string>,
  event?: unknown,
): Promise<ExecuteActionResult>;
```

Use immutable nested updates, preserve the current `event.*` and `store.*` resolution rules, and throw `PluginInvocationError` before writing a router error or malformed JSON result.

- [ ] **Step 4: Implement serialization and generation coordination**

Implement `ManifestActionCoordinator.run(action, event?, target?) ->
Promise<ActionOutcome>`, `replaceManifest(manifest)`, `invalidate()`, and
`snapshot()`. Its constructor accepts `onStoreChange` and `onActionStateChange`
callbacks. `ActionOutcome` must distinguish `success`, `error`, `busy`, and
`ignored`, include the current store, and include `didCallPlugin` on success.
Capture a generation before awaiting; only invoke callbacks or publish a store when
the generation still matches. `target` identifies the initiating element as
`element.id ?? element.bind ?? action` so two controls sharing an interaction do not
both appear pending.

- [ ] **Step 5: Adapt `useGriffonStore`**

Create one coordinator per manifest/plugin generation, mirror coordinator store and
action state into React state through its callbacks, invalidate on cleanup, and
expose a stable async `handleAction`. `actionState` is exactly `{ isBusy,
pendingAction, pendingTarget, error }`; errors contain only the safe code/message
delivered by the plugin boundary.

- [ ] **Step 6: Run store tests and frontend checks**

Run from `gui/`: `npm test`

Expected: all store tests and the existing Cleaner tests PASS.

Run from `gui/`, separately: `npm run lint`, then `npm run build`.

Expected: PASS.

- [ ] **Step 7: Commit the action coordinator**

```bash
git add gui/package.json gui/src/lib/griffonStore.ts gui/src/lib/griffonStore.test.ts gui/src/hooks/useGriffonStore.ts gui/src/components/types.ts
git commit -m "feat(gui): coordinate authoritative plugin actions"
```

### Task 3: Lifecycle scheduler and React adapter

**Files:**
- Create: `gui/src/lib/pluginLifecycle.ts`
- Create: `gui/src/lib/pluginLifecycle.test.ts`
- Create: `gui/src/hooks/usePluginLifecycle.ts`

**Interfaces:**
- Consumes: `PluginLifecycle`, `ActionOutcome`, and the async action runner from Tasks 1-2.
- Produces `PluginLifecycleController` and `usePluginLifecycle` with `state`,
  `refresh`, and `runPageAction`; controller disposal owns best-effort unmount.

- [ ] **Step 1: Add a deterministic fake clock and failing lifecycle tests**

Test these behaviors by advancing an injected clock, never wall-clock sleeping:

- mount once, then poll every 2000 ms;
- clamp a configured 250 ms poll to 1000 ms;
- skip a tick on `busy` without queueing;
- back off transient failures to 5000 ms then 15000 ms and reset after success;
- stop on configured stable status values resolved from `status_path`;
- hidden calls unmount once and cancels polling; visible mounts once again;
- repeated hidden/visible notifications do not duplicate workers;
- dispose ignores a late mount/poll result;
- manual refresh restarts a stable-stopped lifecycle;
- successful user plugin action schedules one immediate reconciliation poll.

- [ ] **Step 2: Run lifecycle tests and verify failure**

Run from `gui/`: `npm test`

Expected: FAIL because `PluginLifecycleController` does not exist.

- [ ] **Step 3: Implement `PluginLifecycleController`**

Constructor dependencies are `PluginLifecycle`, `runAction`, `onStateChange`, and `LifecycleClock`. Public methods are `activate()`, `setVisible(boolean)`, `refresh()`, `reconcileAfterWrite()`, and `dispose()`. State is `{ phase: "idle" | "mounting" | "ready" | "stopped" | "stale", error, lastSuccessAt }`. Use a monotonically increasing session token to discard late completions.

- [ ] **Step 4: Implement `usePluginLifecycle`**

Adapt controller state to React, register exactly one `visibilitychange` listener when lifecycle metadata exists, activate only for the current loaded manifest, and dispose on route/plugin change. `runPageAction` intercepts the lifecycle `mount_action` as manual refresh; other successful actions with `didCallPlugin` call `reconcileAfterWrite()`.

- [ ] **Step 5: Run lifecycle, lint, and build checks**

Run from `gui/`, separately: `npm test`, `npm run lint`, and `npm run build`.

Expected: PASS.

- [ ] **Step 6: Commit lifecycle execution**

```bash
git add gui/src/lib/pluginLifecycle.ts gui/src/lib/pluginLifecycle.test.ts gui/src/hooks/usePluginLifecycle.ts
git commit -m "feat(gui): execute plugin page lifecycles"
```

### Task 4: Reactive element resolution and nested propagation

**Files:**
- Create: `gui/src/lib/griffonElement.ts`
- Create: `gui/src/lib/griffonElement.test.ts`
- Modify: `gui/src/components/types.ts`
- Modify: `gui/src/renderer/GriffonSectionRenderer.tsx`
- Modify: `gui/src/renderer/GriffonElementRenderer.tsx`
- Modify: `gui/src/components/griffon/GriffonButton.tsx`
- Modify: `gui/src/components/griffon/GriffonCard.tsx`
- Modify: `gui/src/components/griffon/GriffonGroup.tsx`
- Modify: `gui/src/components/griffon/GriffonRow.tsx`
- Modify: `gui/src/components/griffon/GriffonColumn.tsx`
- Modify: `gui/src/components/griffon/GriffonTabs.tsx`
- Modify: `gui/src/components/griffon/GriffonSwitch.tsx`
- Modify: `gui/src/components/griffon/GriffonCheckbox.tsx`
- Modify: `gui/src/components/griffon/GriffonSelect.tsx`
- Modify: `gui/src/components/griffon/GriffonInput.tsx`
- Modify: `gui/src/components/griffon/GriffonBadge.tsx`
- Modify: `gui/src/components/griffon/GriffonProgress.tsx`

**Interfaces:**
- Consumes: Task 2 `actionState` and action handler.
- Produces `prepareElement(element, store, actionState): GriffonElement | null` and fully propagated renderer props for Tasks 5-6.

- [ ] **Step 1: Add failing element-resolution tests**

Assert nested `bind` values for switch/select/input/progress, truthy `visible_if`,
`disabled_if`, global busy disabling for actionable buttons and controls, pending only when
`pendingTarget === (element.id ?? element.bind ?? element.action)`, `options_from`
accepting only `{label, value}` entries, missing paths using safe defaults, and no
mutation of the manifest element.

- [ ] **Step 2: Run element tests and verify failure**

Run from `gui/`: `npm test`

Expected: FAIL because `prepareElement` does not exist.

- [ ] **Step 3: Implement pure element preparation**

Resolve `bind`, `visible_if`, `disabled_if`, and `options_from` with existing path semantics. Return `null` when hidden. Normalize dynamic options to strings and discard malformed entries. Apply busy/pending state only to elements with an action.

- [ ] **Step 4: Make existing controls authoritative**

Use controlled `checked`/`value` props for switch, checkbox, select, input, and
progress. Make buttons consume the prepared global `disabled`/`pending` state
instead of maintaining a competing local busy state. Input may keep a local edit
draft but must reset it when the authoritative bound value changes or its action
fails. Resolve badge/text templates from the propagated store.

- [ ] **Step 5: Propagate context through every container**

Pass `store`, `onAction`, and `actionState` from the section renderer through cards,
groups, rows, columns, and nested tabs. Render `CardElement.children` inside
`CardContent`. Canonicalize `GriffonActionHandler` as `(action: string, event?:
unknown) => Promise<ActionOutcome>` and keep every control's event object carrying
its `id`/`bind` data for pending-target resolution. Do not add an ASUS-specific
renderer branch.

- [ ] **Step 6: Run pure tests, lint, and build**

Run from `gui/`, separately: `npm test`, `npm run lint`, and `npm run build`.

Expected: PASS.

- [ ] **Step 7: Commit reactive rendering**

```bash
git add gui/src/lib/griffonElement.ts gui/src/lib/griffonElement.test.ts gui/src/components/types.ts gui/src/renderer/GriffonSectionRenderer.tsx gui/src/renderer/GriffonElementRenderer.tsx gui/src/components/griffon/GriffonButton.tsx gui/src/components/griffon/GriffonCard.tsx gui/src/components/griffon/GriffonGroup.tsx gui/src/components/griffon/GriffonRow.tsx gui/src/components/griffon/GriffonColumn.tsx gui/src/components/griffon/GriffonTabs.tsx gui/src/components/griffon/GriffonSwitch.tsx gui/src/components/griffon/GriffonCheckbox.tsx gui/src/components/griffon/GriffonSelect.tsx gui/src/components/griffon/GriffonInput.tsx gui/src/components/griffon/GriffonBadge.tsx gui/src/components/griffon/GriffonProgress.tsx
git commit -m "feat(gui): render manifest controls from live store state"
```

### Task 5: Reusable range and segmented-select controls

**Files:**
- Create: `gui/src/components/griffon/GriffonRange.tsx`
- Create: `gui/src/components/griffon/GriffonSegmentedSelect.tsx`
- Create: `gui/src/lib/rangeCommit.ts`
- Create: `gui/src/lib/rangeCommit.test.ts`
- Modify: `gui/src/components/types.ts`
- Modify: `gui/src/renderer/GriffonElementRenderer.tsx`

**Interfaces:**
- Consumes: prepared bound value, dynamic options, action state, and async action handler from Tasks 2 and 4.
- Produces manifest element types `range` and `segmented_select`.

- [ ] **Step 1: Add failing range commit tests**

Test clamping to min/max, step rounding, no commit when the normalized draft equals the authoritative value, and suppression of pointer/key/blur duplicates for the same draft.

- [ ] **Step 2: Run range tests and verify failure**

Run from `gui/`: `npm test`

Expected: FAIL because the range commit helper is absent.

- [ ] **Step 3: Add exact element contracts**

Add `RangeElement { type, label, description?, min, max, step?, unit?, value?, action? }` and `SegmentedSelectElement { type, label?, description?, value?, options?, options_from?, action? }` to `GriffonElement`.

- [ ] **Step 4: Implement `GriffonRange`**

Use native `<input type="range">`. Keep a local draft while dragging, commit once on pointer release, keyboard completion, or blur, display the unit, show pending state, and reset to the authoritative value on an error outcome. Do not call the plugin on every `onChange`.

- [ ] **Step 5: Implement `GriffonSegmentedSelect`**

Use the existing single-value `ToggleGroup` with a controlled value. Ignore Radix's empty deselection event, disable while another action is active, and pass `{ ...element, value }` to the action handler.

- [ ] **Step 6: Register both generic renderer cases and verify**

Run from `gui/`, separately: `npm test`, `npm run lint`, and `npm run build`.

Expected: PASS.

- [ ] **Step 7: Commit the controls**

```bash
git add gui/src/components/types.ts gui/src/renderer/GriffonElementRenderer.tsx gui/src/components/griffon/GriffonRange.tsx gui/src/components/griffon/GriffonSegmentedSelect.tsx gui/src/lib/rangeCommit.ts gui/src/lib/rangeCommit.test.ts
git commit -m "feat(gui): add range and segmented manifest controls"
```

### Task 6: Plugin page integration and CI gate

**Files:**
- Modify: `gui/src/pages/PluginPage.tsx`
- Modify: `.github/workflows/ci.yml`

**Interfaces:**
- Consumes: store/action state from Task 2 and lifecycle state/actions from Task 3.
- Produces the generic page behavior required by the ASUS manifest in the second plan.

- [ ] **Step 1: Integrate store and lifecycle hooks in `PluginPage`**

Pass lifecycle `runPageAction` to every section renderer. Keep existing unavailable-extension behavior. For lifecycle pages, render a compact non-blocking error/stale alert above sections, include a retry button wired to `refresh`, and leave the last successful store visible.

- [ ] **Step 2: Verify route and visibility cleanup manually in code**

Trace `name -> loadPlugin -> manifest generation -> controller activate -> unmount/deactivate` and confirm only the currently loaded plugin can publish results. Record this trace in a short code comment only where the generation guard is non-obvious.

- [ ] **Step 3: Add frontend tests to CI**

Insert `npm test` in the existing `frontend` job before lint/build. Do not change Node or dependency setup.

- [ ] **Step 4: Run the complete focused validation**

Run: `cargo test --locked -p griffon-gui manifests::tests -- --nocapture`

Expected: PASS.

Run from `gui/`, separately: `npm test`, `npm run lint`, and `npm run build`.

Expected: PASS.

Run: `git diff --check`

Expected: no output.

- [ ] **Step 5: Commit page integration**

```bash
git add gui/src/pages/PluginPage.tsx .github/workflows/ci.yml
git commit -m "feat(gui): integrate lifecycle-aware plugin pages"
```

## Plan A Completion Gate

- Existing manifests render and act as before when `[lifecycle]` is absent.
- Pure tests cover scheduling, concurrency, error envelopes, nested bindings, conditions, dynamic options, and range commit deduplication.
- Rust manifest tests, `npm test`, `npm run lint`, `npm run build`, and `git diff --check` pass or have a reported environmental blocker.
- No ASUS plugin, packaging default, daemon IPC, or plugin ABI change is introduced by this plan.
