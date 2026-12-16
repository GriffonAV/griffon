# ASUS Control System Plugin Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the optional ASUS Control version-1 System extension on top of Griffon's generic lifecycle/reactive UI infrastructure.

**Architecture:** A Rust `cdylib` speaks only to the installed `asusd` system-bus service through explicit `zbus` proxies. It normalizes runtime capabilities into a versioned response cached by one visible-page session, while a manifest composes the Griffon-native cockpit from generic controls created by the prerequisite plan.

**Tech Stack:** Rust 1.95, Griffon Plugin SDK, Serde, zbus 5.17, async-io, futures-util, semver, TOML manifests, React manifest renderer.

**Spec:** `docs/superpowers/specs/2026-11-24-asus-control-extension-design.md`

**Prerequisite plan:** `docs/superpowers/plans/2026-12-14-plugin-lifecycle-reactive-controls.md`

## Global Constraints

- `asusd` and `asusctl` remain external dependencies; Griffon must not install, enable, upgrade, configure, or invoke them.
- Use only service `xyz.ljones.Asusd`, path namespace `/xyz/ljones`, and explicit interfaces `xyz.ljones.Platform`, `xyz.ljones.AsusArmoury`, and standard D-Bus discovery/signals.
- Never execute `asusctl`, a shell, or direct sysfs/firmware/device access.
- Support `asusd >= 6.3.8, < 6.6.0`; report other or malformed versions as `incompatible_service`.
- Version 1 contains only the System module: platform profile, charge limit, `panel_overdrive`, and `boot_sound` when discovered.
- Do not expose temperature, CPU/GPU usage, battery telemetry, fan RPM, GPU modes, fan curves, or lighting in version 1.
- D-Bus method timeout is 2 seconds; frontend poll cadence is 2 seconds; active-session lease is 10 seconds; signal-mode full reconciliation is at most every 30 seconds.
- Use one bounded signal worker per active page session and a maximum signal queue of 64 messages.
- Every write validates the current capability registry and reads back the authoritative property before reporting success.
- Do not copy upstream Rust or Slint implementation code or graphical assets. Locally define the narrow public D-Bus protocol and document upstream MPL-2.0 references.
- The plugin is optional: add a development install recipe and plugin contract coverage, but do not add it to default OS packages or release ZIP lists.
- CI uses a fake backend only. A real system-bus/hardware smoke test requires explicit authorization on a supported ASUS machine.

## Review Focus

1. `asusd` disappears or restarts during a visible session: Task 4 tests transition to a bounded unavailable/stale state and worker shutdown.
2. D-Bus returns an unknown profile number, malformed value, or unexpected Armoury object: Task 3 tests omission/rejection without unsafe fallback.
3. A write succeeds but readback differs or fails: Task 5 tests that only the readback becomes state and partial success is not claimed.
4. Property signal setup fails or signals are invalidated: Task 4 tests two-second authoritative polling fallback and thirty-second reconciliation.
5. Version values hit malformed, lower-bound, and upper-bound cases: Task 3 tests `6.3.8`, `6.5.x`, `6.3.7`, `6.6.0`, and non-semver strings.

---

## File Structure

