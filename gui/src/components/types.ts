import type { ActionOutcome } from "../lib/griffonStore";

export type Gap = "none" | "xs" | "sm" | "md" | "lg" | "xl";
export type Align = "start" | "center" | "end" | "stretch";
export type Justify = "start" | "center" | "end" | "space-between" | "space-around";

export type TextVariant = "body" | "title" | "subtitle" | "caption" | "status";
export type Tone = "neutral" | "info" | "success" | "warning" | "danger";
export type TextAlign = "left" | "center" | "right";

export type BaseElement = {
  type: string;
  id?: string;
  name?: string;
  bind?: string;
  action?: string;
  visible_if?: string;
  disabled_if?: string;
  disabled?: boolean;
  pending?: boolean;
};

export type TextElement = BaseElement & {
  type: "text";
  name: string;
  variant?: TextVariant;
  tone?: Tone;
  align?: TextAlign;
};

export type ButtonElement = BaseElement & {
  type: "button";
  name: string;
  variant?: "primary" | "secondary" | "outline" | "ghost" | "danger" | "success";
  size?: "sm" | "md" | "lg";
  disabled?: boolean;
  full_width?: boolean;
  icon?: string;
  action?: string;
  confirmation?: string;
};

export type DividerElement = BaseElement & {
  type: "divider";
  orientation?: "horizontal" | "vertical";
  label?: string;
  tone?: Tone;
};

export type CardElement = BaseElement & {
  type: "card";
  name: string;
  description?: string;
  tone?: Tone;
  children?: GriffonElement[];
};

export type GroupElement = BaseElement & {
  type: "group";
  name?: string;
  title?: string;
  description?: string;
  gap?: Gap;
  children?: GriffonElement[];
};

export type RowElement = BaseElement & {
  type: "row";
  name?: string;
  gap?: Gap;
  align?: Align;
  justify?: Justify;
  wrap?: boolean;
  children?: GriffonElement[];
};

export type ColumnElement = BaseElement & {
  type: "column";
  name?: string;
  gap?: Gap;
  align?: Align;
  justify?: Justify;
  children?: GriffonElement[];
};

export type InputElement = BaseElement & {
  type: "input";
  label?: string;
  placeholder?: string;
  description?: string;
  value?: string;
  input_type?: "text" | "email" | "password" | "number" | "search" | "url";
  disabled?: boolean;
  action?: string;
};

export type SelectOption = {
  label: string;
  value: string;
};

export type SelectElement = BaseElement & {
  type: "select";
  label?: string;
  placeholder?: string;
  description?: string;
  value?: string;
  disabled?: boolean;
  options?: SelectOption[];
  options_from?: string;
  action?: string;
};

export type FileSelectElement = BaseElement & {
  type: "file_select";
  label?: string;
  placeholder?: string;
  description?: string;
  value?: string;
  button_label?: string;
  accept?: string;
  className?: string;
  disabled?: boolean;
  action?: string;
};

export type FileSelectButtonElement = BaseElement & {
  type: "file_select_button";
  id: string;
  name?: string;
  accept_directory?: boolean;
  action?: string;
};

export type SwitchElement = BaseElement & {
  type: "switch";
  label: string;
  description?: string;
  checked?: boolean;
  disabled?: boolean;
  action?: string;
};

export type CheckboxElement = BaseElement & {
  type: "checkbox";
  label: string;
  description?: string;
  checked?: boolean;
  disabled?: boolean;
  action?: string;
};

export type TabsItem = {
  label: string;
  value: string;
  children?: GriffonElement[];
};

export type TabsElement = BaseElement & {
  type: "tabs";
  value?: string;
  tabs?: TabsItem[];
  action?: string;
};

export type BadgeElement = BaseElement & {
  type: "badge";
  name: string;
  variant?: "default" | "secondary" | "outline" | "destructive" | "success";
};

export type ProgressElement = BaseElement & {
  type: "progress";
  label?: string;
  value: number;
  show_value?: boolean;
};

export type RangeElement = BaseElement & {
  type: "range";
  label: string;
  description?: string;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  value?: number;
  action?: string;
};

export type SegmentedSelectElement = BaseElement & {
  type: "segmented_select";
  label?: string;
  description?: string;
  value?: string;
  options?: SelectOption[];
  options_from?: string;
  action?: string;
};

export type TableColumn = {
  key: string;
  label: string;
  hide?: boolean;
  transmit?: boolean;
};

export type ScannerTableColumn = {
  key: keyof Threat;
  label: string;
};

export type Threat = {
  path: string;
  name: string;
  severity: string;
};

