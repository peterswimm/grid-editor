"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { validateBindings } = require("../lib/bindings");
const { ContextResolver } = require("../lib/resolver");
const { buildContextScript, pageFor } = require("../lib/script");

function resolve(contexts, state, fallback = { name: "desktop" }) {
  const { document, problems } = validateBindings({ contexts, fallback });
  assert.deepEqual(problems, []);
  return new ContextResolver(document).resolve(state);
}

test("a context switch is one script", () => {
  const resolved = resolve(
    [{ name: "live", match: { app: "Live" }, midi: { channel: 2, base: 64 } }],
    { app: "Live" },
  );
  const script = buildContextScript(resolved, { dx: 0, dy: 0 });

  assert.equal(script.split("\n")[0], 'ctx_set(1,"live")');
  assert.match(script, /midi_auto_ch=function\(self\) return 2%16 end/);
  assert.match(
    script,
    /midi_auto_p1=function\(self\) return \(64\+self:ind\(\)\)%128 end/,
  );
  assert.equal(script.split("\n").at(-1), "ctx_feedback()");
});

test("the MIDI overrides are always emitted, so contexts cannot leak into each other", () => {
  const contexts = [
    { name: "live", match: { app: "Live" }, midi: { channel: 2, base: 64 } },
    { name: "plain", match: { app: "Mail" } },
  ];
  const pinned = buildContextScript(resolve(contexts, { app: "Live" }), {
    dx: 0,
    dy: 0,
  });
  const plain = buildContextScript(resolve(contexts, { app: "Mail" }), {
    dx: 0,
    dy: 0,
  });

  for (const fn of ["midi_auto_ch", "midi_auto_cmd", "midi_auto_p1"]) {
    assert.match(pinned, new RegExp(`${fn}=function`), `${fn} in pinned`);
    assert.match(plain, new RegExp(`${fn}=function`), `${fn} in plain`);
  }
  // The unpinned context restores the firmware's position-derived defaults.
  assert.match(plain, /\(gmy\(\)\*4\+gpc\(\)\)%16/);
  assert.match(plain, /\(32\+gmx\(\)\*16\+self:ind\(\)\)%128/);
});

test("per-module overrides produce different scripts per address", () => {
  const resolved = resolve(
    [
      {
        name: "live",
        match: { app: "Live" },
        midi: { channel: 0 },
        modules: { "1,0": { midi: { channel: 5 } } },
      },
    ],
    { app: "Live" },
  );

  assert.match(
    buildContextScript(resolved, { dx: 0, dy: 0 }),
    /midi_auto_ch=function\(self\) return 0%16 end/,
  );
  assert.match(
    buildContextScript(resolved, { dx: 1, dy: 0 }),
    /midi_auto_ch=function\(self\) return 5%16 end/,
  );
});

test("pinned elements become a lookup table", () => {
  const resolved = resolve(
    [{ name: "live", match: { app: "Live" }, elements: { 3: 80 } }],
    { app: "Live" },
  );
  const script = buildContextScript(resolved, { dx: 0, dy: 0 });
  assert.match(script, /local _ctx_p1=\{\[3\]=80\}/);
});

test("actions default to the page/element/event file the firmware scans at boot", () => {
  const resolved = resolve(
    [
      {
        name: "live",
        match: { app: "Live" },
        page: 1,
        actions: [
          { element: 3, event: 0 },
          { element: 4, event: 2, file: "ctx/jog.cfg" },
        ],
      },
    ],
    { app: "Live" },
  );
  const script = buildContextScript(resolved, { dx: 0, dy: 0 });
  assert.match(script, /action_set\(3,0,"01\/03\/00\.cfg"\)/);
  assert.match(script, /action_set\(4,2,"ctx\/jog\.cfg"\)/);
});

test("the fallback context still produces a complete script", () => {
  const resolved = resolve([{ name: "live", match: { app: "Live" } }], {
    app: "Mail",
  });
  const script = buildContextScript(resolved, { dx: 0, dy: 0 });
  assert.match(script, /^ctx_set\(0,"desktop"\)/);
  assert.match(script, /ctx_feedback\(\)$/);
});

test("pageFor reports the context's page and nothing when it does not care", () => {
  const withPage = resolve([{ name: "a", match: { app: "A" }, page: 2 }], {
    app: "A",
  });
  const without = resolve([{ name: "b", match: { app: "B" } }], { app: "B" });
  assert.equal(pageFor(withPage, { dx: 0, dy: 0 }), 2);
  assert.equal(pageFor(without, { dx: 0, dy: 0 }), undefined);
});

test("a context name with a quote cannot corrupt the payload", () => {
  const resolved = resolve(
    [{ name: 'rituals "live"', match: { app: "Rituals" } }],
    { app: "Rituals" },
  );
  const script = buildContextScript(resolved, { dx: 0, dy: 0 });
  assert.match(script, /ctx_set\(1,"rituals \\"live\\""\)/);
});