- `plugins/griffon_asus_control/Cargo.toml`: optional `cdylib`/`rlib` crate and narrow dependencies.
- `plugins/griffon_asus_control/src/api.rs`: schema-version-1 DTOs, availability flags, capabilities, state, and handler arguments.
- `plugins/griffon_asus_control/src/backend/mod.rs`: backend contract, normalized probe/state, signal-source contract, and typed errors.
- `plugins/griffon_asus_control/src/backend/dbus.rs`: explicit zbus proxies, version/capability discovery, dynamic Armoury paths, signal parsing, and error mapping.
- `plugins/griffon_asus_control/src/backend/fake.rs`: deterministic fake state, errors, signals, and call counters for unit tests.
- `plugins/griffon_asus_control/src/cache.rs`: authoritative cached snapshot and freshness metadata.
- `plugins/griffon_asus_control/src/session.rs`: visible-page lease, signal worker generation, fallback mode, and reconciliation cadence.
- `plugins/griffon_asus_control/src/system.rs`: bootstrap/poll/deactivate and validated System writes with readback.
- `plugins/griffon_asus_control/src/lib.rs`: static production service, PluginRouter handlers, export metadata, and safe error conversion.
- `plugins/griffon_asus_control/tests/fixtures/schema-v1-ready.json`: intentionally versioned response contract fixture.
- `plugins/griffon_asus_control/libgriffon_asus_control.toml`: System cockpit and lifecycle/actions.
- `plugins/griffon_asus_control/README.md`: dependency, compatibility, functions, limitations, and safe development workflow.
- Workspace, SDK, contract test, `justfile`, and root README: integration without default packaging.

### Task 1: Public structured Plugin SDK errors

**Files:**
- Modify: `shared/plugin_sdk/src/lib.rs`
- Create: `shared/plugin_sdk/tests/public_error.rs`

**Interfaces:**
- Produces public `plugin_sdk::PluginError::new(code, message)` for the ASUS handlers and other plugins.
- Does not change the plugin ABI, wire framing, runner result envelope, or existing `String` error conversion.

- [ ] **Step 1: Add a failing public-API test for a custom plugin error code**

In the integration test, import `plugin_sdk::{PluginError, PluginRouter}` and
register a handler returning `PluginError::new(1102, "permission denied".to_string())`.
Assert `call_json` returns code `1102`, and `handle_raw` serializes exactly `{ "ok":
false, "code": 1102, "message": "permission denied" }` semantically.

- [ ] **Step 2: Run the focused SDK test and verify failure**

Run: `cargo test --locked -p plugin_sdk --test public_error -- --nocapture`

Expected: FAIL because `PluginError` is private to the SDK crate.

- [ ] **Step 3: Export the existing error type**

Keep the module private and add a public re-export so callers can use
`plugin_sdk::PluginError`. Preserve its existing constructor and
`From<String>`/`From<&str>` behavior; this is an API visibility change, not a wire
or error-format change.

- [ ] **Step 4: Run all SDK tests**

Run: `cargo test --locked -p plugin_sdk`

Expected: PASS with no response-shape changes for existing handlers.

- [ ] **Step 5: Commit the SDK API addition**

```bash
git add shared/plugin_sdk/src/lib.rs shared/plugin_sdk/tests/public_error.rs
git commit -m "feat(plugin-sdk): expose structured plugin errors"
```

### Task 2: ASUS domain, DTO, backend contract, and fake

**Files:**
- Modify: `Cargo.toml`
- Modify: `Cargo.lock`
- Create: `plugins/griffon_asus_control/Cargo.toml`
- Create: `plugins/griffon_asus_control/src/lib.rs`
- Create: `plugins/griffon_asus_control/src/api.rs`
- Create: `plugins/griffon_asus_control/src/backend/mod.rs`
- Create: `plugins/griffon_asus_control/src/backend/fake.rs`

**Interfaces:**
- Produces `SCHEMA_VERSION = 1`, `SUPPORTED_ASUSD = ">=6.3.8, <6.6.0"`, DTOs, `PlatformProfile`, `BooleanAttributeId`, `AsusdBackend`, `SignalSource`, and `FakeAsusdBackend`.
- Later tasks consume these exact domain names instead of raw D-Bus strings/numbers.

- [ ] **Step 1: Add the crate and failing DTO/backend unit tests**

Add the workspace member and a crate with `crate-type = ["cdylib", "rlib"]`. Tests must assert:

- profile wire names and D-Bus values: balanced `0`, performance `1`, quiet `2`, low-power `3`, custom `4`;
- `AvailabilityFlags` has exactly one true flag for each availability;
- schema JSON uses snake_case and includes `schema_version: 1`;
- unknown boolean IDs fail rather than becoming arbitrary D-Bus paths;
- the fake records reads/writes without touching the system bus.

