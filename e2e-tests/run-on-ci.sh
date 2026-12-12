#!/usr/bin/env bash
set -euo pipefail

# The release daemon uses system-wide socket and plugin directories.
if [[ ${RUNNER_ENVIRONMENT:-} != github-hosted ]]; then
    echo 'Run this setup on a disposable GitHub-hosted runner.' >&2
    exit 1
fi

root=$(mktemp -d "${RUNNER_TEMP}/griffon-e2e.XXXXXXXX")
daemon_started=false
cleanup() {
    if $daemon_started; then
        sudo systemctl stop griffon-e2e
        sudo journalctl -u griffon-e2e --no-pager -n 100
    fi
    rm -rf -- "$root"
}
trap cleanup EXIT

mkdir -p "$root/scanner/rules" "$root/home/.cache" "$root/bin"
cat > "$root/scanner/rules/other.yar" <<'EOF'
rule desktop_fixture {
    strings: $text = "griffon harmless desktop marker"
    condition: $text
}
EOF
printf '%s\n' "version = 'baseline'" "release_date = '2026-01-01'" \
    "rules = [{ filename = 'other.yar' }]" > "$root/scanner/rules/manifest.toml"
cat > "$root/cleaner.json" <<'EOF'
{"profile":"safe","dry_run":true,"root_paths":[],"enable_system_cache":false,
 "enable_user_cache":true,"enable_browser_cache":false,"enable_dev_cache":false,
 "enable_package_cache":false,"enable_desktop_cache":false,"max_log_retention_days":7,
 "max_log_size_gb":1.0,"min_bigfile_size_mb":10}
EOF
printf '#!/bin/sh\nexit 1\n' > "$root/bin/docker"
chmod +x "$root/bin/docker"

# Keep the root daemon's socket setup, but run plugins as the unprivileged test user.
cat > "$root/runner" <<'EOF'
#!/bin/sh
export PATH="$GRIFFON_E2E_FIXTURES/bin:$PATH"
exec /usr/bin/setpriv --reuid "$GRIFFON_E2E_UID" --regid "$GRIFFON_E2E_GID" \
    --clear-groups "$GRIFFON_E2E_RUNNER" "$@"
EOF
chmod +x "$root/runner"

getent group griffon >/dev/null || sudo groupadd --system griffon
sudo usermod -aG griffon "$(id -un)"
sudo install -d -m 0755 /usr/lib/griffon/plugins
sudo install -m 0644 target/release/libgriffon_scanner.so \
    plugins/griffon_scanner/libgriffon_scanner.toml target/release/libgriffon_cleaner.so \
    plugins/griffon_cleaner/libgriffon_cleaner.toml target/release/libplugin_template.so \
    /usr/lib/griffon/plugins/
sudo install -m 0644 plugins/plugin_template/plugin_template.toml /usr/lib/griffon/plugins/libplugin_template.toml
printf '%s\n' 'invalid library fixture' > "$root/invalid.so"
sed -e 's/Plugin Template/Invalid E2E Plugin/' \
    -e 's/d0c90f71-b15c-4b7d-afb0-033316c871f9/d0c90f71-b15c-4b7d-afb0-033316c871f8/g' \
    plugins/plugin_template/plugin_template.toml > "$root/invalid.toml"
sudo install -m 0644 "$root/invalid.so" "$root/invalid.toml" /usr/lib/griffon/plugins/

sudo systemd-run --unit=griffon-e2e --service-type=exec \
    --property=RuntimeDirectory=griffon --property=LogsDirectory=griffon \
    --setenv="GRIFFON_E2E_FIXTURES=$root" --setenv="HOME=$root/home" \
    --setenv="GRIFFON_E2E_UID=$(id -u)" --setenv="GRIFFON_E2E_GID=$(id -g)" \
    --setenv="GRIFFON_CLEANER_CONFIG=$root/cleaner.json" \
    --setenv="GRIFFON_E2E_RUNNER=$PWD/target/release/griffon-daemon-runner" \
    --setenv="GRIFFON_RUNNER_BINARY=$root/runner" "$PWD/target/release/griffon-daemon"
daemon_started=true

socket=/run/griffon/griffon.sock
for attempt in {1..50}; do
    if [[ -S "$socket" && $(stat -c '%G:%a' "$socket") == griffon:660 ]]; then
        break
    fi
    sleep 0.2
done
if [[ ! -S "$socket" || $(stat -c '%G:%a' "$socket") != griffon:660 ]]; then
    echo 'Griffon daemon did not create its socket with the expected permissions.' >&2
    exit 1
fi

export GRIFFON_E2E_FIXTURES="$root"
# sg applies group membership to WebdriverIO without restarting the Actions runner.
sg griffon -c 'xvfb-run -a npm --prefix e2e-tests run wdio'
sudo systemctl is-active --quiet griffon-e2e
