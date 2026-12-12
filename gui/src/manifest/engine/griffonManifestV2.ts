import {
  BINDABLE_ELEMENT_TYPES,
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

const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export type ManifestV2Tab = {
  name?: unknown;
  title?: unknown;
  elements?: unknown;
};

export type ManifestV2Shape = ManifestShape & {
  tabs?: unknown;
};

type TabContext = {
  tab: string;
  location: string;
  fields: string[];
};

type CompileState = {
  issues: ManifestIssue[];
  store: Record<string, unknown>;
  errors: Record<string, string>;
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

function fieldDefault(element: ManifestElement): unknown {
  if ("default" in element) {
    return isRecord(element.default) || Array.isArray(element.default)
      ? structuredClone(element.default)
      : element.default;
  }
  switch (element.type) {
    case "checkbox":
    case "switch":
      return false;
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
  };
  if (context.fields.length > 0) {
    step.fields = Object.fromEntries(context.fields.map((field) => [field, field]));
  }
  if (isRecord(element.with)) {
    step.with = element.with;
  }
  state.errors[id] = "";
  state.interactions.push({
    id: `call:${id}`,
    on: action,
    steps: [{ type: "set", key: errorKey, value: "" }, step],
  });

  const compiled: ManifestElement = { ...element, id, action };
  delete compiled.call;
  delete compiled.with;
  return [
    compiled,
    {
      type: "text",
      id: `${id}__error`,
      name: `{{${errorKey}}}`,
      variant: "caption",
      tone: "danger",
      visible_if: errorKey,
    },
  ];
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

    compiled = mapNested(compiled, (list) => compileElements(list, id, context, state));

    if (compiled.type === "button" && typeof compiled.call === "string" && compiled.call) {
      return compileButtonCall(compiled, id, context, state);
    }
    return [compiled];
  });
}

function collectTabFields(
  elements: ManifestElement[],
  location: string,
  fieldOwners: Map<string, string>,
  tabName: string,
  issues: ManifestIssue[],
): string[] {
  const bindable = new Set<string>(BINDABLE_ELEMENT_TYPES);
  const fields: string[] = [];
  walk(elements, location, (element, here) => {
    if (element.field === undefined) return;
    if (typeof element.field !== "string" || !FIELD_NAME.test(element.field)) {
      issues.push({
        severity: "error",
        location: here,
        message: `\`field\` must be a plain name such as "target" (letters, digits, _), got ${JSON.stringify(element.field)}.`,
      });
      return;
    }
    if (typeof element.type !== "string" || !bindable.has(element.type)) {
      issues.push({
        severity: "error",
        location: here,
        message: `\`field\` is not supported on ${JSON.stringify(element.type)}; use it on ${BINDABLE_ELEMENT_TYPES.join(", ")}.`,
      });
      return;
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

function collectCalls(elements: ManifestElement[], location: string, issues: ManifestIssue[]): string[] {
  const calls: string[] = [];
  walk(elements, location, (element, here) => {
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
    if (typeof element.call !== "string" || !FIELD_NAME.test(element.call)) {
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
  return calls;
}

export function compileManifestV2<T extends ManifestV2Shape>(manifest: T): { manifest: ManifestShape; issues: ManifestIssue[] } {
  const issues: ManifestIssue[] = [];
  const rawTabs = Array.isArray(manifest.tabs) ? (manifest.tabs as unknown[]) : [];

  if (manifest.ui !== undefined && Array.isArray(manifest.ui?.sections) && manifest.ui.sections.length > 0) {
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
  const calls = new Set(tabs.flatMap((tab) => collectCalls(tab.elements, tab.location, issues)));

  const userStore = isRecord(manifest.store) ? manifest.store : {};
  const owners = new Map<string, string>();
  for (const field of fieldOwners.keys()) owners.set(field, `field "${field}"`);
  for (const fn of calls) {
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
  const reservedOwner = owners.get(ERRORS_KEY);
  if (reservedOwner) {
    issues.push({
      severity: "error",
      location: "manifest",
      message: `"${ERRORS_KEY}" is reserved for button errors; rename ${reservedOwner}.`,
    });
  }
  owners.set(ERRORS_KEY, "button errors");
  for (const [key, owner] of owners) {
    if (key in userStore) {
      issues.push({
        severity: "error",
        location: "[store]",
        message: `"${key}" is already used by ${owner}; remove it from [store] or rename it.`,
      });
    }
  }

  const state: CompileState = {
    issues,
    store: {},
    errors: {},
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
  for (const fn of calls) {
    if (!(fn in state.store)) state.store[fn] = null;
  }

  const sections: ManifestSection[] = tabs.map((tab, index) => {
    const id = uniqueId(slug(tab.name), state);
    return {
      id,
      tab: tab.name,
      title: tab.title ?? "",
      contents: compileElements(tab.elements, id, { tab: tab.name, location: tab.location, fields: tabFields[index] }, state),
    };
  });

  const compiled: ManifestShape & Record<string, unknown> = {
    ...manifest,
    plugin: { ...(isRecord(manifest.plugin) ? manifest.plugin : {}), tabs: tabs.map((tab) => tab.name) },
    ui: { sections },
    store: { ...userStore, ...state.store, [ERRORS_KEY]: state.errors },
    interactions: [...state.interactions, ...(Array.isArray(manifest.interactions) ? manifest.interactions : [])],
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