- [ ] **Step 2: Run the new crate tests and verify failure**

Run: `cargo test --locked -p griffon_asus_control --all-targets`

Expected: FAIL because the DTO and backend modules are not implemented.

- [ ] **Step 3: Define the versioned response envelope**

Implement:

```rust
pub struct AsusResponse {
    pub schema_version: u8,
    pub availability: Availability,
    pub availability_flags: AvailabilityFlags,
    pub service: ServiceInfo,
    pub modules: Modules,
    pub freshness: Freshness,
}

pub struct Modules {
    pub system: Option<SystemModule>,
}

pub struct SystemModule {
    pub capabilities: SystemCapabilities,
    pub state: SystemState,
}
```

`SystemCapabilities` contains `has_platform_profile`, `platform_profiles: Vec<SelectOption>`, `has_charge_limit`, `has_panel_overdrive`, and `has_boot_sound`. `SystemState` contains matching optional authoritative values. `ServiceInfo` contains detected/supported versions and a safe status message.

- [ ] **Step 4: Define the backend boundary**

Implement synchronous reads/writes plus a backend-owned signal loop:

```rust
pub trait AsusdBackend: Send + Sync + 'static {
    fn probe(&self) -> Result<DetectedSystem, BackendError>;
    fn read_system(&self, capabilities: &SystemCapabilities) -> Result<SystemState, BackendError>;
    fn set_platform_profile(&self, value: PlatformProfile) -> Result<(), BackendError>;
    fn set_charge_limit(&self, value: u8) -> Result<(), BackendError>;
    fn set_boolean_attribute(&self, id: BooleanAttributeId, enabled: bool) -> Result<(), BackendError>;
    fn signal_source(&self, capabilities: &SystemCapabilities) -> Result<Box<dyn SignalSource>, BackendError>;
}

pub trait SignalSource: Send {
    fn run(
        self: Box<Self>,
        keep_running: SignalKeepRunning,
        publish: SignalPublisher,
    ) -> Result<(), BackendError>;
}

pub type SignalKeepRunning = Arc<dyn Fn() -> bool + Send + Sync>;
pub type SignalPublisher = Arc<dyn Fn(SignalUpdate) + Send + Sync>;

pub enum SignalUpdate {
    PlatformProfile(PlatformProfile),
    ChargeLimit(u8),
    BooleanAttribute { id: BooleanAttributeId, enabled: bool },
    Dirty,
    ServiceUnavailable,
}
```

Use typed `BackendErrorKind` values for missing service, incompatible service, permission denial, timeout, malformed response, unsupported capability, and generic backend failure.

- [ ] **Step 5: Implement the deterministic fake backend**

Store fake detected state, queued errors, signal availability, signal updates, and call counts behind `Arc<Mutex<_>>`. Provide test-only setters; never make production code conditional on an ASUS host.

- [ ] **Step 6: Run crate tests and formatting**

Run: `cargo fmt --all --check`

Expected: PASS.

Run: `cargo test --locked -p griffon_asus_control --all-targets`

Expected: PASS.

- [ ] **Step 7: Commit the domain boundary**

```bash
git add Cargo.toml Cargo.lock plugins/griffon_asus_control/Cargo.toml plugins/griffon_asus_control/src
git commit -m "feat(asus-control): define system plugin contract"
```

### Task 3: Narrow zbus backend and capability discovery

**Files:**
- Create: `plugins/griffon_asus_control/src/backend/dbus.rs`
- Modify: `plugins/griffon_asus_control/src/backend/mod.rs`
- Modify: `plugins/griffon_asus_control/src/lib.rs`
- Modify: `Cargo.toml`
- Modify: `Cargo.lock`

**Interfaces:**
- Consumes: Task 2 normalized backend contract.
- Produces `DbusAsusdBackend` with a 2-second system-bus method timeout and no public generic D-Bus passthrough.

