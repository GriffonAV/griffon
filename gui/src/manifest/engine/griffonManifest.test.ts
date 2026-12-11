import { test } from "node:test";
import assert from "node:assert/strict";
import {
  bindableInputValue,
  expandCallShorthands,
  validateManifest,
  type ManifestIssue,
  type ManifestShape,
} from "./griffonManifest.ts";

function manifestWith(contents: unknown[], extra: Partial<ManifestShape> = {}): ManifestShape {
  return {
    plugin: { tabs: ["main"] },
    ui: { sections: [{ id: "main_section", tab: "main", contents: contents as never }] },
    store: {
      data: { request: { target: "" }, result: { message: "" }, error: "", placeholder: "" },
    },
    interactions: [],
    ...extra,
  };
}

function messages(issues: ManifestIssue[]): string[] {
  return issues.map((issue) => `${issue.severity}: ${issue.location}: ${issue.message}`);
}

test("a button call becomes an execute_function interaction on a generated action", () => {
  const manifest = manifestWith([
    {
      type: "button",
      id: "scan",
      name: "Scan",
      call: "scan",
      args: "data.request",
      result: "data.result",
      error: "data.error",
    },
  ]);

  const expanded = expandCallShorthands(manifest);
  const button = expanded.ui?.sections?.[0].contents?.[0];

  assert.equal(button?.action, "call:0.0");
  assert.deepEqual(expanded.interactions, [
    {
      id: "call:0.0",
      on: "call:0.0",
      steps: [
        {
          type: "execute_function",
          fn: "scan",
          from: "data.request",
          key: "data.result",
          errorKey: "data.error",
          returnType: "json",
        },
      ],
    },
  ]);
  assert.equal(manifest.ui?.sections?.[0].contents?.[0].action, undefined);
});

test("a call on an element with an action runs before that action's interactions", () => {
  const existing = { id: "after", on: "custom.run", steps: [{ type: "log", key: "data.result" }] };
  const expanded = expandCallShorthands(
    manifestWith([{ type: "button", id: "run", action: "custom.run", call: "run", args: ["a", "b"] }], {
      interactions: [existing],
    }),
  );

  assert.equal(expanded.ui?.sections?.[0].contents?.[0].action, "custom.run");
  assert.deepEqual(expanded.interactions?.[0].steps, [
    { type: "execute_function", fn: "run", args: ["a", "b"], returnType: "json" },
  ]);
  assert.deepEqual(expanded.interactions?.[1], existing);
});

test("calls nested in containers and tabs are expanded with distinct actions", () => {
  const expanded = expandCallShorthands(
    manifestWith([
      {
        type: "row",
        id: "row",
        children: [
          { type: "button", id: "a", call: "first" },
          { type: "text", id: "t", name: "x" },
        ],
      },
      {
        type: "tabs",
        id: "tabs",
        tabs: [{ label: "One", value: "one", children: [{ type: "button", id: "b", call: "second" }] }],
      },
    ]),
  );

  const contents = expanded.ui?.sections?.[0].contents ?? [];
  const row = contents[0] as { children: { action?: string }[] };
  const tabs = contents[1] as { tabs: { children: { action?: string }[] }[] };
  assert.equal(row.children[0].action, "call:0.0.children.0");
  assert.equal(row.children[1].action, undefined);
  assert.equal(tabs.tabs[0].children[0].action, "call:0.1.tabs.0.children.0");
  assert.deepEqual(
    expanded.interactions?.map((interaction) => interaction.steps?.[0].fn),
    ["first", "second"],
  );
});

test("a manifest without calls is returned unchanged", () => {
  const manifest = manifestWith([{ type: "text", id: "t", name: "hello" }]);
  assert.equal(expandCallShorthands(manifest), manifest);
});

test("a consistent manifest using bind and call has no issues", () => {
  const issues = validateManifest(
    manifestWith([
      { type: "input", id: "target", bind: "data.request.target" },
      { type: "button", id: "scan", call: "scan", args: "data.request", result: "data.result", error: "data.error" },
      { type: "text", id: "message", name: "{{data.result.message}}" },
    ]),
  );
  assert.deepEqual(messages(issues), []);
});

