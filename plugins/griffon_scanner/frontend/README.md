# Scanner frontend

The scanner frontend is a standalone React iframe app. It uses the shared
Griffon iframe SDK.

## Source layout

- `src/` contains the React entry point and styles.
- `src/components/` contains the scan panel and status message component.
- `src/scanner/` contains the SDK connection, shared engine status, and API responses.
- `preview/` contains the simulated host used by `preview.html`.

## Run and build

From the repository root, install the scanner frontend dependencies and start
the preview.

```sh
npm ci --prefix plugins/griffon_scanner/frontend
npm --prefix plugins/griffon_scanner/frontend run dev
```

Open `/preview.html` on the printed local URL. This page exercises the actual
SDK using an in-memory host with sample results. The preview resets on reload.

```sh
npm --prefix plugins/griffon_scanner/frontend run build
```

The build produces `frontend/dist/index.html` and relative assets under
`frontend/dist/assets/`. The preview host is available through the dev server.
The iframe uses native file and folder pickers and also supports the scanner's
built-in Downloads target. Auto uses Rayon's default pool, Max uses the
available logical CPUs, and Custom uses the thread count you enter.

## Griffon host contract

Serve the built frontend from Griffon's origin. The host should attach the SDK
bridge before the iframe script runs and register the following exact method
names. Once connected, the iframe sends these calls over the SDK. It accepts a
decoded scanner response or the raw JSON string returned by the Rust plugin.

Run `just stage-scanner-ui` from the repository root to install the scanner's
manifest and build under `.config/griffon` for local GUI development. The GUI
uses `[plugin].custom_ui` to select the iframe and exposes the commands listed
in `[plugin].custom_ui_methods`. An installed release reads custom builds next
to the manifests in `/usr/lib/griffon/plugins`.

| Method | Parameters | Result |
| --- | --- | --- |
| `griffon.pickPaths` | `"files"` or `"folders"` | Local paths from Griffon's native dialog, or an empty array after cancellation. Griffon handles this call directly. |
| `check` | `{}` | Engine `state` and `message`. The app enables scans when the state is `ready`. |
| `scan` | `{ paths, archive, folder, threading, threads, threats }` | Counts, duration, and a `threats` array with each detection's path, name, and severity. |
| `db_state` | `{}` | `{ ok, message, rules_count }` |
| `db_update` | `{}` | `{ ok, message }` |
| `quarantine` | `{ paths: string[] }` | `{ ok, message }` |
| `q_list` | `{}` | `{ quarantined_items }` with each item's `quarantine_name`, `original_path`, and `quarantined_at`. |
| `q_restore`, `q_delete` | `{ file_name: string[] }` | `{ ok, message }` |

Use the [Rust command registry](../src/lib.rs) for field definitions and
[SDK architecture](../../../shared/iframe_sdk/ARCHITECTURE.md) for bridge setup
and validation. Register the handlers specifically for this scanner iframe and
validate parameters in the host before forwarding them. The frontend timeout
is two minutes per call. A timeout does not cancel an in-progress scan or
file operation.
