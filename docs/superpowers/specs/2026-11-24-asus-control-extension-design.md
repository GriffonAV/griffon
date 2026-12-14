# ASUS Control extension design

> Revalidated against Griffon `0d5cd7e` and upstream `asusctl` on 2026-12-14.

## Intent

Create an optional Griffon extension that presents ASUS laptop controls as a modern
hardware cockpit inside Griffon's existing desktop shell. The extension must reuse
the installed `asusd` service as the hardware authority instead of reimplementing
hardware access or embedding ROG Control Center.

The motivation is primarily user experience: ROG Control Center exposes useful
features, but its current frontend feels visually dated. The Griffon extension
should keep Griffon's navigation, typography, purple accent, cards, tabs, light and
dark themes, and extension lifecycle while offering a clearer system-control page.

The working display name is **ASUS Control**. It must not use ASUS or ROG logos, and
the final name and branding remain subject to maintainer review.

## Verified upstream baseline

- Version 1 supports `asusd >= 6.3.8, < 6.6.0`. The required
  `xyz.ljones.Platform` and `xyz.ljones.AsusArmoury` signatures were checked in
  upstream source at 6.3.8 and 6.5.0. Versions outside that range are reported as
  incompatible rather than used speculatively.
- The local `asusctl` binary is version 6.3.8. Access to the live system bus was
  blocked in the development sandbox, so real-hardware behavior remains a separate
  smoke test rather than evidence for the implementation plan.
- In this upstream range, ROG Control Center obtains temperatures, CPU/GPU usage,
  battery telemetry, and fan RPM through direct `rog_platform` system reads, not
  through the `asusd` D-Bus API. Version 1 therefore omits those live metrics. It
  must not bypass `asusd` to reproduce them.

## Selected user experience

The selected visual direction is **Cockpit matériel**:

- the normal Griffon title bar and sidebar remain unchanged;
- ASUS Control appears as an ordinary Griffon extension;
- the page leads with the active platform profile, daemon connection, and charge
  limit state;
- compact summary cards show supported D-Bus state such as daemon connection,
  active profile, and charge limit;
- quick controls provide the common system settings;
- advanced controls are grouped below the overview rather than placed in a second
  ROG-style sidebar;
- controls and System fields that the current machine does not support are omitted, not
  rendered as permanently disabled placeholders.

Version 1 contains only the System page. Future tabs must not be displayed as empty
placeholders. Fan Curves, Lighting/Aura/Slash/AniMe, and GPU configuration become
tabs only when their corresponding modules are implemented.

## Goals

- Read supported state and capabilities from an already installed `asusd` over the
  system D-Bus.
- Provide a responsive Griffon-native System cockpit with truthful loading,
  unavailable, stale, error, and ready states.
- Support, when exposed by the detected `asusd` interfaces:
  - active and available platform profiles;
  - selecting a platform profile;
  - the charge-control limit;
  - changing the charge-control limit within the documented `20..=100` bounds;
  - supported boolean Armoury attributes such as panel overdrive or POST sound;
  - future live values only if a supported `asusd` D-Bus interface exposes them;
    the verified 6.3.8 through 6.5.0 baseline exposes none of the ROG Control
    Center telemetry values.
- Load one authoritative snapshot when the page opens.
- Keep supported System state fresh with a bounded two-second frontend update
  cadence while the ASUS Control page and browser document are visible.
- Reconcile every successful write with an authoritative backend value rather than
  leaving an optimistic value on screen.
- Build shared client, capability, state, polling, and UI primitives so later
  System-adjacent modules can be added without rewriting version 1.
- Remain useful when `asusd` is missing or incompatible by explaining the state and
  offering a manual retry, without installing or configuring external software.

## Non-goals for version 1

- Bundling, installing, enabling, upgrading, or configuring `asusd` or `asusctl`.
- Copying or embedding ROG Control Center's Slint frontend or upstream graphical
  assets.
- Calling the `asusctl` CLI for normal operation.
- Reading or writing hardware sysfs, efivars, device nodes, or firmware interfaces
  directly.
