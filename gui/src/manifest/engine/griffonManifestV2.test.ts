import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parse } from "smol-toml";
import { compileManifestV2, isManifestV2, prepareManifest, type ManifestV2Shape } from "./griffonManifestV2.ts";
import { buildCallObject } from "./griffonSteps.ts";
import type { ManifestElement, ManifestShape } from "./griffonManifest.ts";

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
  assert.deepEqual(manifest.store, { target: "", recursive: false, mode: "fast", archives: true, errors: {} });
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
  assert.match(messages([{ name: "A", elements: [] }, { name: "A", elements: [] }])[0], /^error: tab "A" is declared twice/);
});

test("the plugin template manifest compiles without issues", () => {
  const raw = parse(readFileSync(new URL("../../../../plugins/plugin_template/libplugin_template.toml", import.meta.url), "utf8")) as ManifestShape;
  assert.equal(isManifestV2(raw), true);
  const { manifest, issues } = prepareManifest(raw);
  assert.deepEqual(issues, []);
  assert.deepEqual(manifest.store, { name: "", greet: null, errors: { main_2: "" } });
});
