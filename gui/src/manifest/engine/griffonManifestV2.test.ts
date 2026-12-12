import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse } from "smol-toml";
import { compileManifestV2, isManifestV2, prepareManifest, type ManifestV2Shape } from "./griffonManifestV2.ts";
import { appendSelectedPaths, buildCallObject, checkboxBoundUpdate, isCheckboxChecked, removeAt } from "./griffonSteps.ts";
import { tableColumns, tableRows } from "./griffonTable.ts";
import { OPEN_ACTION, type ManifestElement, type ManifestShape } from "./griffonManifest.ts";

const plugin = { name: "Demo", id: "x", uuid: "x", version: "1", author: "a", description: "d" };

function v2(tabs: unknown[], extra: Record<string, unknown> = {}): ManifestV2Shape {
  return { plugin, tabs, ...extra } as ManifestV2Shape;
}

function contents(manifest: ManifestShape, section = 0): ManifestElement[] {
  return manifest.ui?.sections?.[section]?.contents ?? [];
}

test("only manifests with [[tabs]] use the v2 compiler", () => {
  assert.equal(isManifestV2(v2([{ name: "Main", elements: [] }])), true);
  assert.equal(isManifestV2({ plugin: { tabs: ["main"] }, ui: { sections: [] } }), false);
  assert.equal(isManifestV2({ plugin, tabs: [] }), false);
});

test("sections manifests go through the existing pipeline unchanged", () => {
  const raw = { plugin: { tabs: ["main"] }, ui: { sections: [{ id: "s", tab: "main", contents: [{ type: "text", id: "t" }] }] }, store: {} };
  const { manifest, issues } = prepareManifest(raw);
  assert.equal(manifest, raw);
  assert.deepEqual(issues, []);
});

test("tabs become sections and fields become store entries with defaults", () => {
  const { manifest, issues } = compileManifestV2(
    v2([
      {
        name: "Scan",
        title: "Scan files",
        elements: [
          { type: "input", field: "target", label: "Target" },
          { type: "checkbox", field: "recursive" },
          { type: "select", field: "mode", options: [{ value: "fast", label: "Fast" }, { value: "deep", label: "Deep" }] },
          { type: "row", children: [{ type: "switch", field: "archives", default: true }] },
        ],
      },
      { name: "About", elements: [{ type: "text", name: "Hello" }] },
    ]),
  );
  assert.deepEqual(issues, []);
  assert.deepEqual(manifest.plugin?.tabs, ["Scan", "About"]);
  assert.deepEqual(
    manifest.ui?.sections?.map((s) => [s.id, s.tab, s.title]),
    [["scan", "Scan", "Scan files"], ["about", "About", ""]],
  );
  assert.deepEqual(manifest.store, { target: "", recursive: false, mode: "fast", archives: true, errors: {}, selection: {} });
  const [input, , , row] = contents(manifest);
  assert.equal(input.bind, "target");
  assert.equal(input.field, undefined);
  assert.equal((row.children as ManifestElement[])[0].bind, "archives");
  assert.ok(contents(manifest).every((element) => typeof element.id === "string" && element.id));
});

test("a call button sends its tab's fields plus `with`, stores the result under the function name and shows errors", () => {
  const { manifest, issues } = compileManifestV2(
    v2([
      {
        name: "Main",
        elements: [
          { type: "input", field: "name" },
          { type: "button", id: "go", name: "Greet", call: "greet", with: { polite: true } },
        ],
      },
      { name: "Other", elements: [{ type: "input", field: "unrelated" }] },
    ]),
  );
  assert.deepEqual(issues, []);
  const [, button, errorText] = contents(manifest);
  assert.equal(button.call, undefined);
  assert.equal(button.with, undefined);
  assert.equal(button.action, "call:go");
  assert.deepEqual(errorText, {
    type: "text",
    id: "go__error",
    name: "{{errors.go}}",
    variant: "caption",
    tone: "danger",
    visible_if: "errors.go",
  });
  assert.deepEqual(manifest.interactions, [
    {
      id: "call:go",
      on: "call:go",
      steps: [
        { type: "set", key: "errors.go", value: "" },
        {
          type: "execute_function",
          fn: "greet",
          key: "greet",
          errorKey: "errors.go",
          returnType: "json",
          fields: { name: "name" },
          with: { polite: true },
        },
      ],
    },
  ]);
  assert.equal(manifest.store?.greet, null);
  assert.deepEqual(manifest.store?.errors, { go: "" });
});

test("call objects resolve fields from the store and keep `with` literals", () => {
  const store: Record<string, unknown> = { name: "Ada", paths: ["/a"] };
  const literal = { paths: ["##/download"] };
  const sent = buildCallObject({ fields: { name: "name", paths: "paths" }, with: literal }, (path) => store[path]);
  assert.deepEqual(sent, { name: "Ada", paths: ["##/download"] });
  assert.notEqual(sent.paths, literal.paths);
});