- Fan-curve editing, lighting control, GPU-mode changes, tray integration,
  notifications, or background monitoring when the page is not visible.
- Extending the Griffon plugin ABI with unsolicited plugin-to-GUI events in version
  1.
- Claiming support for metrics or controls that are not exposed by the detected
  service and hardware.

## Anti-goals

- A nested application that looks like ROG Control Center inside Griffon.
- A monolithic ASUS-specific React component containing transport, state,
  scheduling, rendering, and every future feature.
- Fast polling for visual effect, separate periodic requests per metric, overlapping
  requests, or continued polling on another route or while the window is hidden.
- Accepting arbitrary D-Bus interface, property, method, or shell-command names from
  the manifest or frontend.
- Treating Griffon's runner process as a security sandbox. In an installed build the
  runner inherits the root daemon's authority.

## Approaches considered

### Backend integration

1. **Wrap `asusctl` commands.** This is the fastest prototype, but it adds process
   creation, text/JSON parsing, command-version coupling, and weaker error and signal
   handling. It is rejected for production.
2. **Talk directly to `asusd` over D-Bus.** This is selected. It uses the authority
   and validation boundary already provided by `asusd`, supports capability
   discovery, and avoids shell execution.
3. **Reimplement hardware access in the Griffon plugin.** This duplicates upstream
   safety work and is especially risky because installed Griffon plugins run with
   the daemon's privileges. It is rejected.

The real backend will use `zbus` with a small, explicit adapter for the interfaces
needed by version 1. It will not take a source dependency on the upstream GUI and
will not expose a generic D-Bus passthrough. Exact method/property mappings must be
verified against the supported upstream `asusd` release during implementation.

### Interface layout

1. **Griffon native cards.** Familiar and simple, but less expressive for a hardware
   control surface.
2. **Dense settings panel.** Efficient for many controls, but visually close to the
   frontend the feature is intended to improve.
3. **Hardware cockpit.** Selected. It combines a strong active-profile summary,
   supported System state, quick controls, and grouped advanced settings while
   preserving Griffon's shell.

### Refresh behavior

1. **Snapshot/manual refresh only.** Lowest resource use, but values become stale
   while the page stays open.
2. **Continuous polling.** Simple, but wasteful if every value is queried separately
   or the page is hidden.
3. **Hybrid refresh.** Selected. D-Bus signals update a plugin-side cache when
   available; a single bounded poll returns the aggregate current state and
   reconciles non-signalled fields when required. Polling runs only while the page
   is active and visible, with a manual retry as fallback. The signal subscription
   is also scoped to an active visible-page session; it is not a permanent
   background monitor.

## Architecture

### Source and distribution

The initial source lives at `plugins/griffon_asus_control/` so it can use the Griffon
SDK, workspace checks, and plugin contract test. It is an optional extension rather
than an implicit external-software installer. Development tooling may copy it to the
repository plugin directory, while production packaging as a default Griffon plugin
requires a separate maintainer decision. A normal plugin archive remains the
intended distribution path.

Neither the Griffon package nor the extension archive declares ownership of the
`asusd` installation. Missing-dependency guidance may point users to the upstream
project or their distribution, but must not run privileged installation commands.

### Module boundaries

```text
griffon_asus_control
├── api                 Plugin SDK handlers and versioned DTOs
├── backend
│   ├── mod             AsusdBackend trait
│   ├── dbus            Explicit zbus implementation
│   └── fake            Deterministic test backend
├── capabilities        Interface/property discovery and normalization
├── cache               Signal-updated shared state and timestamps
├── modules
│   └── system          Version 1 reads, validation, and writes
└── error               Structured availability and operation failures
```

Future `fans`, `lighting`, and `gpu` modules use the same backend, capability registry,
cache, DTO envelope, and error model. They must not reach around `AsusdBackend` to
execute commands or access hardware directly.

### Backend trait

