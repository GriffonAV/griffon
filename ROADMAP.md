# Griffon Roadmap

This document gives the direction of the project and the order of the work.
It does not list every task. Tasks live in [GitHub issues](https://github.com/GriffonAV/griffon/issues),
and each item below links to its issue once one exists.

Technical debt is tracked as issues with the
[`tech-debt`](https://github.com/GriffonAV/griffon/issues?q=is%3Aissue+is%3Aopen+label%3Atech-debt)
label, not in this file.

Last reviewed: 2026-12-28

## Release 1.0

**1.0** is the first stable release: the desktop application, the daemon, the CLI, the
Scanner, Cleaner and Nmap plugins, plugin scheduling, and the plugin SDK with the v2
manifest format. The tracks below describe the direction after 1.0.

**Known limitation:** desktop notifications do not appear in installed versions. The
daemon runs as a system service and cannot reach the user's desktop session. They need
to be sent from the user's session instead.

## Current focus

| Track | Goal | Depends on | Status |
| --- | --- | --- | --- |
| [ABI v2](#1-abi-v2) | A typed, versioned contract between the daemon and plugins | Plugin SDK (done) | Next |
| [UI v2](#2-ui-v2) | A GUI driven only by manifests, using generic components | ABI v2 for typed manifests | In progress: the v2 manifest format is available, built-in plugins are not migrated |
| [Sandboxing](#3-sandboxing) | A plugin only gets the rights it declares | ABI v2 (permissions in the manifest) | Planned |
| [Plugin scheduling](#4-plugin-scheduling) | The daemon runs plugin functions on a schedule | ABI v2 for default schedules only | First version done |

**ABI v2 comes first:** the remaining work in the three other tracks needs a typed
manifest to declare components, permissions and default schedules.

**End goal:** someone can write a plugin **outside this repository**, depend
only on the published SDK, declare what it needs, and it loads, runs, renders
and stays confined. CI catches it when that stops being true.

---

## 1. ABI v2

The [plugin SDK](shared/plugin_sdk) already hides the current ABI: plugins
register typed functions, and errors have one shape. Underneath, the
contract is still strings: `init()` returns key/value pairs, calls are
`"fn:<name> <args>"`, and errors are JSON inside a successful reply.

- **Typed contract:** `PluginInfo` (name, UUID, functions, API version) instead
  of key/value strings, and typed requests and responses, with errors returned as
  real errors instead of `ok: true` plus a JSON error body.
- **Versioning:** the daemon checks an explicit API version at load time and
  rejects incompatible plugins with a clear message.
- **The runner fails loudly:** a plugin whose `init()` fails is reported to the
  daemon as failed, instead of starting with an empty name and a nil UUID.
- **Manifest type:** a `Manifest` type (serde) with `validate()`, and a JSON
  Schema generated from it for editors and the GUI. Manifest validation becomes
  part of the contract tests.
- **One source of truth for metadata:** name, UUID and functions are declared once
  (manifest or code), and the contract tests check the other against it. Keep
  only one of `id` / `uuid`.
- **Plugin logs:** the host passes a log callback at `init()`, and the SDK
  installs it as the plugin's `log` backend.
- **Migration:** the change stays inside the SDK, so plugins keep their code and
  are rebuilt against the new SDK version.
- **Proof:** `plugin_template` is built and tested **outside the workspace**,
  depending only on the SDK.

## 2. UI v2

A plugin author describes the UI in a short TOML manifest and the GUI generates it.
The built-in plugins still use the older format, and the renderer still has cases
specific to them (`scanner_*`, `cleaner_*`, `nmap_*`) that a third-party plugin
should not rely on.

**Available now:**

- **v2 manifest format:** `[[tabs]]` with `field`, `call` and `load`, without a store
  or `[[interactions]]`. Results are stored under the function name, and errors show
  under the button that failed. Older manifests keep working unchanged.
- **Generic elements** for inputs, checkbox lists, file and folder paths, and tables
  with row selection and actions.
- **Manifest validation:** mistakes are reported when the plugin page opens.
- **Tests** for the manifest compiler, validation, templates and interaction steps.
- `plugin_template` uses the v2 format, and the
  [plugin documentation](https://griffon-av.vercel.app/docs/category/plugin-development)
  covers it.

**Next:**

- **Rule:** *a first-party plugin can only use what a third-party plugin can use.*
- **Migrate the built-in plugins** (Scanner, Cleaner, Nmap, Docker Helper) to the v2
  format, then delete their specific components.
- **Missing v2 features:** refreshing while a task is running, and a details view.
- **Typed manifests:** TypeScript types generated from the ABI v2 JSON Schema,
  and a CI check that every UI `type` used in a manifest is supported by the
  renderer.
- **Renderer tests:** one manifest goes in, the expected components come out.
- **Product:** a dashboard (daemon status, scheduled jobs, recent results) and
  plugin management (permissions, updates).
- **Reliable plugin state** in the GUI: stale busy states, endless loading and
  duplicate plugins ([#274](https://github.com/GriffonAV/griffon/issues/274)), and an
  up-to-date list after a plugin restarts
  ([#234](https://github.com/GriffonAV/griffon/issues/234)).
- **Manifests served by the daemon:** the daemon reads each manifest when it loads
  the plugin, checks it against what `init()` declares (UUID, functions), and sends
  it to the GUI over IPC. The GUI then shows only plugins that really loaded, and a
  mismatched manifest is reported instead of failing when a button is clicked.
- **Later, UI defined in Rust through the SDK:** typed builders produce the same
  UI tree the renderer already understands, and UI events are sent to the
  plugin, which owns its state and returns the updated state. This replaces
  hand-written TOML.
- **Plugin web UIs in an iframe were tried and set aside:** they would run
  third-party JavaScript inside the GUI, which has no Content Security Policy
  today (`csp: null` in `gui/src-tauri/tauri.conf.json`), the installer would
  need to accept web assets, and each plugin would look different from the rest
  of the app. Related: [#239](https://github.com/GriffonAV/griffon/issues/239).

## 3. Sandboxing

Each plugin already runs in its own `griffon-daemon-runner` process, so a crash
doesn't take down the daemon. But the daemon runs as `root`
(`packaging/griffon-daemon.service`), and the runners inherit all of its rights.
A buggy or malicious plugin has full control of the machine.

- **Permissions in the manifest:** each plugin declares what it needs (paths it
  reads and writes, network access, external programs such as `nmap` or
  `docker`, specific capabilities). Installation shows them to the user.
- **Least privilege per runner:**
  - drop to an unprivileged user unless the plugin declares that it needs root, and
    keep only the capabilities it declared;
  - restrict the filesystem with Landlock, based on the declared paths;
  - restrict syscalls with a seccomp filter;
  - set `no_new_privs`, and resource limits (memory, CPU, open files).
- **Harden the daemon itself** with systemd options: `ProtectSystem`,
  `ProtectHome`, `PrivateTmp`, `NoNewPrivileges`, `CapabilityBoundingSet`, ...
- **Plugin integrity:** checksums, then signatures, checked at install and at load.
- **Tests:** a test plugin tries forbidden actions, and the runner must block
  every one of them.

## 4. Plugin scheduling

The daemon runs plugin functions on a schedule, managed from the Scheduler page.

**Available now:**

- **Jobs:** a plugin function plus its arguments, run on chosen weekdays at a given
  time, or every few minutes or hours. Jobs can be edited, paused and deleted.
- **Persistence:** jobs survive restarts. A run missed while the daemon was stopped is
  recorded as skipped, and the job waits for its next time.
- **No overlap:** a job is skipped if its previous run is still going.
- **Results:** the latest result of each job is shown in the GUI.

**Next:**

- **Limits:** a global concurrency limit and a timeout per call.
- **Notifications:** tell the user when a run finishes or fails, in installed versions
  too (see the known limitation above).
- **History:** keep more than the latest run of each job.
- **CLI:** list and manage jobs from `griffon-cli`.
- **Missed runs:** an optional catch-up policy per job.
- **Defaults:** plugins can declare default schedules in their manifest.

---

## Later (exploratory)

Larger items need a short design note before any work starts.

- **CLI:** a simpler, better documented command-line client
  ([#227](https://github.com/GriffonAV/griffon/issues/227)).
- **Plugin state across restarts:** a disabled plugin stays disabled
  ([#269](https://github.com/GriffonAV/griffon/issues/269)).
- **Log cleanup** in the Cleaner
  ([#225](https://github.com/GriffonAV/griffon/issues/225)).
- **End-to-end tests** for every critical path
  ([#250](https://github.com/GriffonAV/griffon/issues/250)).
- **More plugins, built with the public SDK only:** integrity monitoring (pairs with
  scheduling), system hardening audit, package vulnerability check, firewall
  overview.
- **Native GTK4 / libadwaita GUI:** it integrates natively with GNOME and has no
  webview, but it would be a second UI to maintain. Decide after UI v2, once the
  UI is pure data.

## Done

- v2 plugin manifest format, manifest validation and rewritten plugin documentation.
- First version of plugin scheduling, in the daemon and the GUI.
- Plugin installation and removal from the GUI, and plugin ZIPs published with each
  release.
- Daemon-backed desktop end-to-end tests in CI (launch and opening the Scanner).
- Plugin loader extracted into `daemon/plugin_host`, with contract tests for every plugin.
- Plugin SDK (`shared/plugin_sdk`): typed functions, one error shape, panic
  safety, and the function list generated automatically. Every first-party plugin uses it.
- CI: formatting and lints, dependency audit, build, tests, plugin contract tests,
  frontend lint, unit tests and build, plugin coverage (70% for Cleaner and Nmap), and package build and
  install tests.
- Packaging: correct runtime dependencies, a build on Ubuntu 22.04 for glibc
  compatibility, and the Rust toolchain pinned in `rust-toolchain.toml`.
