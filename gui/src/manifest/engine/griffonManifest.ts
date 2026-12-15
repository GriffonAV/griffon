import { storePathKeys } from "./griffonSteps.ts";
import { VALUE_FORMATS, isValueFormat, parseCondition, templateExpressions } from "./griffonTemplate.ts";

export const OPEN_ACTION = "plugin:open";

const TEMPLATED_FIELDS = ["name", "description", "confirmation", "empty_text"];

export const GENERIC_ELEMENT_TYPES = [
  "text",
  "button",
  "group",
  "card",
  "column",
  "row",
  "divider",
  "badge",
  "checkbox",
  "input",
  "progress",
  "select",
  "switch",
  "table",
  "tabs",
  "file_select",
  "file_select_button",
] as const;

export const BUILTIN_PLUGIN_ELEMENT_TYPES = [
  "cleaner_candidate_list",
  "cleaner_delete_result",
  "cleaner_run_overview",
  "cleaner_file_type_selector",
  "cleaner_dry_run_toggle",
  "scanner_table",
  "scanner_target_table",
  "scanner_database_panel",
  "nmap_scan_results",
  "nmap_scan_form",
  "nmap_history",
] as const;

export const BINDABLE_ELEMENT_TYPES = [
  "input",
  "select",
  "switch",
  "checkbox",
  "file_select",
  "file_select_button",
  "table",
] as const;

export const STEP_TYPES = [
  "set",
  "append_remove",
  "remove_matching",
  "increment",
  "decrement",
  "toggle",
  "execute_function",
  "log",
] as const;

const WRITING_STEP_TYPES = new Set([
  "set",
  "append_remove",
  "remove_matching",
  "increment",
  "decrement",
  "toggle",
  "execute_function",
]);

export type ManifestElement = {
  type?: unknown;
  id?: unknown;
  action?: unknown;
  bind?: unknown;
  call?: unknown;
  args?: unknown;
  result?: unknown;
  error?: unknown;
  children?: unknown;
  tabs?: unknown;
  [key: string]: unknown;
};

export type ManifestStep = {
  type?: unknown;
  key?: unknown;
  fn?: unknown;
  errorKey?: unknown;
  [key: string]: unknown;
};

export type ManifestInteraction = {
  id?: unknown;
  on?: unknown;
  steps?: ManifestStep[];
};

export type ManifestSection = {
  id?: unknown;
  tab?: unknown;
  title?: unknown;
  contents?: ManifestElement[];
};

export type ManifestShape = {
  plugin?: { tabs?: unknown };
  ui?: { sections?: ManifestSection[] };
  store?: Record<string, unknown>;
  interactions?: ManifestInteraction[];
};

export type ManifestIssue = {
  severity: "error" | "warning";
  location: string;
  message: string;
};

type VisitedElement = {
  element: ManifestElement;
  location: string;
  path: string;
};

function elementLabel(element: ManifestElement, fallback: string): string {
  return typeof element.id === "string" && element.id ? `"${element.id}"` : fallback;
}

function childElements(element: ManifestElement): { element: ManifestElement; key: string }[] {
  const nested: { element: ManifestElement; key: string }[] = [];
  if (Array.isArray(element.children)) {
    element.children.forEach((child, index) => {
      if (child && typeof child === "object") {
        nested.push({ element: child as ManifestElement, key: `children.${index}` });
      }
    });
  }
  if (Array.isArray(element.tabs)) {
    element.tabs.forEach((tab, tabIndex) => {
      const children = tab && typeof tab === "object" ? (tab as { children?: unknown }).children : undefined;
      if (Array.isArray(children)) {
        children.forEach((child, index) => {
          if (child && typeof child === "object") {
            nested.push({ element: child as ManifestElement, key: `tabs.${tabIndex}.children.${index}` });
          }
        });
      }
    });
  }
  return nested;
}

function visitElements(manifest: ManifestShape): VisitedElement[] {
  const visited: VisitedElement[] = [];

  function visit(element: ManifestElement, location: string, path: string) {
    visited.push({ element, location, path });
    childElements(element).forEach(({ element: child, key }, index) => {
      visit(
        child,
        `${location} › element ${elementLabel(child, `#${index + 1}`)}`,
        `${path}.${key}`,
      );
    });
  }

  (manifest.ui?.sections ?? []).forEach((section, sectionIndex) => {
    const sectionName = typeof section.id === "string" ? `"${section.id}"` : `#${sectionIndex + 1}`;
    (section.contents ?? []).forEach((element, index) => {
      visit(
        element,
        `section ${sectionName} › element ${elementLabel(element, `#${index + 1}`)}`,
        `${sectionIndex}.${index}`,
      );
    });
  });

  return visited;
}

function callStep(element: ManifestElement): ManifestStep {
  return {
    type: "execute_function",
    fn: element.call,
    ...(typeof element.args === "string" ? { from: element.args } : {}),
    ...(Array.isArray(element.args) ? { args: element.args } : {}),
    ...(typeof element.result === "string" ? { key: element.result } : {}),
    ...(typeof element.error === "string" ? { errorKey: element.error } : {}),
    returnType: "json",
  };
}