test("explicit [store] and [[interactions]] still work next to generated ones", () => {
  const { manifest, issues } = compileManifestV2(
    v2([{ name: "Main", elements: [{ type: "button", id: "go", call: "run", action: "after_run" }] }], {
      store: { counter: 0 },
      interactions: [{ id: "count", on: "after_run", steps: [{ type: "increment", key: "counter" }] }],
    }),
  );
  assert.deepEqual(issues, []);
  assert.equal(manifest.store?.counter, 0);
  assert.deepEqual(
    manifest.interactions?.map((interaction) => interaction.on),
    ["after_run", "after_run"],
  );
  assert.equal(manifest.interactions?.[0].steps?.[1].fn, "run");
});

test("compiled manifests pass the existing validator", () => {
  const { issues } = prepareManifest(
    v2([
      {
        name: "Main",
        elements: [
          { type: "input", field: "name" },
          { type: "button", call: "greet", disabled_if: "!name" },
          { type: "text", name: "{{greet.message}}", visible_if: "greet" },
        ],
      },
    ]) as ManifestShape,
  );
  assert.deepEqual(issues, []);
});

test("name collisions and misuse are reported", () => {
  const messages = (tabs: unknown[], extra?: Record<string, unknown>) =>
    compileManifestV2(v2(tabs, extra)).issues.map((issue) => `${issue.severity}: ${issue.message}`);

  assert.match(messages([{ name: "A", elements: [{ type: "input", field: "x" }] }, { name: "B", elements: [{ type: "input", field: "x" }] }])[0], /^error: field "x" is already used in tab "A"/);
  assert.match(messages([{ name: "A", elements: [{ type: "input", field: "scan" }, { type: "button", call: "scan" }] }])[0], /^error: field "scan" has the same name as the function "scan"/);
  assert.match(messages([{ name: "A", elements: [{ type: "input", field: "errors" }] }])[0], /^error: "errors" is reserved/);
  assert.match(messages([{ name: "A", elements: [{ type: "input", field: "x" }] }], { store: { x: 1 } })[0], /^error: "x" is already used by field "x"/);
  assert.match(messages([{ name: "A", elements: [{ type: "input", field: "a.b" }] }])[0], /^error: `field` must be a plain name/);
  assert.match(messages([{ name: "A", elements: [{ type: "text", field: "x" }] }])[0], /^error: `field` is not supported on "text"/);
  assert.match(messages([{ name: "A", elements: [{ type: "text", call: "x" }] }])[0], /^error: `call` is only supported on buttons/);
  assert.match(messages([{ name: "A", elements: [{ type: "button", call: "x", with: 3 }] }])[0], /^error: `with` must be a table/);
  assert.match(messages([{ elements: [] }])[0], /^error: every \[\[tabs\]\] entry needs a `name`/);
  assert.match(messages([{ name: "A", elements: [{ type: "input", field: "selection" }] }])[0], /^error: "selection" is reserved/);
  assert.match(messages([{ name: "A", elements: [{ type: "checkboxes", field: "x" }] }])[0], /^error: `checkboxes` needs `options`/);
  assert.match(messages([{ name: "A", elements: [{ type: "checkboxes", options: [{ value: 1 }] }] }])[0], /^error: `checkboxes` needs a `field`/);
  assert.match(messages([{ name: "A", elements: [{ type: "text", load: "a.b" }] }])[0], /^error: `load` must be the name of a plugin function/);
  assert.match(messages([{ name: "A", elements: [{ type: "file_select", field: "f" }] }])[0], /^error: `file_select` only knows the file name/);
  assert.match(messages([{ name: "A", elements: [{ type: "paths" }] }])[0], /^error: `paths` needs a `field`/);
  assert.match(messages([{ name: "A", elements: [{ type: "table", actions: [{ call: "x", send: "paths" }] }] }])[0], /^error: a table with `actions` needs `key`/);
  assert.match(messages([{ name: "A", elements: [{ type: "table", key: "path", actions: [{ call: "x" }] }] }])[0], /^error: `send` must name the argument/);
  assert.match(messages([{ name: "A", elements: [{ type: "text", actions: [] }] }])[0], /^error: `actions` is only supported on tables/);
  assert.match(messages([{ name: "A", elements: [{ type: "table", key: "path" }] }])[0], /^warning: `key` is only used by table `actions`/);
  assert.match(messages([{ name: "A", elements: [] }, { name: "A", elements: [] }])[0], /^error: tab "A" is declared twice/);
});