- [ ] **Step 1: Add failing pure D-Bus normalization tests**

Test version boundaries (`6.3.7`, `6.3.8`, `6.5.0`, `6.5.99`, `6.6.0`, malformed), profile values `0..4` and unknown `5`, platform supported-property names, Armoury object-path filtering, boolean `current_value` acceptance only for `0/1`, and safe mapping of service-unknown/permission/timeout errors.

- [ ] **Step 2: Run the backend tests and verify failure**

Run: `cargo test --locked -p griffon_asus_control backend::dbus::tests -- --nocapture`

Expected: FAIL because the D-Bus adapter does not exist.

- [ ] **Step 3: Add locked dependencies intentionally**

Add workspace dependencies `zbus = "5.17.0"` and `semver = "1.0.28"`, then use them from the plugin crate. Regenerate `Cargo.lock` only through Cargo as part of this intentional dependency change.

- [ ] **Step 4: Define explicit local proxies**

Define a `Platform` proxy for destination `xyz.ljones.Asusd`, path `/xyz/ljones`, interface `xyz.ljones.Platform`, with only `Version`, `SupportedProperties`, `PlatformProfileChoices`, `PlatformProfile`, and `ChargeControlEndThreshold` getters/setters. Encode profiles as `u32`. Define an `AsusArmoury` proxy with only `Name`, `AvailableAttrs`, `CurrentValue`, `MinValue`, `MaxValue`, `PossibleValues`, and `ScalarIncrement`, using a runtime object path.

- [ ] **Step 5: Implement capability discovery and normalized reads**

Use the standard ObjectManager at `/` and filter its results to the `/xyz/ljones`
namespace to find `xyz.ljones.AsusArmoury` objects. Accept only upstream names
`PanelOverdrive` and `BootSound`, normalize them to the internal IDs
`panel_overdrive` and `boot_sound`, and retain their discovered paths privately. Do
not construct a path from a frontend ID. A malformed feature is omitted; if nothing
remains, return unsupported hardware.

- [ ] **Step 6: Implement write/error mapping helpers**

Validate the version before any feature use. Map `ServiceUnknown`/`NameHasNoOwner` to missing service, timed-out I/O to timeout, access-denied names to permission denial, and never expose raw bus payloads in the user message.

- [ ] **Step 7: Run focused backend tests and Clippy**

Run: `cargo test --locked -p griffon_asus_control backend::dbus::tests -- --nocapture`

Expected: PASS without opening the real system bus.

Run: `cargo clippy --locked -p griffon_asus_control --all-targets -- -D warnings`

Expected: PASS.

- [ ] **Step 8: Commit the D-Bus adapter**

```bash
git add Cargo.toml Cargo.lock plugins/griffon_asus_control/Cargo.toml plugins/griffon_asus_control/src/backend plugins/griffon_asus_control/src/lib.rs
git commit -m "feat(asus-control): discover asusd system capabilities"
```

### Task 4: Cache, signal worker, session lease, and polling fallback

**Files:**
- Create: `plugins/griffon_asus_control/src/cache.rs`
- Create: `plugins/griffon_asus_control/src/session.rs`
- Modify: `plugins/griffon_asus_control/src/backend/dbus.rs`
- Modify: `plugins/griffon_asus_control/src/backend/fake.rs`
- Modify: `plugins/griffon_asus_control/src/lib.rs`
- Modify: `plugins/griffon_asus_control/Cargo.toml`
- Modify: `Cargo.lock`

**Interfaces:**
- Consumes: Task 2 `SignalSource` and Task 3 discovery/read APIs.
- Produces `SystemCache`, `SessionLease`, `SessionMode::{Signals, PollingFallback}`, and session methods used by Task 5.

- [ ] **Step 1: Add failing fake-clock session tests**

