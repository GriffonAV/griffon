<p align="center">
  <img width="125" height="125" src="assets/logo.png" alt="Griffon logo">
</p>

<h1 align="center">Griffon</h1>

<p align="center">
  A modular, Rust-based security toolbox and antivirus for Linux.
</p>

<p align="center">
  <a href="https://griffon-av.vercel.app/">Website &amp; docs</a> ·
  <a href="https://github.com/GriffonAV/griffon/releases/latest">Download</a> ·
  <a href="https://discord.gg/2mP5bBC7HZ">Discord</a>
</p>

<p align="center">
  <img src="https://img.shields.io/github/v/release/GriffonAV/griffon?style=flat-square" alt="GitHub Release">
  <img src="https://img.shields.io/github/downloads/GriffonAV/griffon/total?style=flat-square" alt="GitHub Downloads">
  <img src="https://img.shields.io/github/stars/GriffonAV/griffon?style=flat-square" alt="GitHub Stars">
  <a href="https://discord.gg/2mP5bBC7HZ"><img src="https://img.shields.io/badge/discord-join-5865F2?style=flat-square&logo=discord&logoColor=white" alt="Discord"></a>
  <img src="https://img.shields.io/badge/rust-stable-orange?style=flat-square&logo=rust" alt="Rust">
  <img src="https://img.shields.io/badge/tauri-v2-blue?style=flat-square&logo=tauri" alt="Tauri v2">
</p>

---

## What is Griffon?

Griffon is a fast, secure, and easy-to-use antivirus and security toolbox for Linux. It ships as:

- a **desktop application** (built with [Tauri](https://v2.tauri.app/)),
- a **background daemon** that starts automatically,
- a **command-line interface** (`griffon-cli`),
- a **plugin-based engine**: write your tool as a Rust plugin, describe its UI in a TOML file, and Griffon generates the interface for you.

Built-in plugins include a **YARA-based scanner** (with quarantine and rule updates) and a **system cleaner** (caches, logs, packages, big files, Docker).

<p align="center">
  <img src="assets/screenshots/dashboard.png" alt="Griffon dashboard" width="49%" />
  <img src="assets/screenshots/scanner.png" alt="Griffon scanner" width="49%" />
</p>

> [!WARNING]
> Griffon is an academic project under active development. It has not been professionally audited — see [SECURITY.md](SECURITY.md).

## What can you do with Griffon?

Griffon provides a set of security and system maintenance tools, with the flexibility to extend its capabilities through your own plugins.

- **Scan your files for malware:** Use the built-in YARA-based scanner to scan files on your computer, detect potentially malicious files, and manage threats through quarantine.
- **Free up disk space:** Use the system cleaner to identify and remove unnecessary files, including caches, logs, unused packages, large files, and Docker-related data.
- **Build your own tools:** Extend Griffon with custom Rust plugins to add virtually any functionality you need, from security analysis to system administration and automation.
- **Generate custom interfaces:** Describe your plugin's user interface in a TOML configuration file, and Griffon automatically generates the corresponding interface.

Whether you want to scan your system for threats, clean up your disk, or build your own security and system utilities, Griffon provides a modular foundation that you can adapt to your needs.

---

## Installation

**Supported systems:** Ubuntu 22.04+, Debian 12+, Fedora 36+ (x86_64), and derivatives (Linux Mint 21+, Pop!_OS 22.04+…).

**1. Download and install** the latest `.deb` (Debian/Ubuntu) or `.rpm` (Fedora) from the [releases page](https://github.com/GriffonAV/griffon/releases/latest). The `./` in front of the file name is required:

```bash
# Debian / Ubuntu
sudo apt update
sudo apt install ./griffon-*.deb

# Fedora
sudo dnf install ./griffon-*.rpm
```

The install enables and starts the `griffon-daemon` systemd service, and adds your user to the `griffon` group so the GUI and CLI can talk to the daemon without `sudo`.

**2. Restart your computer** so the group change takes effect. This step is required. Logging out and back in is often not enough, because your desktop session keeps its old groups (see [#258](https://github.com/GriffonAV/griffon/issues/258)). To try the CLI before restarting, run `newgrp griffon` in a terminal; it only applies to that terminal.

**3. Check that it works:**

```bash
systemctl status griffon-daemon   # should say "active (running)"
id | grep griffon                 # your user must be in the griffon group
griffon-cli
```

Then launch **Griffon** from your application menu, or run `griffon-gui`.

### Troubleshooting

| Problem | Fix |
|---|---|
| `permission denied` when the CLI/GUI connects to the daemon | Restart your computer (logging out and back in is often not enough). Check with `id \| grep griffon`. If you installed as root (without `sudo`), add your user manually: `sudo usermod -aG griffon $USER`, then restart. |
| The daemon isn't running | `sudo systemctl restart griffon-daemon`, and see the logs with `journalctl -u griffon-daemon -b` |
| `apt` says a dependency is not installable | Run `sudo apt update`, then install again. |

To uninstall: `sudo apt remove griffon` or `sudo dnf remove griffon`.

## Development

> Installed Griffon and Griffon run from source use **different** config, plugin, and socket locations (`/usr/lib/griffon`, `/etc/griffon`, `/run/griffon` vs. the repository folder). You can have both, but the dev CLI/GUI only talk to the dev daemon.

### Prerequisites

- [Rust](https://rustup.rs/) (stable) and Cargo
- [Node.js](https://nodejs.org/) and npm
- [`just`](https://github.com/casey/just)
- Tauri's system dependencies:

  ```bash
  # Fedora
  sudo dnf install @development-tools pkgconf-pkg-config openssl-devel webkit2gtk4.1-devel javascriptcoregtk4.1-devel

  # Debian / Ubuntu
  sudo apt install build-essential pkg-config libssl-dev libgtk-3-dev libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev
  ```

  For other distributions, see the [Tauri prerequisites guide](https://v2.tauri.app/start/prerequisites/).

- Docker (only for building the `.deb` / `.rpm` packages)

### Build and run from source

From the repository root:

```bash
just setup-gui        # install the GUI's npm dependencies
cargo build           # build the whole workspace (daemon, CLI, GUI, plugins)
just update-plugins   # copy the scanner and cleaner plugins into .config/griffon/
```

Then run each component in its own terminal, **starting with the daemon**:

```bash
just run-daemon   # start the daemon (creates ./griffon.sock)
just run-gui      # start the desktop app in dev mode
just run-cli      # start the CLI
```

Re-run `cargo build && just update-plugins` whenever you change a plugin.

### Common commands

| Command | Description |
| --- | --- |
| `just --list` | List all available shortcuts |
| `just setup-dev-env` | Enable the git pre-commit hook (fmt + clippy) |
| `just lint` / `just lint-fix` | Check / fix formatting and Clippy lints |
| `just test` | Run all Rust and frontend tests and display a summary |
| `just test-rust` | Run all Rust workspace tests |
| `just test-gui` | Run frontend tests |
| `just test-plugins` | Run plugin and plugin contract tests |
| `just test-coverage` | Generate a Rust code coverage report |
| `just test-setup` | Prepare scanner test fixtures |
| `cargo build --release` | Build the workspace in release mode |
| `just build-gui` | Build the GUI binary (release, no installer bundle) |
| `just build-deb` | Build the `.deb` **and** `.rpm` packages in Docker, output to `dist/` |

CI runs `cargo fmt --all --check` and `cargo clippy --workspace --all-targets -- -D warnings`; run them before opening a pull request.

### Running tests

Run the complete test suite from the repository root:

    just test

This command automatically prepares scanner fixtures, runs the Rust and frontend test suites, and displays a final summary. If either suite fails, the command returns a non-zero exit code.

Individual test suites can also be executed independently using the commands listed above.

Additional testing prerequisites:

- Python 3 and Pillow for scanner fixtures.
- Node.js and npm for frontend tests.
- `cargo-llvm-cov` and `llvm-tools-preview` for coverage generation.

Coverage generation is independent from the standard test workflow.

### Project layout

```
griffon/
├── cli/                 # griffon-cli: interactive command-line client
├── daemon/
│   ├── daemon_core/     # griffon-daemon: socket server, dispatcher, notifications
│   ├── daemon_runner/   # griffon-daemon-runner: isolated process that hosts a plugin
│   └── plugin_manager/  # loads, enables/disables and talks to plugins
├── gui/                 # desktop app (React + Vite frontend, Tauri v2 in src-tauri/)
├── plugin-installer/    # privileged helper used by the GUI to install plugins
├── plugins/
│   ├── griffon_scanner/ # YARA + hash based scanner, quarantine, rule updater
│   ├── griffon_cleaner/ # system cleaner (profiles/ = shipped configs, bench/ = benchmark VM)
│   ├── griffon_nmap/    # network scan (nmap)
│   ├── docker_helper/   # Docker helper plugin
│   └── plugin_template/ # starter template for new plugins
├── shared/
│   ├── ipc_protocol/    # IPC messages between daemon, runner, GUI and CLI
│   ├── logger/          # shared logging
│   ├── plugin_interface/ # stable ABI contract between the host and plugins
│   └── plugin_sdk/      # SDK every plugin is written with
├── assets/              # logo and README screenshots
├── packaging/           # .deb / .rpm build: nfpm.yaml, Dockerfile, install scripts,
│   │                    #   systemd unit, .desktop entry
│   └── test/            # clean VMs to test the .deb / .rpm install
├── scripts/             # dev scripts (plugin scaffolding, coverage)
└── justfile             # dev shortcuts
```

### Writing a plugin

Start from [`plugins/plugin_template`](plugins/plugin_template), then follow [Creating a plugin](https://griffon-av.vercel.app/docs/category/plugin-development) and the [UI component reference](https://griffon-av.vercel.app/docs/creating_a_plugin/component-reference). The full developer documentation is at [griffon-av.vercel.app/docs](https://griffon-av.vercel.app/docs/introduction). Where the project is heading: [ROADMAP.md](ROADMAP.md).

## Community & contributing

- 💬 Join us on [Discord](https://discord.gg/2mP5bBC7HZ) for questions, ideas and help.
- 🐛 Report bugs and request features via [GitHub issues](https://github.com/GriffonAV/griffon/issues).
- 🔒 Report security vulnerabilities privately — see [SECURITY.md](SECURITY.md).
- 🤝 Read [CONTRIBUTING.md](CONTRIBUTING.md) and our [Code of Conduct](CODE_OF_CONDUCT.md) before contributing.
- AI-assisted contributions follow our [AI policy](AI_POLICY.md); [AGENTS.md](AGENTS.md) provides project context and audit, QA, and Q&A procedures.

## Authors

<table>
    <tbody>
        <tr>
            <td align="center">
                <a href="https://github.com/Sebabacou">
                    <img src="https://avatars.githubusercontent.com/u/114607576?s=96&v=4" width="100px;" alt="Sebabacou"/><br />
                    <sub><b>Sebabacou</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/Raphael-Mabille">
                    <img src="https://avatars.githubusercontent.com/u/114739950?s=96&v=4" width="100px;" alt="Raphael_m"/><br />
                    <sub><b>Raphael_m</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/ewen1507">
                    <img src="https://avatars.githubusercontent.com/u/114604459?s=96&v=4" width="100px;" alt="ewen1507"/><br />
                    <sub><b>ewen1507</b></sub>
                </a>
            </td>
            <td align="center">
                <a href="https://github.com/DiaboloAB">
                    <img src="https://avatars.githubusercontent.com/u/109909203?s=96&v=4" width="100px;" alt="Alexis Boitel"/><br />
                    <sub><b>Alexis Boitel</b></sub>
                </a>
            </td>
        </tr>
    </tbody>
</table>

## License

Licensed under the [Apache License 2.0](LICENSE).
