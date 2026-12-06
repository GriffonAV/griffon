import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { ScanPanel } from "./components/scan-panel";
import type { QuarantinedItem, ScanParams, ScanReport } from "./scanner/scanner-api";
import { StatusMessage, type Notice } from "./components/status-message";
import { useScannerConnection, type Scanner } from "./scanner/use-scanner-connection";
import "./style.css";

const tabs = [
    ["scan", "Scan"],
    ["database", "Database"],
    ["quarantine", "Quarantine"],
] as const;
type Tab = (typeof tabs)[number][0];
type Operation = Tab | "picker" | "databaseUpdate";

/**
 * Update an item's membership in a selection.
 *
 * @param current - Current selection.
 *
 * @param id - Item identifier.
 *
 * @param checked - Whether the item is selected.
 *
 * @returns The next selection.
 */
function toggleSelection(current: string[], id: string, checked: boolean) {
    return checked ? [...current, id] : current.filter((value) => value !== id);
}

/**
 * Render scanner tabs and coordinate their user-triggered operations.
 *
 * @returns The scanner frontend.
 */
function ScannerApp() {
    const [activeTab, setActiveTab] = useState<Tab>("scan");
    const [paths, setPaths] = useState<string[]>([]);
    const [report, setReport] = useState<ScanReport>();
    const [selectedThreats, setSelectedThreats] = useState<string[]>([]);
    const [quarantined, setQuarantined] = useState<QuarantinedItem[]>([]);
    const [selectedQuarantine, setSelectedQuarantine] = useState<string[]>([]);
    const [rulesCount, setRulesCount] = useState<number>();
    const [notices, setNotices] = useState<Partial<Record<Operation, Notice>>>({
        database: { message: "Refresh to check the loaded signatures." },
        quarantine: { message: "Refresh to load quarantined files." },
    });
    const [busy, setBusy] = useState(false);
    const busyRef = useRef(false);
    const { scanner, engine, embedded, refreshEngine, invalidateEngineStatus } = useScannerConnection();
    const offline = busy || !scanner;
    const engineReady = engine.state === "ready";

    useEffect(() => {
        if (!engineReady) setRulesCount(undefined);
    }, [engineReady]);

    /**
     * Update the feedback for one workflow.
     *
     * @param operation - Workflow that owns the notice.
     *
     * @param message - Text to display.
     *
     * @param error - Whether to style the message as a failure.
     */
    function showNotice(operation: Operation, message: string, error = false) {
        setNotices((current) => ({ ...current, [operation]: { message, error } }));
    }

    /**
     * Run a user action with an exclusive busy state and status feedback.
     *
     * @param operation - Workflow that owns the status.
     *
     * @param pending - Message displayed while running.
     *
     * @param action - Asynchronous work to perform.
     */
    async function runOperation(operation: Operation, pending: string, action: () => Promise<void>) {
        if (busyRef.current) return;

        busyRef.current = true;
        setBusy(true);
        showNotice(operation, pending);
        try {
            await action();
        } catch (error) {
            showNotice(operation, error instanceof Error ? error.message : "The scanner operation failed.", true);
        } finally {
            busyRef.current = false;
            setBusy(false);
        }
    }

    /**
     * Run an operation that needs an active scanner connection.
     *
     * @param operation - Workflow that owns the status.
     *
     * @param pending - Message displayed while running.
     *
     * @param action - Work that receives the connected scanner API.
     */
    function perform(operation: Operation, pending: string, action: (service: Scanner) => Promise<void>) {
        if (scanner) return runOperation(operation, pending, () => action(scanner));
    }

    /**
     * Ask the host to select targets and merge them with existing paths.
     *
     * @param kind - Whether to select files or folders.
     */
    function pickTargets(kind: "files" | "folders") {
        return perform("picker", "Waiting for selection…", async (service) => {
            const selected = await service.pickPaths(kind);
            setPaths((current) => [...new Set([...current, ...selected])]);
            showNotice("picker", "");
        });
    }

    /**
     * Run a scan and replace the displayed report and selection.
     *
     * @param params - Requested scan settings.
     */
    function scan(params: ScanParams) {
        return perform("scan", "Scanning selected files…", async (service) => {
            const result = await service.scan(params);
            setReport(result);
            setSelectedThreats([]);
            showNotice("scan", result.message);
        });
    }

    /**
     * Replace the visible quarantine listing and clear its selection.
     *
     * @param service - Connected scanner API.
     */
    async function loadQuarantine(service: Scanner) {
        const items = await service.listQuarantine();
        setQuarantined(items);
        setSelectedQuarantine([]);
        showNotice("quarantine", items.length ? `${items.length.toLocaleString()} in quarantine.` : "Quarantine is empty.");
    }

    /**
     * Reload quarantine while retaining the mutation result for the user.
     *
     * @param service - Connected scanner API.
     *
     * @param operation - Workflow that initiated the change.
     *
     * @param message - Successful mutation result.
     */
    async function refreshAfterChange(service: Scanner, operation: "scan" | "quarantine", message: string) {
        try {
            await loadQuarantine(service);
            showNotice(operation, message);
        } catch {
            setQuarantined([]);
            setSelectedQuarantine([]);
            const refreshMessage = "Refresh to see the current quarantine list.";
            showNotice("quarantine", refreshMessage, true);
            showNotice(operation, `${message} ${refreshMessage}`, true);
        }
    }

    /** Confirm and quarantine the selected detection paths. */
    function quarantineThreats() {
        if (offline || !selectedThreats.length || !window.confirm(`Move ${selectedThreats.length} selected file(s) to quarantine?`)) return;

        return perform("scan", "Moving selected files to quarantine…", async (service) => {
            const message = await service.quarantine(selectedThreats);
            setSelectedThreats([]);
            await refreshAfterChange(service, "scan", message);
        });
    }

    /**
     * Confirm and apply a mutation to the selected quarantine entries.
     *
     * @param action - Whether to restore or permanently delete.
     */
    function changeQuarantine(action: "restore" | "delete") {
        if (offline || !selectedQuarantine.length) return;
        const verb = action === "restore" ? "Restore" : "Permanently delete";
        if (!window.confirm(`${verb} ${selectedQuarantine.length} selected file(s)?`)) return;

        return perform("quarantine", "Updating quarantine…", async (service) => {
            const message = await service[action](selectedQuarantine);
            await refreshAfterChange(service, "quarantine", message);
        });
    }

    /** Check the current engine state and fetch rules when it is ready. */
    function refreshDatabase() {
        return runOperation("database", "Checking scanner engine…", async () => {
            const connection = await refreshEngine();
            if (connection?.engine.state !== "ready" || !connection.scanner) {
                showNotice("database", connection?.engine.message ?? "Scanner status is unavailable.", connection?.engine.error);
                return;
            }
            showNotice("database", "Checking signatures…");
            const status = await connection.scanner.database();
            setRulesCount(status.rules_count);
            showNotice("database", status.message);
        });
    }

    /** Request a signatures update and report its result. */
    function updateDatabase() {
        return perform("databaseUpdate", "Updating signatures…", async (service) => {
            const message = await service.updateDatabase();
            setRulesCount(undefined);
            showNotice("databaseUpdate", message);
            invalidateEngineStatus();
        });
    }

    const quarantineActionDisabled = offline || selectedQuarantine.length === 0;
    return (
        <main>
            <header className="toolbar">
                <nav className="tabs" aria-label="Scanner sections">
                    {tabs.map(([tab, label]) => (
                        <button key={tab} type="button" aria-controls={tab} aria-pressed={tab === activeTab} onClick={() => setActiveTab(tab)}>
                            {label}
                        </button>
                    ))}
                </nav>
                <div className="engine">
                    <p id="engine-status" className={engine.error ? "error" : undefined} role="status">{engine.message}</p>
                </div>
            </header>
            {/* Keep each tab mounted so selections and scan options survive navigation. */}
            <ScanPanel
                hidden={activeTab !== "scan"}
                offline={offline}
                engineReady={engineReady}
                paths={paths}
                report={report}
                selectedThreats={selectedThreats}
                scanNotice={notices.scan}
                pickerNotice={notices.picker}
                onPick={pickTargets}
                onRemove={(path) => setPaths((current) => current.filter((item) => item !== path))}
                onScan={scan}
                onSelectThreat={(path, checked) => setSelectedThreats((current) => toggleSelection(current, path, checked))}
                onQuarantine={quarantineThreats}
            />
            <section id="database" aria-label="Database" hidden={activeTab !== "database"}>
                <section className="panel" aria-labelledby="database-title">
                    <h2 id="database-title">Database status</h2>
                    <div className="actions">
                        <button id="database-refresh" type="button" className="primary" disabled={busy || !embedded} onClick={refreshDatabase}>Refresh</button>
                    </div>
                    <p id="database-engine-status" className={engine.error ? "error" : undefined}>{engine.message}</p>
                    <StatusMessage id="database-status" notice={notices.database} />
                    <p><span id="rules-count">{engineReady ? rulesCount?.toLocaleString() ?? "—" : "—"}</span> rules loaded</p>
                </section>
                <section className="panel" aria-labelledby="database-update-title">
                    <h2 id="database-update-title">Database update</h2>
                    <div className="actions">
                        <button id="database-update" type="button" className="primary" disabled={offline || engine.state === "loading"} onClick={updateDatabase}>
                            Update database
                        </button>
                    </div>
                    <StatusMessage id="database-update-status" notice={notices.databaseUpdate} />
                </section>
            </section>
            <section id="quarantine" className="tab-content" aria-labelledby="quarantine-title" hidden={activeTab !== "quarantine"}>
                <h2 id="quarantine-title">Quarantined files</h2>
                <div className="actions">
                    <button id="quarantine-refresh" type="button" className="primary" disabled={offline} onClick={() => perform("quarantine", "Loading quarantine…", loadQuarantine)}>
                        Refresh
                    </button>
                </div>
                <div id="quarantine-table" className="table-wrap">
                    <table aria-label="Quarantined files">
                        <thead><tr><th scope="col">Select</th><th scope="col">Quarantined at</th><th scope="col">Name</th></tr></thead>
                        <tbody id="quarantine-list">
                            {quarantined.map((item) => {
                                const id = item.quarantine_name;
                                const date = new Date(item.quarantined_at);
                                return (
                                    <tr key={id}>
                                        <td>
                                            <input
                                                type="checkbox"
                                                aria-label={`Select ${item.original_path}`}
                                                checked={selectedQuarantine.includes(id)}
                                                onChange={({ target }) => {
                                                    const checked = target.checked;
                                                    setSelectedQuarantine((current) => toggleSelection(current, id, checked));
                                                }}
                                            />
                                        </td>
                                        <td>{Number.isNaN(date.getTime()) ? item.quarantined_at : date.toLocaleString()}</td>
                                        <td>{item.original_path}</td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
                <div className="actions">
                    <button id="quarantine-restore" type="button" className="primary" disabled={quarantineActionDisabled} onClick={() => changeQuarantine("restore")}>
                        Restore selected
                    </button>
                    <button id="quarantine-delete" type="button" className="primary" disabled={quarantineActionDisabled} onClick={() => changeQuarantine("delete")}>
                        Delete selected
                    </button>
                </div>
                <StatusMessage id="quarantine-status" notice={notices.quarantine} />
            </section>
        </main>
    );
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing scanner app root.");
createRoot(root).render(<StrictMode><ScannerApp /></StrictMode>);
