import {
  OPEN_ACTION,
  expandCallShorthands,
  validateManifest,
  type ManifestElement,
  type ManifestInteraction,
  type ManifestIssue,
  type ManifestSection,
  type ManifestShape,
  type ManifestStep,
} from "./griffonManifest.ts";

export const ERRORS_KEY = "errors";
export const SELECTION_KEY = "selection";

const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const FIELD_ELEMENT_TYPES = ["input", "select", "switch", "checkbox", "checkboxes", "paths"] as const;
const ACTION_TEMPLATED_FIELDS = ["name", "confirmation"];

export type ManifestV2Tab = {
  name?: unknown;
  title?: unknown;
  elements?: unknown;
};

export type ManifestV2Shape = ManifestShape & {
  tabs?: unknown;
};

type TabContext = {
  fields: string[];
  loads: string[];
};

type CompileState = {
  store: Record<string, unknown>;
  errors: Record<string, string>;
  selections: Record<string, unknown[]>;
  interactions: ManifestInteraction[];
  usedIds: Set<string>;
};

export function isManifestV2(manifest: unknown): manifest is ManifestV2Shape {
  return (
    manifest !== null &&
    typeof manifest === "object" &&
    Array.isArray((manifest as ManifestV2Shape).tabs) &&
    ((manifest as ManifestV2Shape).tabs as unknown[]).length > 0
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function asElements(value: unknown): ManifestElement[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function asRecords(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function slug(value: string): string {
  const cleaned = value.trim().toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
  return cleaned || "tab";
}

function elementName(element: ManifestElement, fallback: string): string {
  return typeof element.id === "string" && element.id ? `"${element.id}"` : fallback;
}

function nestedLists(element: ManifestElement): ManifestElement[][] {
  const lists: ManifestElement[][] = [];
  if (Array.isArray(element.children)) lists.push(asElements(element.children));
  if (Array.isArray(element.tabs)) {
    for (const tab of element.tabs as unknown[]) {
      if (isRecord(tab) && Array.isArray(tab.children)) lists.push(asElements(tab.children));
    }
  }
  return lists;
}

function mapNested(element: ManifestElement, map: (list: ManifestElement[]) => ManifestElement[]): ManifestElement {
  const mapped: ManifestElement = { ...element };
  if (Array.isArray(element.children)) mapped.children = map(asElements(element.children));
  if (Array.isArray(element.tabs)) {
    mapped.tabs = (element.tabs as unknown[]).map((tab) =>
      isRecord(tab) && Array.isArray(tab.children) ? { ...tab, children: map(asElements(tab.children)) } : tab,
    );
  }
  return mapped;
}

function walk(elements: ManifestElement[], location: string, visit: (element: ManifestElement, location: string) => void) {
  elements.forEach((element, index) => {
    const here = `${location} › element ${elementName(element, `#${index + 1}`)}`;
    visit(element, here);
    for (const list of nestedLists(element)) walk(list, here, visit);
  });
}

function cloneValue(value: unknown): unknown {
  return value !== null && typeof value === "object" ? structuredClone(value) : value;
}

function fieldDefault(element: ManifestElement): unknown {
  if ("default" in element) return cloneValue(element.default);
  switch (element.type) {
    case "checkbox":
    case "switch":
      return false;
    case "checkboxes":
    case "paths":
      return [];
    case "select": {
      const first = Array.isArray(element.options) ? element.options[0] : undefined;
      return isRecord(first) && "value" in first ? first.value : "";
    }
    default:
      return "";
  }
}

function uniqueId(base: string, state: CompileState): string {
  let id = base;
  let suffix = 2;
  while (state.usedIds.has(id)) {
    id = `${base}_${suffix}`;
    suffix += 1;
  }
  state.usedIds.add(id);
  return id;
}

function loadErrorKey(fn: string): string {
  return `${ERRORS_KEY}.load_${fn}`;
}

function fieldsStep(fields: string[]): Partial<ManifestStep> {
  return fields.length > 0 ? { fields: Object.fromEntries(fields.map((field) => [field, field])) } : {};
}

function loadSteps(context: TabContext, except?: string): ManifestStep[] {
  return context.loads
    .filter((fn) => fn !== except)
    .map((fn) => ({
      type: "execute_function",
      fn,
      key: fn,
      errorKey: loadErrorKey(fn),
      returnType: "json",
      ...fieldsStep(context.fields),
    }));
}

function errorText(id: string, errorKey: string): ManifestElement {
  return {
    type: "text",
    id: `${id}__error`,
    name: `{{${errorKey}}}`,
    variant: "caption",
    tone: "danger",
    visible_if: errorKey,
  };
}

function compileButtonCall(
  element: ManifestElement,
  id: string,
  context: TabContext,
  state: CompileState,
): ManifestElement[] {
  const fn = element.call as string;
  const errorKey = `${ERRORS_KEY}.${id}`;
  const action = typeof element.action === "string" && element.action ? element.action : `call:${id}`;
  const step: ManifestStep = {
    type: "execute_function",
    fn,
    key: fn,
    errorKey,
    returnType: "json",
    ...fieldsStep(context.fields),
  };
  if (isRecord(element.with)) step.with = element.with;
  state.errors[id] = "";
  state.interactions.push({
    id: `call:${id}`,
    on: action,
    steps: [{ type: "set", key: errorKey, value: "" }, step, ...loadSteps(context, fn)],
  });

  const compiled: ManifestElement = { ...element, id, action };
  delete compiled.call;
  delete compiled.with;
  return [compiled, errorText(id, errorKey)];
}

function compileCheckboxes(element: ManifestElement, id: string): ManifestElement {
  const field = element.bind;
  const children: ManifestElement[] = [];
  if (typeof element.label === "string" && element.label) {
    children.push({ type: "text", id: `${id}__label`, name: element.label, variant: "subtitle" });
  }
  asRecords(element.options).forEach((option, index) => {
    children.push({
      type: "checkbox",
      id: `${id}__${index + 1}`,
      label: typeof option.label === "string" ? option.label : String(option.value),
      value: option.value,
      bind: field,
      ...(element.disabled_if !== undefined ? { disabled_if: element.disabled_if } : {}),
    });
  });
  return {
    type: "column",
    id,
    gap: typeof element.gap === "string" ? element.gap : "sm",
    children,
    ...(element.visible_if !== undefined ? { visible_if: element.visible_if } : {}),
  };
}

function compilePaths(element: ManifestElement, id: string): ManifestElement {
  const field = element.bind;
  const shared = element.disabled_if !== undefined ? { disabled_if: element.disabled_if } : {};
  const buttons: ManifestElement[] = [];
  if (element.files !== false) {
    buttons.push({
      type: "file_select_button",
      id: `${id}__add_file`,
      name: typeof element.file_label === "string" ? element.file_label : "Add file",
      bind: field,
      ...(typeof element.accept === "string" ? { accept: element.accept } : {}),
      ...shared,
    });
  }
  if (element.folders !== false) {
    buttons.push({
      type: "file_select_button",
      id: `${id}__add_folder`,
      name: typeof element.folder_label === "string" ? element.folder_label : "Add folder",
      accept_directory: true,
      bind: field,
      ...shared,
    });
  }
  const children: ManifestElement[] = [];
  if (typeof element.label === "string" && element.label) {
    children.push({ type: "text", id: `${id}__label`, name: element.label, variant: "subtitle" });
  }
  children.push(
    { type: "row", id: `${id}__buttons`, gap: "sm", children: buttons },
    {
      type: "table",
      id: `${id}__list`,
      bind: field,
      removable: true,
      label: "Path",
      empty_text: typeof element.empty_text === "string" ? element.empty_text : "Nothing selected yet.",
      ...shared,
    },
  );
  return {
    type: "column",
    id,
    gap: "sm",
    children,
    ...(element.visible_if !== undefined ? { visible_if: element.visible_if } : {}),
  };
}

function selectionTemplate(value: unknown, selectionPath: string): unknown {
  return typeof value === "string" ? value.replaceAll("selection.count", `${selectionPath}.length`) : value;
}

function compileTableActions(
  element: ManifestElement,
  id: string,
  context: TabContext,
  state: CompileState,
): ManifestElement[] {
  const key = element.key as string;
  const selectionPath = `${SELECTION_KEY}.${id}`;
  const selectAction = `select:${id}`;
  state.selections[id] = [];
  state.interactions.push({
    id: selectAction,
    on: selectAction,
    steps: [{ type: "append_remove", key: selectionPath, value: "{{event.value}}", from: "event.checked" }],
  });

  const columns = asRecords(element.columns).map((column) => {
    const copy = { ...column };
    delete copy.transmit;
    return column.key === key ? { ...copy, transmit: true } : copy;
  });
  if (!columns.some((column) => column.key === key)) {
    columns.push({ key, label: key, hide: true, transmit: true });
  }

  const table: ManifestElement = {
    ...element,
    id,
    columns,
    selectable: true,
    selected: selectionPath,
    action: selectAction,
  };
  delete table.key;
  delete table.actions;

  const buttons: ManifestElement[] = [];
  const errors: ManifestElement[] = [];
  asRecords(element.actions).forEach((action, index) => {
    const fn = action.call as string;
    const send = action.send as string;
    const buttonId = uniqueId(`${id}__${slug(typeof action.name === "string" ? action.name : fn)}`, state);
    const errorKey = `${ERRORS_KEY}.${buttonId}`;
    const step: ManifestStep = {
      type: "execute_function",
      fn,
      key: fn,
      errorKey,
      returnType: "json",
      fields: { ...Object.fromEntries(context.fields.map((field) => [field, field])), [send]: selectionPath },
    };
    if (isRecord(action.with)) step.with = action.with;
    const steps: ManifestStep[] = [
      { type: "set", key: errorKey, value: "" },
      { type: "set", key: fn, value: null },
      step,
    ];
    if (typeof element.from === "string" && element.from) {
      steps.push({ type: "remove_matching", key: element.from, from: `${fn}.processed`, field: key });
    }
    steps.push({ type: "set", key: selectionPath, value: [] }, ...loadSteps(context, fn));
    state.errors[buttonId] = "";
    state.interactions.push({ id: `action:${buttonId}`, on: `action:${buttonId}`, steps });

    const button: ManifestElement = {
      type: "button",
      id: buttonId,
      name: selectionTemplate(action.name ?? fn, selectionPath),
      action: `action:${buttonId}`,
      disabled_if: `!${selectionPath}`,
      variant: action.variant ?? (index === 0 ? "primary" : "secondary"),
    };
    for (const field of ACTION_TEMPLATED_FIELDS.filter((field) => field !== "name")) {
      if (action[field] !== undefined) button[field] = selectionTemplate(action[field], selectionPath);
    }
    if (action.irreversible !== undefined) button.irreversible = action.irreversible;
    buttons.push(button);
    errors.push(errorText(buttonId, errorKey));
  });

  return [table, { type: "row", id: `${id}__actions`, gap: "sm", children: buttons }, ...errors];
}

function compileElements(
  elements: ManifestElement[],
  path: string,
  context: TabContext,
  state: CompileState,
): ManifestElement[] {
  return elements.flatMap((element, index) => {
    const id = uniqueId(
      typeof element.id === "string" && element.id ? slug(element.id) : `${path}_${index + 1}`,
      state,
    );
    let compiled: ManifestElement = { ...element, id };

    if (typeof element.field === "string" && FIELD_NAME.test(element.field)) {
      compiled.bind = element.field;
      delete compiled.field;
      delete compiled.default;
    }

    const load = typeof compiled.load === "string" && FIELD_NAME.test(compiled.load) ? compiled.load : undefined;
    delete compiled.load;

    compiled = mapNested(compiled, (list) => compileElements(list, id, context, state));

    let output: ManifestElement[];
    if (compiled.type === "checkboxes") {
      output = [compileCheckboxes(compiled, id)];
    } else if (compiled.type === "paths") {
      output = [compilePaths(compiled, id)];
    } else if (compiled.type === "button" && typeof compiled.call === "string" && compiled.call) {
      output = compileButtonCall(compiled, id, context, state);
    } else if (compiled.type === "table" && Array.isArray(compiled.actions) && typeof compiled.key === "string") {
      output = compileTableActions(compiled, id, context, state);
    } else {
      output = [compiled];
    }

    if (load) output.push(errorText(`${id}__load`, loadErrorKey(load)));
    return output;
  });
}

function collectTabFields(
  elements: ManifestElement[],
  location: string,
  fieldOwners: Map<string, string>,
  tabName: string,
  issues: ManifestIssue[],
): string[] {
  const allowed = new Set<string>(FIELD_ELEMENT_TYPES);
  const fields: string[] = [];
  walk(elements, location, (element, here) => {
    if (element.field === undefined) {
      if (element.type === "checkboxes" || element.type === "paths") {
        issues.push({ severity: "error", location: here, message: `\`${element.type}\` needs a \`field\` to store the chosen values in.` });
      }
      return;
    }
    if (typeof element.field !== "string" || !FIELD_NAME.test(element.field)) {
      issues.push({
        severity: "error",
        location: here,
        message: `\`field\` must be a plain name such as "target" (letters, digits, _), got ${JSON.stringify(element.field)}.`,
      });
      return;
    }
    if (element.type === "file_select") {
      issues.push({
        severity: "error",
        location: here,
        message: "`file_select` only knows the file name, not its full path; use `type = \"paths\"` to let the user pick files or folders.",
      });
      return;
    }
    if (typeof element.type !== "string" || !allowed.has(element.type)) {
      issues.push({
        severity: "error",
        location: here,
        message: `\`field\` is not supported on ${JSON.stringify(element.type)}; use it on ${FIELD_ELEMENT_TYPES.join(", ")}.`,
      });
      return;
    }
    if (element.type === "checkboxes" && asRecords(element.options).length === 0) {
      issues.push({
        severity: "error",
        location: here,
        message: "`checkboxes` needs `options`, a list of { value = ..., label = ... }.",
      });
    }
    const owner = fieldOwners.get(element.field);
    if (owner !== undefined) {
      issues.push({
        severity: "error",
        location: here,
        message: `field "${element.field}" is already used in tab "${owner}"; each field name must be unique in the plugin.`,
      });
      return;
    }
    fieldOwners.set(element.field, tabName);
    fields.push(element.field);
  });
  return fields;
}

function isFunctionName(value: unknown): value is string {
  return typeof value === "string" && FIELD_NAME.test(value);
}

function checkTableActions(element: ManifestElement, here: string, issues: ManifestIssue[], calls: string[]) {
  if (element.actions === undefined) {
    if (element.key !== undefined) {
      issues.push({ severity: "warning", location: here, message: "`key` is only used by table `actions`; rows are not selectable without them." });
    }
    return;
  }
  if (element.type !== "table") {
    issues.push({ severity: "error", location: here, message: "`actions` is only supported on tables." });
    return;
  }
  if (typeof element.key !== "string" || !element.key) {
    issues.push({
      severity: "error",
      location: here,
      message: "a table with `actions` needs `key`, the column that identifies a row (such as \"path\").",
    });
    return;
  }
  if (!Array.isArray(element.actions) || asRecords(element.actions).length !== element.actions.length) {
    issues.push({ severity: "error", location: here, message: "`actions` must be a list of { name, call, send }." });
    return;
  }
  asRecords(element.actions).forEach((action, index) => {
    const where = `${here} › action #${index + 1}`;
    if (!isFunctionName(action.call)) {
      issues.push({ severity: "error", location: where, message: `\`call\` must be the name of a plugin function, got ${JSON.stringify(action.call)}.` });
      return;
    }
    if (!isFunctionName(action.send)) {
      issues.push({
        severity: "error",
        location: where,
        message: `\`send\` must name the argument that receives the selected keys (such as "paths"), got ${JSON.stringify(action.send)}.`,
      });
      return;
    }
    if (action.with !== undefined && !isRecord(action.with)) {
      issues.push({ severity: "error", location: where, message: "`with` must be a table of values, such as { mode = \"fast\" }." });
    }
    calls.push(action.call);
  });
}

function collectCalls(elements: ManifestElement[], location: string, issues: ManifestIssue[]): { calls: string[]; loads: string[] } {
  const calls: string[] = [];
  const loads: string[] = [];
  walk(elements, location, (element, here) => {
    if (element.load !== undefined) {
      if (isFunctionName(element.load)) {
        if (!loads.includes(element.load)) loads.push(element.load);
      } else {
        issues.push({ severity: "error", location: here, message: `\`load\` must be the name of a plugin function, got ${JSON.stringify(element.load)}.` });
      }
    }
    checkTableActions(element, here, issues, calls);
    if (element.call === undefined) {
      if (element.with !== undefined) {
        issues.push({ severity: "warning", location: here, message: "`with` is ignored without `call`." });
      }
      return;
    }
    if (element.type !== "button") {
      issues.push({ severity: "error", location: here, message: "`call` is only supported on buttons." });
      return;
    }
    if (!isFunctionName(element.call)) {
      issues.push({
        severity: "error",
        location: here,
        message: `\`call\` must be the name of a plugin function, got ${JSON.stringify(element.call)}.`,
      });
      return;
    }
    if (element.with !== undefined && !isRecord(element.with)) {
      issues.push({
        severity: "error",
        location: here,
        message: "`with` must be a table of values, such as { mode = \"fast\" }.",
      });
    }
    calls.push(element.call);
  });
  return { calls, loads };
}

function checkNames(
  fieldOwners: Map<string, string>,
  functions: Set<string>,
  userStore: Record<string, unknown>,
  issues: ManifestIssue[],
) {
  const owners = new Map<string, string>();
  for (const field of fieldOwners.keys()) owners.set(field, `field "${field}"`);
  for (const fn of functions) {
    const existing = owners.get(fn);
    if (existing) {
      issues.push({
        severity: "error",
        location: "manifest",
        message: `${existing} has the same name as the function "${fn}", whose result is stored under "${fn}"; rename the field.`,
      });
    } else {
      owners.set(fn, `the result of "${fn}"`);
    }
  }
  for (const [reserved, purpose] of [[ERRORS_KEY, "errors"], [SELECTION_KEY, "table selections"]]) {
    const owner = owners.get(reserved);
    if (owner) {
      issues.push({ severity: "error", location: "manifest", message: `"${reserved}" is reserved for ${purpose}; rename ${owner}.` });
    }
    owners.set(reserved, purpose);
  }
  for (const [key, owner] of owners) {
    if (key in userStore) {
      issues.push({
        severity: "error",
        location: "[store]",
        message: `"${key}" is already used by ${owner}; remove it from [store] or rename it.`,
      });
    }
  }
}

export function compileManifestV2<T extends ManifestV2Shape>(manifest: T): { manifest: ManifestShape; issues: ManifestIssue[] } {
  const issues: ManifestIssue[] = [];
  const rawTabs = Array.isArray(manifest.tabs) ? (manifest.tabs as unknown[]) : [];

  if (Array.isArray(manifest.ui?.sections) && manifest.ui.sections.length > 0) {
    issues.push({
      severity: "warning",
      location: "manifest",
      message: "[[ui.sections]] is ignored when the manifest uses [[tabs]].",
    });
  }

  const tabs: { name: string; title?: string; elements: ManifestElement[]; location: string }[] = [];
  const seenNames = new Set<string>();
  rawTabs.forEach((raw, index) => {
    const location = `tab #${index + 1}`;
    if (!isRecord(raw) || typeof raw.name !== "string" || !raw.name.trim()) {
      issues.push({ severity: "error", location, message: "every [[tabs]] entry needs a `name`." });
      return;
    }
    if (seenNames.has(raw.name)) {
      issues.push({
        severity: "error",
        location: `tab "${raw.name}"`,
        message: `tab "${raw.name}" is declared twice; its second copy is not shown.`,
      });
      return;
    }
    seenNames.add(raw.name);
    tabs.push({
      name: raw.name,
      title: typeof raw.title === "string" ? raw.title : undefined,
      elements: asElements(raw.elements),
      location: `tab "${raw.name}"`,
    });
  });

  const fieldOwners = new Map<string, string>();
  const tabFields = tabs.map((tab) => collectTabFields(tab.elements, tab.location, fieldOwners, tab.name, issues));
  const tabCalls = tabs.map((tab) => collectCalls(tab.elements, tab.location, issues));
  const functions = new Set(tabCalls.flatMap(({ calls, loads }) => [...calls, ...loads]));
  const userStore = isRecord(manifest.store) ? manifest.store : {};
  checkNames(fieldOwners, functions, userStore, issues);

  const state: CompileState = {
    store: {},
    errors: {},
    selections: {},
    interactions: [],
    usedIds: new Set(),
  };

  tabs.forEach((tab) => {
    walk(tab.elements, tab.location, (element) => {
      if (typeof element.field === "string" && fieldOwners.has(element.field) && !(element.field in state.store)) {
        state.store[element.field] = fieldDefault(element);
      }
    });
  });
  for (const fn of functions) {
    if (!(fn in state.store)) state.store[fn] = null;
  }

  const loads = [...new Set(tabCalls.flatMap((calls) => calls.loads))];
  for (const fn of loads) {
    state.usedIds.add(`load_${fn}`);
    state.errors[`load_${fn}`] = "";
  }

  const contexts: TabContext[] = tabs.map((_, index) => ({ fields: tabFields[index], loads: tabCalls[index].loads }));
  const sections: ManifestSection[] = tabs.map((tab, index) => {
    const id = uniqueId(slug(tab.name), state);
    return {
      id,
      tab: tab.name,
      title: tab.title ?? "",
      contents: compileElements(tab.elements, id, contexts[index], state),
    };
  });

  const openSteps = contexts.flatMap((context) => loadSteps(context));
  const opening: ManifestInteraction[] = openSteps.length > 0 ? [{ id: "load:open", on: OPEN_ACTION, steps: openSteps }] : [];

  const compiled: ManifestShape & Record<string, unknown> = {
    ...manifest,
    plugin: { ...(isRecord(manifest.plugin) ? manifest.plugin : {}), tabs: tabs.map((tab) => tab.name) },
    ui: { sections },
    store: { ...userStore, ...state.store, [ERRORS_KEY]: state.errors, [SELECTION_KEY]: state.selections },
    interactions: [
      ...opening,
      ...state.interactions,
      ...(Array.isArray(manifest.interactions) ? manifest.interactions : []),
    ],
  };
  delete compiled.tabs;

  return { manifest: compiled, issues };
}

export function prepareManifest<T extends ManifestShape>(raw: T): { manifest: T; issues: ManifestIssue[] } {
  if (!isManifestV2(raw)) {
    return { manifest: expandCallShorthands(raw), issues: validateManifest(raw) };
  }
  const { manifest, issues } = compileManifestV2(raw);
  return {
    manifest: expandCallShorthands(manifest) as T,
    issues: [...issues, ...validateManifest(manifest)],
  };
}
