import { useRef, useState } from "react";
import type { ScanParams, ScanReport } from "../scanner/scanner-api";
import { StatusMessage, type Notice } from "./status-message";

const categories = [
    ["ransomware", "Ransomware"],
    ["trojans", "Trojans"],
    ["cryptominers", "Cryptominers"],
    ["rootkits", "Rootkits"],
    ["apt", "APT"],
    ["backdoors", "Backdoors"],
    ["webshells", "Web shells"],
    ["spyware", "Spyware"],
] as const;

type Props = {
    hidden: boolean;
    offline: boolean;
    engineReady: boolean;
    paths: string[];
    report?: ScanReport;
    selectedThreats: string[];
    scanNotice?: Notice;
    pickerNotice?: Notice;
    onPick(kind: "files" | "folders"): void;
    onRemove(path: string): void;
    onScan(params: ScanParams): void;
    onSelectThreat(path: string, checked: boolean): void;
    onQuarantine(): void;
};

/**
 * Render the target list, scan options, and report.
 *
 * @param props - Current state and callbacks for scan actions.
 *
 * @returns The Scan tab.
 */
export function ScanPanel({
    hidden, offline, engineReady, paths, report, selectedThreats, scanNotice, pickerNotice,
    onPick, onRemove, onScan, onSelectThreat, onQuarantine,
}: Props) {
    const [recursive, setRecursive] = useState(false);
    const [archive, setArchive] = useState(false);
    const [threading, setThreading] = useState<ScanParams["threading"]>("auto");
    const [threats, setThreats] = useState<string[]>([]);
    const threadInput = useRef<HTMLInputElement>(null);
    const filesButton = useRef<HTMLButtonElement>(null);
    const canScan = !offline && engineReady;
    const hasDetections = Boolean(report?.threats.length);
    const emptyResults = report?.total_errors || report?.total_skipped
        ? "No threats reported. Some files were skipped or could not be scanned."
        : report?.total_scanned ? "No threats detected." : "No files were scanned.";

    /**
     * Validate the thread count and submit the selected scan mode.
     *
     * @param downloads - Whether to scan the default Downloads target.
     */
    function startScan(downloads: boolean) {
        const input = threadInput.current;
        if (threading === "custom" && !input?.reportValidity()) return;

        onScan({
            paths: downloads ? ["##/download"] : paths,
            folder: downloads || recursive,
            archive: downloads || archive,
            threading,
            threads: threading === "custom" && input ? String(input.valueAsNumber) : "1",
            threats: downloads ? [] : threats,
        });
    }

    const categoryOptions = categories.map(([value, name]) => (
        <label className="check" key={value}>
            <input
                type="checkbox"
                value={value}
                checked={threats.includes(value)}
                onChange={({ target }) => {
                    const checked = target.checked;
                    setThreats((current) => (
                        checked ? [...current, value] : current.filter((category) => category !== value)
                    ));
                }}
            />
            {name}
        </label>
    ));

    return (
        <section id="scan" aria-label="Scan" hidden={hidden}>
            <section className="panel parameters" aria-labelledby="parameters-title">
                <h2 id="parameters-title">Parameters</h2>
                <div className="parameter-grid">
                    <fieldset id="categories">
                        <legend>Threat types</legend>
                        <label className="check">
                            <input type="checkbox" checked={threats.length === 0} onChange={() => setThreats([])} />
                            All
                        </label>
                        {categoryOptions.slice(0, 5)}
                        <details className="more-categories">
                            <summary>More threat types</summary>
                            {categoryOptions.slice(5)}
                        </details>
                    </fieldset>
                    <div className="option-fields">
                        <label className="check">
                            <input id="archive" type="checkbox" checked={archive} onChange={(event) => setArchive(event.target.checked)} />
                            Include archived files
                        </label>
                        <label className="check">
                            <input id="recursive" type="checkbox" checked={recursive} onChange={(event) => setRecursive(event.target.checked)} />
                            Recursive scan
                        </label>
                        <div className="thread-settings">
                            <label htmlFor="threading">Threading</label>
                            <select
                                id="threading"
                                value={threading}
                                onChange={({ target }) => setThreading(target.value === "max" || target.value === "custom" ? target.value : "auto")}
                            >
                                <option value="auto">Auto</option>
                                <option value="max">Max</option>
                                <option value="custom">Custom</option>
                            </select>
                            <div id="custom-threading">
                                <label htmlFor="thread-count" className="sr-only">Thread count</label>
                                <input
                                    id="thread-count"
                                    ref={threadInput}
                                    type="number"
                                    inputMode="numeric"
                                    min="1"
                                    max="4294967295"
                                    step="1"
                                    defaultValue="1"
                                    disabled={threading !== "custom"}
                                    required
                                />
                            </div>
                        </div>
                    </div>
                </div>
            </section>
            <section className="panel targets" aria-labelledby="targets-title">
                <h2 id="targets-title">Scan</h2>
                <div className="actions">
                    <button id="pick-folders" type="button" disabled={offline} onClick={() => onPick("folders")}>Select folders</button>
                    <button id="pick-files" ref={filesButton} type="button" disabled={offline} onClick={() => onPick("files")}>Select files</button>
                </div>
                <StatusMessage id="picker-status" notice={pickerNotice} />
                <div className="table-wrap">
                    <table aria-label="Selected paths">
                        <thead><tr><th scope="col">Path</th><th scope="col">Remove from list</th></tr></thead>
                        <tbody id="target-list">
                            {paths.map((path) => (
                                <tr key={path}>
                                    <td>{path}</td>
                                    <td>
                                        <button
                                            type="button"
                                            aria-label={`Remove ${path}`}
                                            onClick={() => { onRemove(path); filesButton.current?.focus(); }}
                                        >
                                            Remove
                                        </button>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
                <div className="actions">
                    <button id="run-scan" type="button" className="primary" disabled={!canScan || paths.length === 0} onClick={() => startScan(false)}>
                        Run scan
                    </button>
                    <button id="scan-downloads" type="button" className="primary" disabled={!canScan} onClick={() => startScan(true)}>Scan Downloads</button>
                </div>
                <StatusMessage id="scan-status" notice={scanNotice} />
            </section>
            <section className="panel results" aria-labelledby="results-title">
                <h2 id="results-title">Results</h2>
                <dl className="metrics" hidden={!report}>
                    <div><dt>Files scanned</dt><dd id="total-scanned">{report?.total_scanned.toLocaleString() ?? "—"}</dd></div>
                    <div><dt>Threats found</dt><dd id="total-threats">{report?.total_threats.toLocaleString() ?? "—"}</dd></div>
                    <div><dt>Skipped</dt><dd id="total-skipped">{report?.total_skipped.toLocaleString() ?? "—"}</dd></div>
                    <div><dt>Errors</dt><dd id="total-errors">{report?.total_errors.toLocaleString() ?? "—"}</dd></div>
                    <div><dt>Duration</dt><dd id="duration">{report ? `${report.time_taken.toFixed(2)} s` : "—"}</dd></div>
                </dl>
                <div id="threat-table" className="table-wrap">
                    <table aria-label="Scan detections">
                        <thead><tr><th scope="col">Path</th><th scope="col">Name</th><th scope="col">Severity</th><th scope="col">Select</th></tr></thead>
                        <tbody id="threat-list">
                            {report?.threats.map((threat, index) => (
                                <tr key={index}>
                                    <td>{threat.path}</td>
                                    <td>{threat.name}</td>
                                    <td>{threat.severity}</td>
                                    <td>
                                        <input
                                            type="checkbox"
                                            aria-label={`Select ${threat.name} at ${threat.path}`}
                                            checked={selectedThreats.includes(threat.path)}
                                            onChange={(event) => onSelectThreat(threat.path, event.target.checked)}
                                        />
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
                <div className="actions">
                    <button id="quarantine-threats" type="button" className="primary" disabled={offline || selectedThreats.length === 0} onClick={onQuarantine}>
                        Quarantine selected
                    </button>
                </div>
                <p id="threat-empty" className="empty" hidden={!report || hasDetections}>{emptyResults}</p>
            </section>
        </section>
    );
}