`AsusdBackend` separates business logic from the real system bus and supports safe
tests without ASUS hardware. Its version 1 responsibilities are:

- probe service availability, daemon version, exported object paths, interfaces,
  and supported properties;
- return a normalized full System snapshot;
- subscribe to supported D-Bus change signals and update the shared cache only
  while a visible-page session is active;
- perform explicit, typed writes for the supported System controls;
- return typed errors that distinguish missing service, incompatible interface,
  unavailable hardware capability, invalid input, permission denial, timeout, and
  backend failure.

The backend must use explicit allowlists and typed conversions. A feature identifier
sent by the GUI is valid only if it was returned in the current capability set and
its type/range matches the discovered metadata.

### Plugin API

The plugin exposes a small request/response API through `PluginRouter`:

- `bootstrap {}` returns compatibility, capabilities, the initial System state,
  and a server timestamp in one response, and starts the bounded signal
  subscription when the service is ready;
- `deactivate {}` stops the signal subscription and clears the active-session lease;
- `poll {}` returns the current cached state plus freshness timestamps, while
  renewing the active-session lease;
- `set_platform_profile { profile }` validates against the discovered profile list,
  writes it, then returns the authoritative profile state;
- `set_charge_limit { percent }` validates against `20..=100`, writes it, then
  returns the authoritative charge-limit state;
- `set_boolean_attribute { id, enabled }` accepts only boolean attributes present in
  the current capability registry and returns the authoritative attribute value.

All DTOs include a `schema_version` starting at `1`. Availability is data, not a
transport failure:

```text
ready | missing_service | incompatible_service | unsupported_hardware
```

Operation failures use structured error codes and safe user-facing messages. Raw
D-Bus debug details may be logged locally but are not inserted into the page.

A service that exposes at least one safe version 1 System field is `ready`, even if
only a subset of the four planned controls exists. `unsupported_hardware` means no
version 1 System capability is available.

`missing_service`, `incompatible_service`, and `unsupported_hardware` stop automatic
polling. Recovery is an explicit manual retry, which reruns `bootstrap`. This avoids
turning a stable unavailable state into indefinite background work.

### Why version 1 still polls

The current plugin ABI is request/response only: it provides `init` and
`handle_message`, and the runner sends a result only after a daemon call. It has no
unsolicited plugin-event channel. D-Bus signals can therefore keep a plugin-side
cache current, but cannot directly push a React update without a cross-cutting ABI
and IPC change.

Version 1 deliberately avoids that larger change. The visible page polls the cached
aggregate at a two-second cadence. A later Griffon-wide proposal may add push events
for all plugins; the ASUS module boundaries must allow replacing the poll transport
without changing its state DTOs or UI composition.

The frontend calls `deactivate` when the plugin route unmounts or the document becomes
hidden, and calls `bootstrap` again when the visible session resumes. Because an
unmount request is best-effort, the plugin also expires its signal worker if no
`poll` or `bootstrap` renews the lease for ten seconds. A dormant D-Bus connection
may remain allocated in the runner, but it performs no subscription or sampling.

When D-Bus property signals are active, `poll` normally returns the cache and a full
authoritative reconciliation occurs at most every thirty seconds. If the signal
subscription cannot be established, the visible-page poll falls back to one full
System read every two seconds. Successful writes always read back their affected
property immediately, independent of either cadence.

## Griffon manifest and frontend changes

### Lifecycle support

Add optional, generic lifecycle metadata to the parsed manifest and frontend types:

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

The lifecycle executor is part of Griffon's generic plugin page infrastructure, not
ASUS-specific code. It must:

- execute `mount_action` once after the manifest and plugin are ready;
- execute `unmount_action` on route unmount and on transition to a hidden document,
  then execute `mount_action` again when the document becomes visible;
- clamp polling to a minimum interval of one second;
- poll only for the currently mounted plugin route;
- pause when `document.visibilityState` is not `visible`;
- allow only one plugin request for that page at a time;
- skip a tick rather than queue it when another request is active;
- disable every writable control while a command is active, show pending state only
  on the affected control, and do not queue a second user command;