Cover bootstrap cache population, one worker per active generation, signal updates, poll lease renewal, ten-second lease expiry, explicit deactivation, old-generation signal rejection, 30-second signal-mode reconciliation, two-second fallback authoritative reads, service disappearance, and fallback when signal setup fails. Use an injected monotonic/unix clock; never sleep ten seconds.

- [ ] **Step 2: Run session tests and verify failure**

Run: `cargo test --locked -p griffon_asus_control session::tests -- --nocapture`

Expected: FAIL because cache/session types do not exist.

- [ ] **Step 3: Implement cache and clock boundaries**

`SystemCache` stores the last complete `SystemModule`, availability/service metadata,
monotonic update time, unix timestamp, session generation, and reconciliation due
time. Only replace it with a complete validated state; a failed refresh preserves
the last state. Define and inject the exact clock boundary used by the session and
Task 5 service:

```rust
pub trait Clock: Send + Sync + 'static {
    fn monotonic_ms(&self) -> u64;
    fn unix_ms(&self) -> u64;
}
```

Provide `SystemClock` for production and a manually advanced fake in tests.

- [ ] **Step 4: Implement bounded session control**

`bootstrap` starts a generation and ten-second lease only for `ready`. `poll` renews it. `deactivate` invalidates the generation and signals stop without an unbounded thread join. The worker's keep-running predicate checks stop/generation/lease at least every 250 ms.

- [ ] **Step 5: Implement the single D-Bus signal source**

Add direct dependencies `async-io = "2.6.0"` and `futures-util = "0.3.32"`. In
one worker thread, create two filtered `zbus::MessageStream`s on the same connection:
one for `org.freedesktop.DBus.Properties.PropertiesChanged` in the `/xyz/ljones`
path namespace and one for `org.freedesktop.DBus.NameOwnerChanged` restricted to
`xyz.ljones.Asusd`. Give each stream a queue of 32 messages and merge them with
`futures_util::stream::select`, keeping the total bounded at 64. Parse only the
discovered Platform/Armoury paths and properties. Select the merged message stream
against an `async_io::Timer` tick no slower than 250 ms so the keep-running/lease
predicate is checked even when the bus is quiet. Mark invalidated or malformed
values dirty for reconciliation instead of guessing; publish `ServiceUnavailable`
and stop the generation when the owner disappears.

- [ ] **Step 6: Implement polling modes**

In `Signals`, return cached state at the frontend cadence and perform a full read when 30 seconds elapsed or the cache is dirty. In `PollingFallback`, perform one full System read on every poll. A backend failure returns a structured plugin error so the frontend keeps the last value and backs off.

- [ ] **Step 7: Run session/backend tests and Clippy**

Run: `cargo test --locked -p griffon_asus_control --all-targets`

Expected: PASS.

Run: `cargo clippy --locked -p griffon_asus_control --all-targets -- -D warnings`

Expected: PASS.

- [ ] **Step 8: Commit cache and session behavior**

```bash
git add Cargo.lock plugins/griffon_asus_control/Cargo.toml plugins/griffon_asus_control/src
git commit -m "feat(asus-control): manage visible-page asusd sessions"
```

### Task 5: System operations, readback, router, and schema fixture

**Files:**
- Create: `plugins/griffon_asus_control/src/system.rs`
- Create: `plugins/griffon_asus_control/tests/fixtures/schema-v1-ready.json`
- Modify: `plugins/griffon_asus_control/src/lib.rs`
- Modify: `plugins/griffon_asus_control/src/api.rs`
- Modify: `plugins/griffon_asus_control/src/backend/fake.rs`

**Interfaces:**
- Consumes: Tasks 1-4 public error, backend, cache, and session interfaces.
- Produces plugin functions `bootstrap`, `poll`, `deactivate`, `set_platform_profile`, `set_charge_limit`, and `set_boolean_attribute`.

- [ ] **Step 1: Add failing service/write tests**

