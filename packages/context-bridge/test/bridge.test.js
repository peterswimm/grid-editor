"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { Bridge } = require("../lib/bridge");

function harness({ bindings = {}, debounceMs = 0 } = {}) {
  const calls = { lua: [], pages: [], logs: [] };
  const bridge = new Bridge({
    transport: {
      executeLua: (script, address) => calls.lua.push({ script, address }),
      changePage: (page) => calls.pages.push(page),
    },
    log: (message) => calls.logs.push(message),
    timers: {
      // Apply synchronously; tracker.test.js covers the debounce itself.
      setTimer: (fn) => {
        fn();
        return 0;
      },
      clearTimer: () => {},
    },
  });
  bridge.loadBindings({ settings: { debounceMs }, ...bindings });
  return { bridge, calls };
}

const LIVE_AND_RESOLVE = {
  contexts: [
    { name: "live", match: { app: "Live" }, page: 1, midi: { channel: 0 } },
    {
      name: "resolve",
      match: { app: "Resolve" },
      page: 2,
      midi: { channel: 3 },
    },
  ],
  fallback: { name: "desktop", page: 0 },
};

test("a focus change pushes a page and a script", () => {
  const { bridge, calls } = harness({ bindings: LIVE_AND_RESOLVE });
  bridge.setDesktopState({ app: "Live" });

  assert.deepEqual(calls.pages, [1]);
  assert.equal(calls.lua.length, 1);
  assert.match(calls.lua[0].script, /ctx_set\(1,"live"\)/);
});

test("with no module known yet, the first switch broadcasts", () => {
  const { bridge, calls } = harness({ bindings: LIVE_AND_RESOLVE });
  bridge.setDesktopState({ app: "Live" });
  assert.deepEqual(calls.lua[0].address, { dx: -127, dy: -127 });
});

test("once modules say hello, each gets its own script", () => {
  const { bridge, calls } = harness({
    bindings: {
      contexts: [
        {
          name: "live",
          match: { app: "Live" },
          midi: { channel: 0 },
          modules: { "1,0": { midi: { channel: 5 } } },
        },
      ],
    },
  });

  bridge.handleReport(["hi", 1], { dx: 0, dy: 0 });
  bridge.handleReport(["hi", 1], { dx: 1, dy: 0 });
  calls.lua.length = 0;

  bridge.setDesktopState({ app: "Live" });

  assert.equal(calls.lua.length, 2);
  const byAddress = new Map(
    calls.lua.map((c) => [`${c.address.dx},${c.address.dy}`, c.script]),
  );
  assert.match(
    byAddress.get("0,0"),
    /midi_auto_ch=function\(self\) return 0%16 end/,
  );
  assert.match(
    byAddress.get("1,0"),
    /midi_auto_ch=function\(self\) return 5%16 end/,
  );
});

test("a module that says hello is re-sent the current context on its own", () => {
  const { bridge, calls } = harness({ bindings: LIVE_AND_RESOLVE });
  bridge.setDesktopState({ app: "Live" });
  calls.lua.length = 0;
  calls.pages.length = 0;

  // Boot, reconnect or page load — the module has lost its context.
  bridge.handleReport(["hi", 1], { dx: 2, dy: 0 });

  assert.equal(calls.lua.length, 1);
  assert.deepEqual(calls.lua[0].address, { dx: 2, dy: 0 });
  assert.match(calls.lua[0].script, /ctx_set\(1,"live"\)/);
});

test("a context request is honoured before any focus has been seen", () => {
  const { bridge, calls } = harness({ bindings: LIVE_AND_RESOLVE });
  bridge.handleReport(["rq"], { dx: 0, dy: 0 });

  assert.equal(calls.lua.length, 1);
  assert.match(calls.lua[0].script, /ctx_set\(0,"desktop"\)/);
});

test("re-focusing the same app does not re-send", () => {
  const { bridge, calls } = harness({ bindings: LIVE_AND_RESOLVE });
  bridge.setDesktopState({ app: "Live" });
  bridge.setDesktopState({ app: "Live", title: "Session View" });
  bridge.setDesktopState({ app: "Live", title: "Arrangement View" });

  assert.equal(calls.lua.length, 1);
  assert.deepEqual(calls.pages, [1]);
});