function mapElements(
  element: ManifestElement,
  path: string,
  transform: (element: ManifestElement, path: string) => ManifestElement,
): ManifestElement {
  const mapped = { ...transform(element, path) };
  if (Array.isArray(element.children)) {
    mapped.children = element.children.map((child, index) =>
      child && typeof child === "object"
        ? mapElements(child as ManifestElement, `${path}.children.${index}`, transform)
        : child,
    );
  }
  if (Array.isArray(element.tabs)) {
    mapped.tabs = element.tabs.map((tab, tabIndex) => {
      if (!tab || typeof tab !== "object") return tab;
      const children = (tab as { children?: unknown }).children;
      if (!Array.isArray(children)) return tab;
      return {
        ...tab,
        children: children.map((child, index) =>
          child && typeof child === "object"
            ? mapElements(child as ManifestElement, `${path}.tabs.${tabIndex}.children.${index}`, transform)
            : child,
        ),
      };
    });
  }
  return mapped;
}

export function expandCallShorthands<T extends ManifestShape>(manifest: T): T {
  const generated: ManifestInteraction[] = [];

  const sections = (manifest.ui?.sections ?? []).map((section, sectionIndex) => ({
    ...section,
    contents: (section.contents ?? []).map((element, index) =>
      mapElements(element, `${sectionIndex}.${index}`, (current, path) => {
        if (typeof current.call !== "string" || !current.call) return current;
        const action =
          typeof current.action === "string" && current.action ? current.action : `call:${path}`;
        generated.push({ id: `call:${path}`, on: action, steps: [callStep(current)] });
        return { ...current, action };
      }),
    ),
  }));

  if (generated.length === 0) return manifest;

  return {
    ...manifest,
    ui: { ...manifest.ui, sections },
    interactions: [...generated, ...(manifest.interactions ?? [])],
  } as T;
}

function lookup(root: unknown, keys: string[]): { status: "found" | "missing" | "runtime" } {
  let current: unknown = root;
  for (const key of keys) {
    if (current === null || typeof current !== "object") {
      return { status: "runtime" };
    }
    if (!(key in (current as object))) {
      return { status: "missing" };
    }
    current = (current as Record<string, unknown>)[key];
  }
  return { status: "found" };
}

function checkWritePath(
  store: Record<string, unknown>,
  path: unknown,
  field: string,
  location: string,
  allowNewKey: boolean,
  issues: ManifestIssue[],
) {
  if (path === undefined) return;
  const keys = storePathKeys(path);
  if (!keys) {
    issues.push({
      severity: "error",
      location,
      message: `\`${field}\` must be a store path such as "data.value", got ${JSON.stringify(path)}.`,
    });
    return;
  }
  const target = allowNewKey ? keys.slice(0, -1) : keys;
  if (lookup(store, target).status === "missing") {
    issues.push({
      severity: "warning",
      location,
      message: allowNewKey
        ? `\`${field}\` = "${path}": its parent object is not declared in [store], so this value is dropped until the parent exists.`
        : `\`${field}\` = "${path}" is not declared in [store], so writes to it are ignored until it exists.`,
    });
  }
}

function elementActions(element: ManifestElement): string[] {
  return Object.entries(element)
    .filter(([key, value]) => /action$/i.test(key) && typeof value === "string" && value)
    .map(([, value]) => value as string);
}