test("the plugin template manifest compiles without issues", () => {
  const raw = parse(readFileSync(new URL("../../../../plugins/plugin_template/libplugin_template.toml", import.meta.url), "utf8")) as ManifestShape;
  assert.equal(isManifestV2(raw), true);
  const { manifest, issues } = prepareManifest(raw);
  assert.deepEqual(issues, []);
  assert.deepEqual(manifest.store, { name: "", greet: null, errors: { main_2: "" }, selection: {} });
});

test("checkboxes store the chosen option values in one list field", () => {
  const { manifest, issues } = compileManifestV2(
    v2([
      {
        name: "Main",
        elements: [
          {
            type: "checkboxes",
            id: "kinds",
            field: "kinds",
            label: "Kinds",
            default: ["a"],
            options: [{ value: "a", label: "A" }, { value: "b", label: "B" }],
          },
        ],
      },
    ]),
  );
  assert.deepEqual(issues, []);
  assert.deepEqual(manifest.store?.kinds, ["a"]);
  assert.deepEqual(contents(manifest)[0], {
    type: "column",
    id: "kinds",
    gap: "sm",
    children: [
      { type: "text", id: "kinds__label", name: "Kinds", variant: "subtitle" },
      { type: "checkbox", id: "kinds__1", label: "A", value: "a", bind: "kinds" },
      { type: "checkbox", id: "kinds__2", label: "B", value: "b", bind: "kinds" },
    ],
  });
});

test("a checkbox with a value adds it to or removes it from its bound list", () => {
  assert.equal(isCheckboxChecked(["a", "b"], "a"), true);
  assert.equal(isCheckboxChecked(["b"], "a"), false);
  assert.equal(isCheckboxChecked(true), true);
  assert.deepEqual(checkboxBoundUpdate(["b"], "a", true), ["b", "a"]);
  assert.deepEqual(checkboxBoundUpdate(["a", "b"], "a", true), ["a", "b"]);
  assert.deepEqual(checkboxBoundUpdate(["a", "b"], "a", false), ["b"]);
  assert.deepEqual(checkboxBoundUpdate(undefined, "a", true), ["a"]);
  assert.equal(checkboxBoundUpdate(false, undefined, true), true);
});

test("load calls a function when the plugin opens and again after other calls in its tab", () => {
  const { manifest, issues } = compileManifestV2(
    v2([
      {
        name: "History",
        elements: [
          { type: "input", field: "limit" },
          { type: "table", id: "entries", load: "list", from: "list.items", columns: [{ key: "name", label: "Name" }] },
          { type: "button", id: "clear", call: "clear_all" },
          { type: "button", id: "refresh", call: "list" },
        ],
      },
      { name: "Other", elements: [{ type: "button", id: "other_btn", call: "other" }] },
    ]),
  );
  assert.deepEqual(issues, []);
  const loadStep = { type: "execute_function", fn: "list", key: "list", errorKey: "errors.load_list", returnType: "json", fields: { limit: "limit" } };
  const byId = Object.fromEntries((manifest.interactions ?? []).map((interaction) => [interaction.id, interaction]));
  assert.equal(byId["load:open"].on, OPEN_ACTION);
  assert.deepEqual(byId["load:open"].steps, [loadStep]);
  assert.deepEqual(byId["call:clear"].steps?.at(-1), loadStep);
  assert.equal(byId["call:refresh"].steps?.length, 2);
  assert.equal(byId["call:other_btn"].steps?.length, 2);
  assert.equal(manifest.store?.list, null);
  assert.deepEqual(manifest.store?.errors, { load_list: "", clear: "", refresh: "", other_btn: "" });
  assert.deepEqual(contents(manifest)[2], {
    type: "text",
    id: "entries__load__error",
    name: "{{errors.load_list}}",
    variant: "caption",
    tone: "danger",
    visible_if: "errors.load_list",
  });
});