- ignore late results after unmount or plugin change;
- reset the delay after a success and back off after consecutive failures from two
  seconds to five seconds and then fifteen seconds;
- provide a manual refresh action that can retry immediately;
- run an immediate reconciliation poll after a successful write.

When `mount_action` returns a stable unavailable state, the scheduler stops rather
than applying failure backoff. Only manual retry invokes `mount_action` again.
Failure backoff applies after a ready session encounters a transient poll or
transport error.

This change must remain consistent across the Rust manifest parser, TypeScript
manifest types, page/store hooks, and tests. It does not change the shared plugin ABI
or daemon IPC format.

### Reactive manifest controls

The current generic switch/select/input components rely on initial default values,
and nested layout components do not consistently propagate store data. Version 1
requires the generic renderer to support authoritative asynchronous values:

- make `switch`, `select`, and the new `range` element controlled by resolved store
  paths;
- define `bind` as a store path, not only a top-level key;
- allow `select` and `segmented_select` options to come from an `options_from`
  store path so capability-discovered profile choices are not hard-coded;
- implement existing `visible_if` and `disabled_if` as truthy store-path checks;
- render `card.children` and propagate `store` and `onAction` through cards, rows,
  columns, groups, and tabs;
- preserve the current manifest action model for user changes;
- display a pending state for the control whose write is in flight and disable all
  writable controls until that single command finishes;
- never retain an optimistic value after a failed write.

Add two reusable visual primitives rather than one ASUS-only page component:

- `range`: label, description, min, max, step, unit, bound value, action, disabled;
- `segmented_select`: label, options, bound value, action, disabled.

The cockpit overview is composed from the existing text, badge, card, row, column,
switch, and select primitives plus these additions. Unsupported controls use
`visible_if`. Metric cards use text templates bound to snapshot paths and are omitted
when their capability path is false.

### Page states

The page must visibly distinguish:

- **loading:** bootstrap is pending;
- **ready:** state is current and commands are enabled according to capabilities;
- **stale:** last successful data remains visible with its timestamp while polling
  backs off;
- **missing service:** `asusd` was not found, with retry and external-installation
  guidance only;
- **incompatible service:** the detected version/interfaces do not satisfy the
  adapter, including the detected and supported versions;
- **unsupported hardware:** the daemon is reachable but exposes no version 1 System
  capability;
- **operation error:** the affected control returns to its authoritative value and
  an understandable error is shown without hiding unrelated System state.

## Performance behavior

- Bootstrap is one aggregate plugin request.
- Polling is one aggregate request every two seconds, never one request per card.
- Slow/static capability data is cached and is not rediscovered on every poll.
- Signal-driven cache changes and authoritative reconciliation share the same
  response.
- No polling occurs when the user leaves ASUS Control or hides/minimizes the
  document.
- No D-Bus signal subscription or reconciliation worker remains active after
  deactivation; the ten-second lease is the fallback for a missed unmount call.
- Requests never overlap; slow responses reduce effective frequency instead of
  building a queue.
- React state is replaced only after a complete valid response. Components receive
  narrow bound values so unrelated controls can be memoized if measurement shows a
  need.
- The page uses restrained transitions only; state updates do not animate the whole
  layout.

The two-second interval is a product default, not a performance claim. Verification
must record request cadence and check that no calls continue after navigation or
visibility loss.

## Security and trust boundaries

- The plugin runner is process-separated but not sandboxed. Installed execution
  inherits the root Griffon daemon's privileges.
- The extension talks only to the expected system-bus service and explicitly known
  interfaces. It never executes `asusctl`, a shell, or arbitrary external commands.
- All profile names, feature identifiers, values, and ranges are validated again in
  Rust before a D-Bus write.
- Capability data and D-Bus responses are treated as untrusted input. Unknown enums,
  malformed values, excessive collections, and impossible ranges are rejected or
  omitted with a structured error.