test("unknown element types and hidden sections are errors", () => {
  const manifest = manifestWith([{ type: "texte", id: "typo" }]);
  manifest.ui?.sections?.push({ id: "orphan", tab: "missing", contents: [] });

  assert.deepEqual(
    validateManifest(manifest).map((issue) => [issue.severity, issue.location]),
    [
      ["error", 'section "orphan"'],
      ["error", 'section "main_section" › element "typo"'],
    ],
  );
});

test("bind and result paths missing from the store are reported", () => {
  const issues = validateManifest(
    manifestWith([
      { type: "input", id: "target", bind: "selected_file" },
      { type: "button", id: "scan", call: "scan", result: "data.nope", error: "missing.error" },
    ]),
  );
  assert.deepEqual(
    issues.map((issue) => [issue.severity, issue.message.split(" ")[0] + " " + issue.message.split(" ")[2]]),
    [
      ["warning", '`bind` "selected_file"'],
      ["warning", '`result` "data.nope"'],
      ["warning", '`error` "missing.error":'],
    ],
  );
});

test("paths under a placeholder filled by a plugin call are not reported", () => {
  const issues = validateManifest(
    manifestWith([{ type: "button", id: "remove", action: "remove" }], {
      interactions: [
        {
          id: "remove_rows",
          on: "remove",
          steps: [{ type: "remove_matching", key: "data.placeholder.threats", from: "data.request" }],
        },
      ],
    }),
  );
  assert.deepEqual(messages(issues), []);
});

test("bind on an element that cannot bind is reported", () => {
  const issues = validateManifest(manifestWith([{ type: "text", id: "t", name: "x", bind: "data.error" }]));
  assert.equal(issues.length, 1);
  assert.match(issues[0].message, /has no effect on "text"/);
});

test("actions without handlers and interactions without triggers are reported", () => {
  const issues = validateManifest(
    manifestWith([{ type: "button", id: "press", action: "press.me" }], {
      interactions: [{ id: "lonely", on: "never.fired", steps: [] }],
    }),
  );
  assert.deepEqual(
    issues.map((issue) => issue.location),
    ['section "main_section" › element "press"', 'interaction "lonely"'],
  );
});

test("untriggered interactions are not reported when built-in plugin components emit actions", () => {
  const issues = validateManifest(
    manifestWith([{ type: "nmap_history", id: "history" }], {
      interactions: [{ id: "refresh", on: "nmap.refresh_history", steps: [] }],
    }),
  );
  assert.deepEqual(messages(issues), []);
});

test("invalid steps are errors", () => {
  const issues = validateManifest(
    manifestWith([{ type: "button", id: "go", action: "go" }], {
      interactions: [
        {
          id: "broken",
          on: "go",
          steps: [{ type: "sett", key: "data.error" }, { type: "execute_function" }, { type: "set" }],
        },
      ],
    }),
  );
  assert.deepEqual(
    issues.map((issue) => [issue.severity, issue.location]),
    [
      ["error", 'interaction "broken" › step 1'],
      ["error", 'interaction "broken" › step 2'],
      ["error", 'interaction "broken" › step 3'],
    ],
  );
});

test("call options without call and malformed call fields are reported", () => {
  const issues = validateManifest(
    manifestWith([
      { type: "button", id: "a", result: "data.result" },
      { type: "button", id: "b", call: 3, args: { bad: true } },
    ]),
  );
  assert.deepEqual(
    issues.map((issue) => [issue.severity, issue.message]),
    [
      ["warning", "`result` is ignored without `call`."],
      ["error", "`call` must be the name of a plugin function."],
      ["error", "`args` must be a store path (string) or a list of literal arguments."],
    ],
  );
});

test("number inputs store numbers, other inputs store text", () => {
  assert.equal(bindableInputValue("42", "number"), 42);
  assert.equal(bindableInputValue("4.5", "number"), 4.5);
  assert.equal(bindableInputValue("", "number"), null);
  assert.equal(bindableInputValue("42", "text"), "42");
  assert.equal(bindableInputValue("42", undefined), "42");
});
