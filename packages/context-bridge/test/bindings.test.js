"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  behaviourFor,
  parseModuleSelector,
  validateBindings,
} = require("../lib/bindings");

test("the shipped example validates cleanly", () => {
  const example = JSON.parse(
    fs.readFileSync(
      path.join(__dirname, "..", "bindings.example.json"),
      "utf8",
    ),
  );
  const { document, problems } = validateBindings(example);
  assert.deepEqual(problems, []);
  assert.ok(document.contexts.length > 0);
});

test("an empty document is valid and yields only the fallback", () => {
  const { document, problems } = validateBindings({});
  assert.deepEqual(problems, []);
  assert.deepEqual(document.contexts, []);
  assert.equal(document.fallback.name, "desktop");
  assert.equal(document.settings.debounceMs, 150);
});

test("a non-object document is reported, not thrown", () => {
  for (const input of [null, 42, "bindings", []]) {
    const { problems } = validateBindings(input);
    assert.ok(problems.length > 0, JSON.stringify(input));
  }
});

test("a broken context is dropped but the rest survive", () => {
  const { document, problems } = validateBindings({
    contexts: [
      { name: "good", match: { app: "Live" } },
      { match: { app: "Nameless" } },
      { name: "also good", match: { app: "Resolve" } },
    ],
  });
  assert.deepEqual(
    document.contexts.map((c) => c.name),
    ["good", "also good"],
  );
  assert.equal(problems.length, 1);
  assert.match(problems[0], /name is required/);
});

test("a context with no match block is refused", () => {
  const { problems } = validateBindings({ contexts: [{ name: "orphan" }] });
  assert.ok(problems.some((p) => /match is required/.test(p)));
});

test("duplicate context names are refused", () => {
  const { document, problems } = validateBindings({
    contexts: [
      { name: "live", match: { app: "Live" } },
      { name: "live", match: { app: "Live 12" } },
    ],
  });
  assert.equal(document.contexts.length, 1);
  assert.ok(problems.some((p) => /used more than once/.test(p)));
});

test("unmatchable match fields are reported", () => {
  const { problems } = validateBindings({
    contexts: [{ name: "x", match: { pid: 42 } }],
  });
  assert.ok(problems.some((p) => /not a matchable field/.test(p)));
});

test("out-of-range midi values are reported", () => {
  const { problems } = validateBindings({
    contexts: [
      { name: "x", match: { app: "A" }, midi: { channel: 16, base: 200 } },
    ],
  });
  assert.ok(
    problems.some((p) => /midi\.channel must be an integer 0-15/.test(p)),
  );
  assert.ok(
    problems.some((p) => /midi\.base must be an integer 0-127/.test(p)),
  );
});

test("element maps must be indices to 7-bit values", () => {
  const { document, problems } = validateBindings({
    contexts: [
      { name: "x", match: { app: "A" }, elements: { 0: 10, bad: 1, 2: 999 } },
    ],
  });
  assert.deepEqual(document.contexts[0].elements, { 0: 10 });
  assert.equal(problems.length, 2);
});

test("actions need an element and an event", () => {
  const { document, problems } = validateBindings({
    contexts: [
      {
        name: "x",
        match: { app: "A" },
        actions: [
          { element: 3, event: 0 },
          { element: 3 },
          { element: -1, event: 0 },
        ],
      },
    ],
  });
  assert.deepEqual(document.contexts[0].actions, [
    { element: 3, event: 0, file: undefined },
  ]);
  assert.equal(problems.length, 2);
});

test("unknown keys are reported so typos do not sit silent", () => {
  const { problems } = validateBindings({
    contexts: [{ name: "x", match: { app: "A" }, pgae: 1 }],
  });
  assert.ok(problems.some((p) => /unknown key "pgae"/.test(p)));
});

test("debounce is bounded", () => {
  assert.ok(
    validateBindings({ settings: { debounceMs: -1 } }).problems.length > 0,
  );
  assert.equal(
    validateBindings({ settings: { debounceMs: 400 } }).document.settings
      .debounceMs,
    400,
  );
});

test("module selectors are dx,dy or *", () => {
  assert.deepEqual(parseModuleSelector("*"), { wildcard: true });
  assert.deepEqual(parseModuleSelector("1,0"), {
    wildcard: false,
    dx: 1,
    dy: 0,
  });
  assert.deepEqual(parseModuleSelector("-1, 2"), {
    wildcard: false,
    dx: -1,
    dy: 2,
  });
  assert.equal(parseModuleSelector("1;0"), undefined);
});

test("a bad module selector is reported", () => {
  const { problems } = validateBindings({
    contexts: [{ name: "x", match: { app: "A" }, modules: { left: {} } }],
  });
  assert.ok(problems.some((p) => /is not a module selector/.test(p)));
});

test("per-module page is refused because pages are chain-global", () => {
  const { problems } = validateBindings({
    contexts: [
      { name: "x", match: { app: "A" }, modules: { "1,0": { page: 2 } } },
    ],
  });
  assert.ok(problems.some((p) => /pages are chain-global/.test(p)));
});

test("module overrides layer over the context, exact selector last", () => {
  const { document, problems } = validateBindings({
    contexts: [
      {
        name: "x",
        match: { app: "A" },
        midi: { channel: 0, base: 32 },
        elements: { 0: 1 },
        modules: {
          "*": { midi: { base: 64 } },
          "1,0": { midi: { channel: 5 }, elements: { 1: 9 } },
        },
      },
    ],
  });
  assert.deepEqual(problems, []);
  const context = document.contexts[0];

  assert.deepEqual(behaviourFor(context, { dx: 0, dy: 0 }).midi, {
    channel: 0,
    base: 64,
  });
  assert.deepEqual(behaviourFor(context, { dx: 1, dy: 0 }).midi, {
    channel: 5,
    base: 64,
  });
  assert.deepEqual(behaviourFor(context, { dx: 1, dy: 0 }).elements, {
    0: 1,
    1: 9,
  });
});

test("behaviourFor tolerates a missing address and a bare context", () => {
  assert.deepEqual(behaviourFor({ name: "x" }, undefined), {});
});

test("announce needs a host and takes a default port", () => {
  const { document, problems } = validateBindings({
    settings: { announce: { host: "tulip.local" } },
  });
  assert.deepEqual(problems, []);
  assert.deepEqual(document.settings.announce, {
    host: "tulip.local",
    port: 9009,
  });
});

test("a malformed announce block is reported", () => {
  for (const announce of [
    { port: 9009 },
    { host: "" },
    { host: "x", port: 0 },
    "tulip.local",
  ]) {
    const { document, problems } = validateBindings({ settings: { announce } });
    assert.ok(problems.length > 0, JSON.stringify(announce));
    assert.equal(document.settings.announce, undefined);
  }
});

test("forwardElementsTo must be a package id", () => {
  assert.ok(
    validateBindings({ settings: { forwardElementsTo: 5 } }).problems.length >
      0,
  );
  assert.equal(
    validateBindings({ settings: { forwardElementsTo: "package-ableton-js" } })
      .document.settings.forwardElementsTo,
    "package-ableton-js",
  );
});