- Frontend visibility/disabled state is never an authorization boundary.
- Missing permissions and partial failures remain distinct from success. A command
  is successful only after the authoritative value is read back.
- Logs must not include unrelated D-Bus payloads, personal file data, or secrets.

## Compatibility

- Version 1 supports `asusd >= 6.3.8, < 6.6.0`, verified against upstream 6.3.8
  and 6.5.0 proxy definitions. A later range expansion requires the same source and
  fake-backend contract review.
- Service and interface discovery happens at runtime. Hardware-specific controls are
  driven by capabilities, not laptop-model name tables in the GUI.
- Unknown newer attributes are ignored until the adapter understands their type and
  validation rules.
- A compatibility mismatch does not crash the runner or make other Griffon plugins
  unavailable.
- The extension remains visible with a clear unavailable state when installed on a
  non-ASUS or unsupported system; it does not attempt hardware probing outside
  `asusd`.

## Testing and verification

### Rust extension tests

- Fake-backend bootstrap for ready, missing, incompatible, and unsupported states.
- Capability normalization with unknown/malformed interfaces and values.
- Profile, charge-limit, and boolean-attribute allowlist/range validation.
- Read-after-write success, permission denial, backend failure, and partial readback
  failure.
- Cache timestamps, signal updates, active-session lease expiry, deactivation,
  stale state, and aggregate reconciliation.
- Serialization snapshots for every schema-version-1 response.

### Frontend tests

- Manifest parsing and normalization for lifecycle metadata.
- Poll scheduler: mount/deactivate calls, two-second cadence, no overlap,
  visibility/route pause, unmount cancellation, stable-unavailable stop, failure
  backoff, recovery, and manual retry.
- Command coordination: all writes disabled during one active write, no queued
  second command, skipped poll tick, and post-write reconciliation.
- Controlled switch/select/range reconciliation on success and failure.
- Store propagation through nested cards, rows, columns, groups, and tabs.
- Capability-based omission and each page availability state.

Prefer pure scheduler/store tests that work with the repository's existing Node test
setup. Do not add a browser-test dependency solely for this extension unless the
component behavior cannot be covered otherwise.

### Focused commands

From the repository root, the expected minimum checks after implementation are:

```text
cargo fmt --all --check
cargo test --locked -p griffon_asus_control --all-targets
cargo test --locked -p plugin_host --test plugin_contract
cargo test --locked -p plugin_sdk
```

From `gui/`:

```text
npm test
npm run lint
npm run build
```

Run `git diff --check` and inspect `git status --short` before handoff. Hardware and
system-bus smoke testing is optional and must be explicitly authorized on a supported
ASUS test machine; CI and ordinary development checks use the fake backend and must
not change real power, fan, firmware, battery, or GPU settings.

## Documentation and packaging impact

- Add the plugin crate and manifest, workspace membership, development copy recipe,
  and plugin contract coverage.
- Document the external `asusd` dependency, supported interface/version range,
  unavailable states, and the fact that Griffon does not install or configure it.
- Document every exposed plugin function and schema.
- If maintainers later choose to ship the extension by default, update packaging and
  the architecture/path documentation in the same change; that decision is outside
  version 1 implementation scope.
- Record upstream licensing and trademark attribution where required without copying
  ROG graphical assets.

## Definition of done

Version 1 is complete when an installed or development Griffon GUI can open ASUS
Control, detect a fake or real compatible `asusd`, render only supported System
state and controls in the selected cockpit layout, perform validated writes with
authoritative readback, and stop all polling when the page is no longer active or
visible. Missing, incompatible, unsupported, stale, permission-denied, and partial
failure states must be truthful and bounded. Focused Rust, contract, frontend, lint,
build, formatting, and diff checks must pass or be reported as blocked with the
remaining unverified behavior.

## Builder calls left intentionally open

- Exact copy for missing-dependency guidance and operation errors.
- Whether maintainers later include the optional extension in default distribution.
- Minor responsive spacing, icon choices from Griffon's existing icon set, and
  component-level memoization based on measured need.
