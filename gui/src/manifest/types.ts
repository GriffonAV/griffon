import type { PluginElement } from "@/plugins/types";

export type Gap = "none" | "xs" | "sm" | "md" | "lg" | "xl";

export type Align = "start" | "center" | "end" | "stretch";

export type Justify =
  | "start"
  | "center"
  | "end"
  | "space-between"
  | "space-around";

export type TextVariant = "body" | "title" | "subtitle" | "caption" | "status";

export type Tone = "neutral" | "info" | "success" | "warning" | "danger";

export type TextAlign = "left" | "center" | "right";

export type BaseElement = {
  type: string;
  id?: string;
  name?: string;
  bind?: string;
  call?: string;
  args?: string | string[];
  result?: string;
  error?: string;
  visible_if?: string;
  disabled_if?: string;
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
  /** Message shown in a confirmation dialog before the action runs. */
  confirmation?: string;
  /** Marks the action as permanent: the dialog warns it cannot be undone. */
  irreversible?: boolean;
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
  disabled?: boolean;
  action?: string;
};

export type FileSelectButtonElement = BaseElement & {
  type: "file_select_button";
  accept?: string;
  accept_directory?: boolean;
  disabled?: boolean;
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
  value?: string | number | boolean;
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

export type TableColumn = {
  key: string;
  label: string;
  hide?: boolean;
  transmit?: boolean;
  format?: "bytes" | "duration" | "datetime" | "number";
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
  action?: string;
  /** Store path of the selected (transmitted) values; makes the checkboxes controlled. */
  selected?: string;
  selectable?: boolean;
  empty_text?: string;
  label?: string;
  removable?: boolean;
  disabled?: boolean;
};

export type GriffonInteractionStep =
  | {
      type: "set";
      key: string;
      value?: string | number | boolean;
      from?: string;
    }
  | {
      type: "toggle";
      key: string;
    }
  | {
      type: "increment";
      key: string;
      by?: number;
    }
  | {
      type: "decrement";
      key: string;
      by?: number;
    }
  | {
      type: "append_remove";
      key: string;
      value: string;
      from: string;
    }
  | {
      /** Removes items of the array at `key` whose `field` is listed at `from`. */
      type: "remove_matching";
      key: string;
      from: string;
      field?: string;
    }
  | {
      type: "execute_function";
      fn: string;
      key?: string;
      from?: string;
      args?: string[];
      returnType?: "json";
      /** On failure, receives the error message and `key` is left unchanged. */
      errorKey?: string;
    };

export type GriffonInteraction = {
  id: string;
  on: string;
  steps: GriffonInteractionStep[];
};

export type GriffonSection = {
  id: string;
  tab: string;
  title?: string;
  contents: GriffonElement[];
};

export type GriffonPlugin = {
  name: string;
  id: string;
  version: string;
  author: string;
  description?: string;
  tabs: string[];
};

export type GriffonManifest = {
  plugin: GriffonPlugin;
  ui: {
    sections: GriffonSection[];
  };
  store?: Record<string, string | number | boolean | null>;
  interactions?: GriffonInteraction[];
};

export type GriffonActionHandler = (
  action: string,
  event?: unknown
) => unknown;

export type GriffonElement =
  | TextElement
  | ButtonElement
  | InputElement
  | SelectElement
  | FileSelectElement
  | FileSelectButtonElement
  | SwitchElement
  | CheckboxElement
  | TabsElement
  | BadgeElement
  | ProgressElement
  | CardElement
  | DividerElement
  | TableElement
  | GroupElement
  | RowElement
  | ColumnElement
  | (PluginElement & BaseElement);