export type TableRowData = {
  id?: string;
  [key: string]: string | number | boolean | null | undefined;
};

export type TableElement = BaseElement & {
  type: "table";
  columns?: TableColumn[];
  rows?: TableRowData[];
  from?: string;
  selected_from?: string;
  action?: string;
};

export type GriffonStore = Record<string, unknown>;

type InteractionStepFields = {
  key?: string;
  value?: unknown;
  from?: string;
  amount?: number;
  fn?: string;
  args?: unknown[];
  returnType?: string;
  [key: string]: unknown;
};

export type InteractionStep = (
  | {
      type: "set";
      key?: string;
      value?: unknown;
      from?: string;
    }
  | {
      type: "toggle" | "increment" | "decrement" | "log";
      key?: string;
      amount?: number;
    }
  | {
      type: "append_remove";
      key?: string;
      value?: string;
      from?: string;
    }
  | {
      type: "execute_function";
      key?: string;
      fn?: string;
      from?: string;
      args?: unknown[];
      returnType?: string;
    }
) &
  InteractionStepFields;

export type GriffonInteractionStep = InteractionStep;

export type GriffonInteraction = {
  id: string;
  on: string;
  steps: GriffonInteractionStep[];
};

export type GriffonSection = {
  id: string;
  tab: string;
  contents: GriffonElement[];
};

export type GriffonPlugin = {
  name: string;
  id: string;
  version: string;
  author: string;
  description: string;
  uuid: string;
  tabs: string[];
};

export type PluginLifecycle = {
  mount_action: string;
  unmount_action?: string;
  poll_action?: string;
  poll_interval_ms?: number;
  pause_when_hidden: boolean;
  status_path?: string;
  stop_polling_when: string[];
};

export type GriffonManifest = {
  plugin: GriffonPlugin;
  ui: {
    sections: GriffonSection[];
  };
  lifecycle?: PluginLifecycle;
  store?: GriffonStore;
  interactions?: GriffonInteraction[];
};

export type CleanerCandidateListValue = {
  paths: string[];
  dry_run?: boolean;
  file_types?: string[];
};

export type CleanerTableElement = BaseElement & {
  type: "cleaner_table";
  id: string;
  title?: string;
  from?: string;
  action?: string;
};

export type CleanerDeleteResultElement = BaseElement & {
  type: "cleaner_delete_result";
  id: string;
  title?: string;
  from?: string;
};

export type CleanerRunOverviewElement = BaseElement & {
  type: "cleaner_run_overview";
  id: string;
  title?: string;
  from?: string;
};

export type CleanerCandidateListElement = BaseElement & {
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

export type GriffonActionHandler = (action: string, event?: unknown) => Promise<ActionOutcome>;

export type CleanerFileTypeSelectorElement = BaseElement & {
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

export type CleanerDryRunToggleElement = BaseElement & {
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

export type ScannerTableElement = BaseElement & {
  type: "scanner_table";
  id: string;
  action?: string;
  columns?: ScannerTableColumn[];
  scan_result?: string;
  selected_from?: string;
};

export type ScannerTargetTableElement = BaseElement & {
  type: "scanner_target_table";
  id: string;
  action?: string;
  targets?: string;
};

export type ScannerQuarantineElement = BaseElement & {
  type: "scanner_quarantine_table";
  id: string;
  action?: string;
  targets?: string;
};

export type NmapScanResultsElement = BaseElement & {
  type: "nmap_scan_results";
  id: string;
  from?: string;
};

export type NmapScanFormElement = BaseElement & {
  type: "nmap_scan_form";
  id: string;
  from?: string;
};
export type NmapHistoryElement = BaseElement & {
  type: "nmap_history";
  id: string;
  from?: string;
};

export type GriffonElement =
  | TextElement
  | ButtonElement
  | InputElement
  | SelectElement
  | FileSelectElement
  | SwitchElement
  | CheckboxElement
  | TabsElement
  | BadgeElement
  | ProgressElement
  | RangeElement
  | SegmentedSelectElement
  | CardElement
  | DividerElement
  | TableElement
  | GroupElement
  | RowElement
  | ColumnElement
  | FileSelectButtonElement
  | CleanerTableElement
  | CleanerCandidateListElement
  | CleanerDeleteResultElement
  | CleanerRunOverviewElement
  | CleanerFileTypeSelectorElement
  | CleanerDryRunToggleElement
  | ScannerTableElement
  | ScannerTargetTableElement
  | ScannerQuarantineElement
  | NmapScanResultsElement
  | NmapScanFormElement
  | NmapHistoryElement;
