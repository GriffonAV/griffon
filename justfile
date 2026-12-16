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
    cargo build --release --workspace --exclude griffon-gui

## linting and formatting

lint:
    cargo fmt -- --check
    cargo clippy -- -D warnings

lint-fix:
    cargo fmt
    cargo clippy --fix --allow-dirty

## packaging

build-deb:
    docker build -t griffon-builder -f packaging/Dockerfile .
    docker run --rm -v $(pwd)/dist:/out griffon-builder

## dev utils

update-plugins:
    mkdir -p .config/griffon
    cp target/debug/libgriffon_cleaner.so .config/griffon/
    cp target/debug/libgriffon_scanner.so .config/griffon/
    cp target/debug/libgriffon_nmap.so .config/griffon/
    cp plugins/griffon_cleaner/libgriffon_cleaner.toml .config/griffon/
    cp plugins/griffon_scanner/libgriffon_scanner.toml .config/griffon/
    cp plugins/griffon_nmap/libgriffon_nmap.toml .config/griffon/

# Optional: requires an independently installed compatible asusd service.
update-asus-control:
    cargo build -p griffon_asus_control
    mkdir -p .config/griffon
    cp target/debug/libgriffon_asus_control.so .config/griffon/
    cp plugins/griffon_asus_control/libgriffon_asus_control.toml .config/griffon/

setup-dev-env:
    git config core.hooksPath .githooks

## testing

# cleaner benchmark VM (provisioned, repo mounted at ~/Griffon)
bench-vm:
    cd plugins/griffon_cleaner/bench && vagrant up && vagrant ssh

# stock VM to test the built .deb/.rpm (run build-deb first)
pkg-test-vm:
    cd packaging/test && vagrant up && vagrant ssh