export function validateManifest(manifest: ManifestShape): ManifestIssue[] {
  const issues: ManifestIssue[] = [];
  const store = manifest.store ?? {};
  const knownTypes = new Set<string>([...GENERIC_ELEMENT_TYPES, ...BUILTIN_PLUGIN_ELEMENT_TYPES]);
  const genericTypes = new Set<string>(GENERIC_ELEMENT_TYPES);
  const bindableTypes = new Set<string>(BINDABLE_ELEMENT_TYPES);
  const stepTypes = new Set<string>(STEP_TYPES);
  const tabs = Array.isArray(manifest.plugin?.tabs) ? (manifest.plugin.tabs as unknown[]) : [];
  const interactions = manifest.interactions ?? [];
  const handledActions = new Set(
    interactions.map((interaction) => interaction.on).filter((on): on is string => typeof on === "string"),
  );
  const triggeredActions = new Set<string>([OPEN_ACTION]);
  let usesOnlyGenericElements = true;

  (manifest.ui?.sections ?? []).forEach((section, index) => {
    if (!tabs.includes(section.tab)) {
      const name = typeof section.id === "string" ? `"${section.id}"` : `#${index + 1}`;
      issues.push({
        severity: "error",
        location: `section ${name}`,
        message: `tab ${JSON.stringify(section.tab)} is not listed in [plugin] tabs, so this section is never shown.`,
      });
    }
  });

  for (const { element, location } of visitElements(manifest)) {
    const type = element.type;
    if (typeof type !== "string" || !knownTypes.has(type)) {
      issues.push({
        severity: "error",
        location,
        message: `unknown element type ${JSON.stringify(type)}; it is not rendered. Known types: ${GENERIC_ELEMENT_TYPES.join(", ")}.`,
      });
      continue;
    }
    if (!genericTypes.has(type)) usesOnlyGenericElements = false;

    for (const field of ["visible_if", "disabled_if"]) {
      const condition = element[field];
      if (condition === undefined) continue;
      const parsed = typeof condition === "string" ? parseCondition(condition) : "must be a condition string.";
      if (typeof parsed === "string") {
        issues.push({ severity: "error", location, message: `\`${field}\` ${parsed}` });
      }
    }

    for (const field of TEMPLATED_FIELDS) {
      const template = element[field];
      if (typeof template !== "string") continue;
      for (const { format } of templateExpressions(template)) {
        if (format !== undefined && !isValueFormat(format)) {
          issues.push({
            severity: "warning",
            location,
            message: `unknown format "${format}" in \`${field}\`; the raw value is shown. Known formats: ${VALUE_FORMATS.join(", ")}.`,
          });
        }
      }
    }

    if (Array.isArray(element.columns)) {
      for (const column of element.columns as Array<Record<string, unknown>>) {
        const format = column?.format;
        if (format !== undefined && (typeof format !== "string" || !isValueFormat(format))) {
          issues.push({
            severity: "warning",
            location,
            message: `column ${JSON.stringify(column?.key)} has unknown format ${JSON.stringify(format)}; the raw value is shown. Known formats: ${VALUE_FORMATS.join(", ")}.`,
          });
        }
      }
    }

    if (element.bind !== undefined) {
      if (!bindableTypes.has(type)) {
        issues.push({
          severity: "warning",
          location,
          message: `\`bind\` has no effect on "${type}"; it is supported on ${BINDABLE_ELEMENT_TYPES.join(", ")}.`,
        });
      } else {
        checkWritePath(store, element.bind, "bind", location, false, issues);
      }
    }

    const hasCall = element.call !== undefined;
    if (hasCall) {
      if (typeof element.call !== "string" || !element.call) {
        issues.push({ severity: "error", location, message: "`call` must be the name of a plugin function." });
      }
      if (element.args !== undefined && typeof element.args !== "string" && !Array.isArray(element.args)) {
        issues.push({
          severity: "error",
          location,
          message: "`args` must be a store path (string) or a list of literal arguments.",
        });
      }
      checkWritePath(store, element.result, "result", location, false, issues);
      checkWritePath(store, element.error, "error", location, true, issues);
    } else {
      for (const field of ["args", "result", "error"]) {
        if (element[field] !== undefined) {
          issues.push({ severity: "warning", location, message: `\`${field}\` is ignored without \`call\`.` });
        }
      }
    }

    for (const action of elementActions(element)) {
      triggeredActions.add(action);
      if (!handledActions.has(action) && !(hasCall && action === element.action)) {
        issues.push({
          severity: "warning",
          location,
          message: `action "${action}" has no [[interactions]] entry with on = "${action}", so it does nothing.`,
        });
      }
    }
  }

  interactions.forEach((interaction, index) => {
    const name = typeof interaction.id === "string" ? `"${interaction.id}"` : `#${index + 1}`;
    const location = `interaction ${name}`;

    if (typeof interaction.on !== "string" || !interaction.on) {
      issues.push({ severity: "error", location, message: "`on` must name the action that runs this interaction." });
    } else if (usesOnlyGenericElements && !triggeredActions.has(interaction.on)) {
      issues.push({
        severity: "warning",
        location,
        message: `no element triggers action "${interaction.on}", so this interaction never runs.`,
      });
    }

    (interaction.steps ?? []).forEach((step, stepIndex) => {
      const stepLocation = `${location} › step ${stepIndex + 1}`;
      if (typeof step.type !== "string" || !stepTypes.has(step.type)) {
        issues.push({
          severity: "error",
          location: stepLocation,
          message: `unknown step type ${JSON.stringify(step.type)}. Known types: ${STEP_TYPES.join(", ")}.`,
        });
        return;
      }
      if (step.type === "execute_function" && (typeof step.fn !== "string" || !step.fn)) {
        issues.push({ severity: "error", location: stepLocation, message: "`fn` must name the plugin function to call." });
      }
      if (WRITING_STEP_TYPES.has(step.type)) {
        if (step.type !== "execute_function" && step.key === undefined) {
          issues.push({ severity: "error", location: stepLocation, message: `\`key\` is required for "${step.type}".` });
        }
        checkWritePath(store, step.key, "key", stepLocation, false, issues);
      }
      if (step.type === "execute_function") {
        checkWritePath(store, step.errorKey, "errorKey", stepLocation, true, issues);
      }
    });
  });

  return issues;
}

export function bindableInputValue(raw: string, inputType: unknown): string | number | null {
  if (inputType !== "number") return raw;
  if (raw.trim() === "") return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : raw;
}