Test ready, missing, incompatible, and unsupported bootstrap responses; partial
capabilities; profile choice allowlisting; charge values `19`, `20`, `100`, `101`;
unknown/unsupported boolean IDs; permission and timeout codes; successful readback;
differing readback; failed readback after write; one active write; and exact schema
fixture equality.

- [ ] **Step 2: Run service tests and verify failure**

Run: `cargo test --locked -p griffon_asus_control system::tests -- --nocapture`

Expected: FAIL because System operations are absent.

- [ ] **Step 3: Implement service methods**

Implement `AsusControlService<B, C>` methods `bootstrap()`, `poll()`, `deactivate()`, `set_platform_profile(SetValueArgs<String>)`, `set_charge_limit(SetValueArgs<u8>)`, and `set_boolean_attribute(SetBooleanArgs { id, checked })`. Charge bounds are exactly `20..=100`; profile values must be in the current capability list.

- [ ] **Step 4: Enforce authoritative readback**

After a backend setter returns, read the affected property. Update and return cache only with that value. A readback failure returns an error and leaves the prior cached value; a differing valid readback is returned truthfully rather than overwritten by the requested value.

- [ ] **Step 5: Register and export the production router**

Use UUID `662d90f3-a5f9-431a-ba14-925dd2149a4d`, display name `ASUS Control`, and a
`OnceLock<AsusControlService<DbusAsusdBackend, SystemClock>>`. Plugin initialization
must only build the service/router; the first `bootstrap` opens D-Bus. Use a
non-blocking write gate: a concurrent second write returns safe code `1104` rather
than waiting or overlapping. Map errors to safe codes `1101` invalid value, `1102`
permission, `1103` timeout, `1104` busy, and `1199` backend failure.

- [ ] **Step 6: Add and lock the schema-v1 fixture**

Create one readable ready response containing profile, charge, panel-overdrive, and boot-sound capabilities/state. Compare parsed JSON values, not whitespace. Any future schema change must update the version or intentionally update this fixture.

- [ ] **Step 7: Run plugin and SDK tests**

Run: `cargo test --locked -p griffon_asus_control --all-targets`

Expected: PASS.

Run: `cargo test --locked -p plugin_sdk`

Expected: PASS.

- [ ] **Step 8: Commit System functions**

```bash
git add plugins/griffon_asus_control/src plugins/griffon_asus_control/tests
git commit -m "feat(asus-control): expose validated system operations"
```

### Task 6: Cockpit manifest, contract coverage, and optional developer install

**Files:**
- Create: `plugins/griffon_asus_control/libgriffon_asus_control.toml`
- Create: `plugins/griffon_asus_control/README.md`
- Modify: `daemon/plugin_host/tests/plugin_contract.rs`
- Modify: `justfile`
- Modify: `README.md`

**Interfaces:**
- Consumes: Plan A lifecycle, bindings, dynamic options, range, segmented select, and Task 5 plugin functions.
- Produces the user-visible version-1 System cockpit without default packaging.

- [ ] **Step 1: Write the manifest store and lifecycle**

Use one `system` tab and:

```toml
[lifecycle]
mount_action = "asus.bootstrap"
unmount_action = "asus.deactivate"
poll_action = "asus.poll"
poll_interval_ms = 2000
pause_when_hidden = true
status_path = "asus.availability"
stop_polling_when = ["missing_service", "incompatible_service", "unsupported_hardware"]
```

Initialize `store.asus.availability = "loading"` plus one boolean availability flag per state. Every lifecycle/write interaction calls the corresponding Task 5 function with `returnType = "json"` and stores successful responses at `asus`; deactivate has no result key.

- [ ] **Step 2: Compose the Griffon-native cockpit**

Build connection/version, active-profile, and charge summary cards; a dynamic
`segmented_select` bound to `asus.modules.system.state.platform_profile` with
`options_from` capabilities; a charge `range` with min `20`, max `100`, step `1`,
unit `%`; optional panel-overdrive and boot-sound switches; and
loading/missing/incompatible/unsupported cards with retry action `asus.bootstrap`.
Give every actionable element a stable unique `id` so pending state identifies only
the initiating control. Use no ASUS/ROG logo and no empty future tabs.