test("table actions send the selected keys, drop processed rows, clear the selection and reload", () => {
  const { manifest, issues } = compileManifestV2(
    v2([
      {
        name: "Quarantine",
        elements: [
          {
            type: "table",
            id: "items",
            load: "q_list",
            from: "q_list.items",
            key: "file",
            columns: [{ key: "path", label: "Path", transmit: true }],
            actions: [
              { name: "Restore", call: "q_restore", send: "file_name", confirmation: "Restore {{selection.count}} file(s)?" },
              { name: "Delete", call: "q_delete", send: "file_name", irreversible: true, with: { force: true } },
            ],
          },
        ],
      },
    ]),
  );
  assert.deepEqual(issues, []);
  const [table, actions, restoreError] = contents(manifest);
  assert.deepEqual(table.columns, [
    { key: "path", label: "Path" },
    { key: "file", label: "file", hide: true, transmit: true },
  ]);
  assert.equal(table.selectable, true);
  assert.equal(table.selected, "selection.items");
  assert.equal(table.action, "select:items");
  assert.equal(table.key, undefined);
  assert.equal(table.actions, undefined);
  assert.deepEqual(actions.children, [
    {
      type: "button",
      id: "items__restore",
      name: "Restore",
      action: "action:items__restore",
      disabled_if: "!selection.items",
      variant: "default",
      confirmation: "Restore {{selection.items.length}} file(s)?",
    },
    {
      type: "button",
      id: "items__delete",
      name: "Delete",
      action: "action:items__delete",
      disabled_if: "!selection.items",
      variant: "secondary",
      irreversible: true,
    },
  ]);
  assert.equal(restoreError.name, "{{errors.items__restore}}");
  assert.deepEqual(manifest.store?.selection, { items: [] });

  const byId = Object.fromEntries((manifest.interactions ?? []).map((interaction) => [interaction.id, interaction]));
  assert.deepEqual(byId["select:items"].steps, [
    { type: "append_remove", key: "selection.items", value: "{{event.value}}", from: "event.checked" },
  ]);
  assert.deepEqual(byId["action:items__delete"].steps, [
    { type: "set", key: "errors.items__delete", value: "" },
    { type: "set", key: "q_delete", value: null },
    {
      type: "execute_function",
      fn: "q_delete",
      key: "q_delete",
      errorKey: "errors.items__delete",
      returnType: "json",
      fields: { file_name: "selection.items" },
      with: { force: true },
    },
    { type: "remove_matching", key: "q_list.items", from: "q_delete.processed", field: "file" },
    { type: "set", key: "selection.items", value: [] },
    { type: "execute_function", fn: "q_list", key: "q_list", errorKey: "errors.load_q_list", returnType: "json" },
  ]);
});

test("a full list-and-act manifest passes the existing validator", () => {
  const { issues } = prepareManifest(
    v2([
      {
        name: "Scan",
        elements: [
          { type: "checkboxes", field: "threats", default: ["all"], options: [{ value: "all", label: "All" }, { value: "apt", label: "APT" }] },
          { type: "paths", field: "paths", label: "Targets" },
          { type: "button", call: "scan", disabled_if: "!paths" },
          { type: "text", visible_if: "scan", name: "{{scan.total | number}} scanned" },
          {
            type: "table",
            from: "scan.threats",
            key: "path",
            columns: [{ key: "path", label: "Path" }],
            actions: [{ name: "Quarantine", call: "quarantine", send: "paths", confirmation: "Quarantine {{selection.count}}?" }],
          },
        ],
      },
      {
        name: "Quarantine",
        elements: [
          { type: "table", load: "q_list", from: "q_list.quarantined_items", key: "quarantine_name", columns: [{ key: "original_path", label: "Path" }], actions: [{ name: "Restore", call: "q_restore", send: "file_name" }] },
        ],
      },
    ]) as ManifestShape,
  );
  assert.deepEqual(issues, []);
});

test("paths lets the user pick files and folders into one list field", () => {
  const { manifest, issues } = compileManifestV2(
    v2([{ name: "Main", elements: [{ type: "paths", id: "targets", field: "paths", label: "Targets", folders: false, accept: ".log" }] }]),
  );
  assert.deepEqual(issues, []);
  assert.deepEqual(manifest.store?.paths, []);
  assert.deepEqual(contents(manifest)[0], {
    type: "column",
    id: "targets",
    gap: "sm",
    children: [
      { type: "text", id: "targets__label", name: "Targets", variant: "subtitle" },
      {
        type: "row",
        id: "targets__buttons",
        gap: "sm",
        children: [{ type: "file_select_button", id: "targets__add_file", name: "Add file", bind: "paths", accept: ".log" }],
      },
      { type: "table", id: "targets__list", bind: "paths", removable: true, label: "Path", empty_text: "Nothing selected yet." },
    ],
  });
});

test("picked paths are appended once and rows can be removed", () => {
  assert.deepEqual(appendSelectedPaths(["/a"], ["/b", "/a", "/c"]), ["/a", "/b", "/c"]);
  assert.equal(appendSelectedPaths("", ["/a", "/b"]), "/b");
  assert.deepEqual(removeAt(["/a", "/b", "/c"], 1), ["/a", "/c"]);
  assert.deepEqual(tableRows(["/a", "/b"]), [{ value: "/a" }, { value: "/b" }]);
  assert.deepEqual(tableColumns(undefined, ["/a"], "Path"), [{ key: "value", label: "Path" }]);
  assert.deepEqual(tableColumns([{ key: "path", label: "P" }], ["/a"], "Path"), [{ key: "path", label: "P" }]);
  assert.deepEqual(tableColumns(undefined, [{ path: "/a" }], "Path"), []);
});
