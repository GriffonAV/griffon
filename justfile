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

test:
    python3 plugins/griffon_scanner/tests/fixtures/fetch_eicar.py
    python3 plugins/griffon_scanner/tests/fixtures/generate_fixtures.py
    cargo llvm-cov

# cleaner benchmark VM (provisioned, repo mounted at ~/Griffon)
bench-vm:
    cd plugins/griffon_cleaner/bench && vagrant up && vagrant ssh

# stock VM to test the built .deb/.rpm (run build-deb first)
pkg-test-vm:
    cd packaging/test && vagrant up && vagrant ssh