test("a context with no page leaves the page alone", () => {
  const { bridge, calls } = harness({
    bindings: { contexts: [{ name: "live", match: { app: "Live" } }] },
  });
  bridge.setDesktopState({ app: "Live" });
  assert.deepEqual(calls.pages, []);
});

test("element reports reach listeners with the active context", () => {
  const { bridge } = harness({ bindings: LIVE_AND_RESOLVE });
  const seen = [];
  bridge.onElement((report, context) =>
    seen.push({ report, context: context?.name }),
  );

  bridge.setDesktopState({ app: "Live" });
  bridge.handleReport(["ev", 3, 0.75], { dx: 0, dy: 0 });

  assert.equal(seen.length, 1);
  assert.equal(seen[0].context, "live");
  assert.deepEqual(seen[0].report, {
    kind: "element",
    element: 3,
    value: 0.75,
    source: { dx: 0, dy: 0 },
  });
});

test("onElement returns an unsubscribe", () => {
  const { bridge } = harness({ bindings: LIVE_AND_RESOLVE });
  let count = 0;
  const off = bridge.onElement(() => ++count);
  bridge.handleReport(["ev", 1, 1]);
  off();
  bridge.handleReport(["ev", 1, 1]);
  assert.equal(count, 1);
});

test("a malformed report is logged and ignored", () => {
  const { bridge, calls } = harness({ bindings: LIVE_AND_RESOLVE });
  assert.equal(bridge.handleReport(["ev", "three"]), undefined);
  assert.equal(calls.lua.length, 0);
  assert.ok(calls.logs.some((line) => /malformed report/.test(line)));
});

test("reloading bindings reports problems and re-applies", () => {
  const { bridge, calls } = harness({ bindings: LIVE_AND_RESOLVE });
  bridge.setDesktopState({ app: "Live" });
  calls.lua.length = 0;

  const problems = bridge.loadBindings({
    contexts: [{ name: "live", match: { app: "Live" }, midi: { channel: 99 } }],
  });

  assert.ok(problems.some((p) => /midi\.channel/.test(p)));
  bridge.evaluate();
  assert.equal(calls.lua.length, 1);
});

test("invalidate makes an unchanged context re-apply", () => {
  const { bridge, calls } = harness({ bindings: LIVE_AND_RESOLVE });
  bridge.setDesktopState({ app: "Live" });
  bridge.evaluate();
  assert.equal(calls.lua.length, 1);

  bridge.invalidate();
  bridge.evaluate();
  assert.equal(calls.lua.length, 2);
});

test("an unmapped app falls back rather than leaving the last mapping in place", () => {
  const { bridge, calls } = harness({ bindings: LIVE_AND_RESOLVE });
  bridge.setDesktopState({ app: "Live" });
  bridge.setDesktopState({ app: "Mail" });

  assert.equal(bridge.context.name, "desktop");
  assert.deepEqual(calls.pages, [1, 0]);
  assert.match(calls.lua.at(-1).script, /ctx_set\(0,"desktop"\)/);
});

test("every applied context reaches context listeners", () => {
  const { bridge, calls } = harness({ bindings: LIVE_AND_RESOLVE });
  const seen = [];
  const off = bridge.onContext((resolved, addresses) =>
    seen.push({ name: resolved.name, targets: addresses.length }),
  );

  bridge.setDesktopState({ app: "Live" });
  bridge.setDesktopState({ app: "Resolve" });

  assert.deepEqual(seen, [
    { name: "live", targets: 1 },
    { name: "resolve", targets: 1 },
  ]);

  off();
  bridge.setDesktopState({ app: "Mail" });
  assert.equal(seen.length, 2);
  assert.ok(calls.lua.length > 2);
});

test("a module saying hello also notifies context listeners", () => {
  const { bridge } = harness({ bindings: LIVE_AND_RESOLVE });
  const seen = [];
  bridge.onContext((resolved) => seen.push(resolved.name));

  bridge.handleReport(["hi", 1], { dx: 0, dy: 0 });

  assert.deepEqual(seen, ["desktop"]);
});
