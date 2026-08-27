"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const pkg = require("../index.js");

/**
 * The package debounces focus changes by whatever bindings.json asks for
 * (150 ms in the shipped example), so tests that drive focus have to let it
 * settle. The debounce itself is covered without waiting in tracker.test.js.
 */
const SETTLE_MS = 250;
const settle = () => new Promise((resolve) => setTimeout(resolve, SETTLE_MS));

/** Collects everything the package tries to tell the Editor. */
function fakeEditor() {
  const messages = [];
  return {
    messages,
    api: { sendMessageToEditor: (payload) => messages.push(payload) },
    of(type) {
      return messages.filter((m) => m.type === type);
    },
  };
}

test("focus reports are normalised across the shapes seen in the wild", () => {
  assert.deepEqual(
    pkg.normaliseFocus({
      owner: { name: "Ableton Live 12" },
      title: "Session",
    }),
    {
      app: "Ableton Live 12",
      title: "Session",
      path: undefined,
    },
  );
  assert.deepEqual(pkg.normaliseFocus({ app: "Resolve", path: "/x/y.drp" }), {
    app: "Resolve",
    title: undefined,
    path: "/x/y.drp",
  });
  assert.deepEqual(
    pkg.normaliseFocus({ appName: "Rituals", windowTitle: "Set A" }),
    {
      app: "Rituals",
      title: "Set A",
      path: undefined,
    },
  );
  assert.equal(
    pkg.normaliseFocus({
      window: { processName: "Live", title: "Arrangement" },
    }).app,
    "Live",
  );
});

test("a payload with nothing recognisable is ignored rather than guessed at", () => {
  for (const input of [undefined, null, 42, {}, { pid: 1 }, { app: 42 }]) {
    const focus = pkg.normaliseFocus(input);
    assert.ok(
      focus === undefined || focus.app === undefined,
      JSON.stringify(input),
    );
  }
});

test("loading the package announces itself and applies a context on focus", async () => {
  const editor = fakeEditor();
  await pkg.loadPackage(editor.api, undefined);

  try {
    await pkg.sendMessage({
      type: "active-window",
      data: { app: "Ableton Live 12" },
    });
    await settle();

    const scripts = editor.of("execute-lua-script");
    assert.ok(scripts.length > 0, "expected an immediate Lua script");
    assert.match(scripts.at(-1).script, /ctx_set\(\d+,"ableton\/session"\)/);
    assert.equal(scripts.at(-1).targetDx, -127);
    assert.deepEqual(
      editor.of("change-page").map((m) => m.num),
      [1],
    );
  } finally {
    await pkg.unloadPackage();
  }
});

test("an unlabelled window report is still treated as focus data", async () => {
  const editor = fakeEditor();
  await pkg.loadPackage(editor.api, undefined);

  try {
    await pkg.sendMessage({ owner: { name: "DaVinci Resolve 19" } });
    await settle();
    assert.match(
      editor.of("execute-lua-script").at(-1).script,
      /ctx_set\(\d+,"davinci"\)/,
    );
  } finally {
    await pkg.unloadPackage();
  }
});

test("a device report arrives as an array and is routed to the bridge", async () => {
  const editor = fakeEditor();
  await pkg.loadPackage(editor.api, undefined);

  try {
    const before = editor.of("execute-lua-script").length;
    // The package manager passes the reporting module's position alongside the
    // payload.
    await pkg.sendMessage(["hi", 1], { dx: 1, dy: 0 });

    const scripts = editor.of("execute-lua-script");
    assert.equal(scripts.length, before + 1);
    assert.equal(scripts.at(-1).targetDx, 1);
  } finally {
    await pkg.unloadPackage();
  }
});

test("state can be pushed in directly, for transport or layer sources", async () => {
  const editor = fakeEditor();
  await pkg.loadPackage(editor.api, undefined);

  try {
    await pkg.sendMessage({
      type: "context-bridge-set-state",
      state: { app: "DaVinci Resolve 19", layer: "color" },
    });
    await settle();
    assert.match(
      editor.of("execute-lua-script").at(-1).script,
      /ctx_set\(\d+,"davinci\/color"\)/,
    );
  } finally {
    await pkg.unloadPackage();
  }
});

test("unloading persists the desktop state", async () => {
  const editor = fakeEditor();
  await pkg.loadPackage(editor.api, undefined);
  await pkg.sendMessage({
    type: "active-window",
    data: { app: "Ableton Live 12" },
  });
  await settle();
  await pkg.unloadPackage();

  const persisted = editor.of("persist-data").at(-1);
  assert.deepEqual(persisted.data.state, {
    app: "Ableton Live 12",
    title: undefined,
    path: undefined,
  });
});

test("messages after unload are dropped instead of throwing", async () => {
  await pkg.unloadPackage();
  await assert.doesNotReject(
    pkg.sendMessage({ type: "active-window", data: { app: "Live" } }),
  );
  await assert.doesNotReject(pkg.sendMessage(["hi", 1]));
});

test("a refused page change is surfaced instead of vanishing", async () => {
  const editor = fakeEditor();
  await pkg.loadPackage(editor.api, undefined);

  try {
    await pkg.sendMessage([
      "page-change-failed",
      1,
      "Page switching is disabled while there are unsaved changes!",
    ]);

    const shown = editor.of("show-message").at(-1);
    assert.match(shown.message, /could not switch to page 2/);
    assert.match(shown.message, /unsaved changes/);
  } finally {
    await pkg.unloadPackage();
  }
});

test("other Editor replies are logged, not treated as malformed reports", async () => {
  const editor = fakeEditor();
  await pkg.loadPackage(editor.api, undefined);

  try {
    await pkg.sendMessage(["load-profile-done", 0, 0, 1]);
    const logs = editor.of("debug-error");
    assert.ok(logs.some((l) => /load-profile-done/.test(l.message)));
    assert.ok(!logs.some((l) => /malformed/.test(l.message)));
  } finally {
    await pkg.unloadPackage();
  }
});