- [ ] **Step 3: Add plugin contract coverage**

Add `griffon_asus_control` and its manifest to `PLUGINS` and `contract_tests!`. The manifest's interaction functions must exactly match `init()` declarations; lifecycle fields remain interaction event names.

- [ ] **Step 4: Add an explicit optional development recipe**

Add `just update-asus-control` that builds this package and copies only its `.so` and TOML into `.config/griffon/`. Do not add it to `update-plugins`, `packaging/nfpm.yaml`, `packaging/build-plugin-zips.sh`, package/release workflows, or default installed plugin lists.

- [ ] **Step 5: Document dependency and limitations**

In the plugin README, document external `asusd`, `>=6.3.8,<6.6.0`, all six functions and schema version, missing-service behavior, no direct hardware/system reads, no live telemetry in V1, and fake-backend CI. Add the optional plugin to the root architecture tree without calling it a bundled/default feature.

- [ ] **Step 6: Run contract and frontend validation**

Run: `cargo test --locked -p griffon_asus_control --all-targets`

Expected: PASS.

Run: `cargo test --locked -p plugin_host --test plugin_contract asus_control_contract -- --nocapture`

Expected: PASS; plugin init and unknown call must not require `asusd`.

Run from `gui/`, separately: `npm test`, `npm run lint`, and `npm run build`.

Expected: PASS.

- [ ] **Step 7: Commit manifest and optional integration**

```bash
git add plugins/griffon_asus_control/libgriffon_asus_control.toml plugins/griffon_asus_control/README.md daemon/plugin_host/tests/plugin_contract.rs justfile README.md
git commit -m "feat(asus-control): add system cockpit manifest"
```

### Task 7: Final focused verification and handoff evidence

**Files:**
- Modify only if a verified check exposes an ASUS-Control regression.

**Interfaces:**
- Verifies the complete request path: manifest -> frontend lifecycle/action -> daemon/runner -> plugin router -> fake backend/DBus adapter boundary -> authoritative response.

- [ ] **Step 1: Run formatting and focused Rust suites**

Run: `cargo fmt --all --check`

Run: `cargo test --locked -p plugin_sdk -p griffon_asus_control --all-targets`

Run: `cargo test --locked -p plugin_host --test plugin_contract`

Expected: all PASS.

- [ ] **Step 2: Run focused Clippy**

Run: `cargo clippy --locked -p plugin_sdk -p griffon_asus_control -p plugin_host --all-targets -- -D warnings`

Expected: PASS.

- [ ] **Step 3: Run complete frontend checks**

Run from `gui/`, separately: `npm test`, `npm run lint`, and `npm run build`.

Expected: PASS.

- [ ] **Step 4: Inspect packaging exclusions and repository hygiene**

Confirm no ASUS-Control entry was added to default package/release lists. Run `git diff --check` and `git status --short`; remove no user files and leave no `.config/griffon`, socket, log, `dist`, or other generated output.

- [ ] **Step 5: Report the remaining hardware gap truthfully**

Record that no real D-Bus write, firmware change, or hardware smoke test ran in ordinary validation. If the user later explicitly authorizes a supported-machine smoke test, test discovery/read-only bootstrap first and request separate confirmation before any setting write.

## Plan B Completion Gate

- The plugin loads without contacting `asusd`, and the page explains missing/incompatible/unsupported states without installing anything.
- On a fake compatible backend, the page renders only discovered System controls, validates each write, and displays authoritative readback.
- Polling/signals stop off-page; lease expiry and fallback modes are covered without real-time sleeps.
- Rust SDK/plugin/contract checks, frontend tests/lint/build, formatting, Clippy, `git diff --check`, and status inspection pass or are reported with exact blockers.
- Default Griffon packaging remains unchanged and real hardware remains untouched unless separately authorized.
