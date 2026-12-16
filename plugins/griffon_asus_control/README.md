# ASUS Control

ASUS Control is an optional Griffon System extension. It presents a Griffon-native
cockpit for the narrow set of controls exposed by an already installed `asusd`.
Griffon does not install, enable, upgrade, configure, or invoke `asusd`/`asusctl`.

## Compatibility and scope

- Supported service versions: `asusd >= 6.3.8, < 6.6.0`.
- Version 1 supports discovered platform profiles, charge limit, panel overdrive,
  and POST boot sound.
- It does not expose fan curves, lighting, GPU modes, temperatures, utilization,
  battery telemetry, or fan RPM.
- It never executes `asusctl`, a shell, or direct sysfs/firmware/device access.
- Missing, incompatible, and unsupported states are shown in the page and require
  a manual retry; the extension never installs the missing dependency.

The local D-Bus proxy definitions cover only the public `xyz.ljones.Platform` and
`xyz.ljones.AsusArmoury` interfaces. They were independently defined from the
public protocol documented by the upstream MPL-2.0 project; no upstream Rust,
Slint code, or graphical assets are copied.

## Plugin API

Every state response uses `schema_version: 1`.

| Function | Purpose |
| --- | --- |
| `bootstrap` | Discover compatibility and capabilities, read initial state, and start the visible-page session. |
| `poll` | Renew the session lease and return cached/reconciled state. |
| `deactivate` | Stop the active generation when the page is hidden or closed. |
| `set_platform_profile` | Validate a discovered profile, write it, and return authoritative readback. |
| `set_charge_limit` | Validate `20..=100`, write it, and return authoritative readback. |
| `set_boolean_attribute` | Validate a discovered boolean attribute, write it, and return authoritative readback. |

## Development and validation

`just update-asus-control` builds and copies only this optional plugin into the
repository development plugin directory. It is intentionally excluded from
Griffon's default OS packages, release ZIP lists, and `update-plugins` recipe.

Unit and CI tests use `FakeAsusdBackend`; they do not open the system bus or change
hardware settings. Real-machine validation must first run read-only discovery on a
supported ASUS machine and requires separate authorization before any write.
