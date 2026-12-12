export type ScannerTableColumn = {
  key: keyof Threat;
  label: string;
};

export type Threat = {
  path: string;
  name: string;
  severity: string;
};

export type CleanerCandidateListValue = {
  paths: string[];
  dry_run?: boolean;
  file_types?: string[];
};

export type CleanerCandidateListElement = {
  type: "cleaner_candidate_list";
  id: string;
  title?: string;
  from?: string;
  selectedFrom?: string;
  action?: string;
  value?: CleanerCandidateListValue;
  optionsFrom?: string;
  deleteAction?: string;
};

export type CleanerFileTypeSelectorElement = {
  type: "cleaner_file_type_selector";
  id: string;
  title?: string;
  description?: string;
  from?: string;
  selectedFrom?: string;
  action?: string;
  value?: {
    file_types: string[];
  };
};

export type CleanerDryRunToggleElement = {
  type: "cleaner_dry_run_toggle";
  id: string;
  title?: string;
  description?: string;
  from?: string;
  action?: string;
  value?: {
    dry_run: boolean;
  };
};

export type CleanerDeleteResultElement = {
  type: "cleaner_delete_result";
  id: string;
  title?: string;
  from?: string;
};

export type CleanerRunOverviewElement = {
  type: "cleaner_run_overview";
  id: string;
  title?: string;
  from?: string;
};

export type ScannerTableElement = {
  type: "scanner_table";
  id: string;
  action?: string;
  columns?: ScannerTableColumn[];
  scan_result?: string;
  /** Store path of the selected threat paths; makes the checkboxes controlled. */
  selected?: string;
};

export type ScannerDatabasePanelElement = {
  type: "scanner_database_panel";
  id: string;
  title?: string;
  description?: string;
  /** Store path of the `db_state` response. */
  status?: string;
  /** Store path of the `db_update` response. */
  update_result?: string;
  /** Action that refreshes `status`; run when the panel opens and while loading. */
  load_action?: string;
  /** Action that downloads and installs newer rules. */
  update_action?: string;
};

export type ScannerTargetTableElement = {
  type: "scanner_target_table";
  id: string;
  action?: string;
  targets?: string;
};

export type ScannerQuarantineElement = {
  type: "scanner_quarantine_table";
  id: string;
  action?: string;
  targets?: string;
}

export type NmapScanResultsElement = {
  type: "nmap_scan_results";
  id: string;
  from?: string;
};

export type NmapScanFormElement = { type: "nmap_scan_form"; id: string; from?: string };

export type NmapHistoryElement = { type: "nmap_history"; id: string; from?: string };

export type PluginElement =
  | CleanerCandidateListElement
  | CleanerFileTypeSelectorElement
  | CleanerDryRunToggleElement
  | CleanerDeleteResultElement
  | CleanerRunOverviewElement
  | ScannerTableElement
  | ScannerTargetTableElement
  | ScannerDatabasePanelElement
  | NmapScanResultsElement
  | NmapScanFormElement
  | NmapHistoryElement;
