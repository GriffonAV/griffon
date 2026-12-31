# justfile

setup-gui:
    cd gui && npm install

run-gui:
    cd gui && npx tauri dev

run-daemon:
    target/debug/griffon-daemon

run-cli:
    target/debug/griffon-cli

## build

build-gui:
    cd gui && npx tauri build --no-bundle

build-workspace:
    cargo build --workspace --exclude griffon-gui
    cp target/debug/libgriffon_cleaner.so .config/griffon
    cp plugins/griffon_cleaner/libgriffon_cleaner.toml .config/griffon

## linting and formatting

lint:
    cargo fmt -- --check
    cargo clippy -- -D warnings

lint-fix:
    cargo fmt
    cargo clippy --fix --allow-dirty

## packaging

package-plugin plugin:
    cargo build --release --locked -p {{plugin}}
    sh packaging/build-plugin-zips.sh target/release . target/plugins {{plugin}}

build-deb:
    docker build -t griffon-builder -f packaging/Dockerfile .
    docker run --rm -v $(pwd)/dist:/out griffon-builder

## dev utils

update-plugins:
    rm -rf .config/griffon
    mkdir -p .config/griffon
    cp target/debug/libgriffon_cleaner.so .config/griffon/
    cp target/debug/libgriffon_scanner.so .config/griffon/
    cp target/debug/libgriffon_nmap.so .config/griffon/
    cp target/debug/libplugin_template.so .config/griffon/
    cp plugins/griffon_cleaner/libgriffon_cleaner.toml .config/griffon/
    cp plugins/griffon_scanner/libgriffon_scanner.toml .config/griffon/
    cp plugins/griffon_nmap/libgriffon_nmap.toml .config/griffon/
    cp plugins/plugin_template/libplugin_template.toml .config/griffon/

setup-dev-env:
    git config core.hooksPath .githooks

## testing

# Run all automated tests and display a summary
test:
    #!/usr/bin/env bash
    rust=PASS
    gui=PASS

    just test-rust || rust=FAIL
    just test-gui || gui=FAIL

    printf '\nTest summary\n  Rust (including plugins): %s\n  GUI: %s\n' "$rust" "$gui"

    [[ "$rust" == PASS && "$gui" == PASS ]]

# Prepare scanner test fixtures
test-setup:
    @command -v python3 >/dev/null || { echo "Python 3 is required" >&2; exit 1; }
    @python3 -c 'from PIL import Image' || { echo "Python 3 requires Pillow" >&2; exit 1; }
    cd plugins/griffon_scanner && python3 tests/fixtures/fetch_eicar.py
    cd plugins/griffon_scanner && python3 tests/fixtures/generate_fixtures.py

# Run all Rust workspace tests
test-rust: test-setup
    cargo test --workspace --locked --no-fail-fast

# Run frontend tests
test-gui:
    @command -v node >/dev/null && command -v npm >/dev/null || { echo "Node.js and npm are required" >&2; exit 1; }
    cd gui && npm test

# Run plugin and plugin host tests
test-plugins: test-setup
    cargo test --locked --no-fail-fast \
        -p griffon_cleaner \
        -p griffon_scanner \
        -p griffon_nmap \
        -p docker_helper \
        -p plugin_template \
        -p plugin_host

# Generate Rust code coverage
test-coverage: test-setup
    @cargo llvm-cov --version >/dev/null || { echo "cargo-llvm-cov is required" >&2; exit 1; }
    cargo llvm-cov --workspace --locked

# cleaner benchmark VM (provisioned, repo mounted at ~/Griffon)
bench-vm:
    cd plugins/griffon_cleaner/bench && vagrant up && vagrant ssh

# stock VM to test the built .deb/.rpm (run build-deb first)
pkg-test-vm:
    cd packaging/test && vagrant up && vagrant ssh
