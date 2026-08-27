"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  BRIDGE_PACKAGE_ID,
  BRIDGE_PROTOCOL_VERSION,
  BROADCAST,
  BridgeLua,
  MidiAutoLua,
  ReportTag,
  actionFilePath,
  joinScripts,
  luaString,
  parseBridgeReport,
} = require("../lib/contract");

/**
 * These pin every string that crosses the wire. The canonical contract lives in
 * grid-protocol's src/device-bridge.ts; if that changes, these fail rather than
 * the hardware going quiet.
 */

test("package id and version are pinned", () => {
  assert.equal(BRIDGE_PACKAGE_ID, "context-bridge");
  assert.equal(BRIDGE_PROTOCOL_VERSION, 1);
});

test("report tags are pinned", () => {
  assert.deepEqual(
    { ...ReportTag },
    { HELLO: "hi", ELEMENT: "ev", REQUEST: "rq" },
  );
});

test("broadcast address matches the Editor's own chain-wide address", () => {
  assert.deepEqual({ ...BROADCAST }, { dx: -127, dy: -127 });
});

test("parses an element report as the firmware sends it", () => {
  // package_send("context-bridge","ev",3,0.5) -> JSON.parse("[...]") -> shift
  const payload = JSON.parse('["context-bridge","ev",3,0.5]');
  payload.shift();
  assert.deepEqual(parseBridgeReport(payload, { dx: 1, dy: 0 }), {
    kind: "element",
    element: 3,
    value: 0.5,
    source: { dx: 1, dy: 0 },
  });
});

test("parses hello and request", () => {
  assert.deepEqual(parseBridgeReport(["hi", 1]), {
    kind: "hello",
    version: 1,
    source: undefined,
  });
  assert.deepEqual(parseBridgeReport(["rq"]), {
    kind: "request",
    source: undefined,
  });
});

test("rejects malformed reports instead of throwing", () => {
  for (const args of [
    [],
    ["nope"],
    ["ev", 3],
    ["ev", 3, "loud"],
    ["ev", 3, NaN],
    undefined,
    "ev,3,4",
  ]) {
    assert.equal(parseBridgeReport(args), undefined, JSON.stringify(args));
  }
});

test("luaString escapes what would corrupt the JSON payload", () => {
  assert.equal(luaString('a"b'), '"a\\"b"');
  assert.equal(luaString("a\\b"), '"a\\\\b"');
  assert.equal(luaString("a\nb"), '"a\\nb"');
  assert.doesNotThrow(() => JSON.parse(`[${luaString('Rituals "live"')}]`));
});

test("action file paths follow the firmware's own init.lua layout", () => {
  // init.lua scans "%02x/%02x" directories for "%x%x.cfg" files.
  assert.equal(actionFilePath(0, 3, 0), "00/03/00.cfg");
  assert.equal(actionFilePath(1, 16, 10), "01/10/0a.cfg");
  assert.match(actionFilePath(3, 255, 255), /^03\/ff\/ff\.cfg$/);
});

test("command builders emit valid Lua calls", () => {
  assert.equal(
    BridgeLua.setContext(2, "ableton/session"),
    'ctx_set(2,"ableton/session")',
  );
  assert.equal(BridgeLua.pageLoad(3), "page_load(3)");
  assert.equal(
    BridgeLua.actionSet(3, 0, "00/03/00.cfg"),
    'action_set(3,0,"00/03/00.cfg")',
  );
  assert.equal(BridgeLua.requestHello(), "ctx_hello()");
  assert.equal(BridgeLua.applyFeedback(), "ctx_feedback()");
});

test("builders truncate fractional input rather than emitting invalid Lua", () => {
  assert.equal(BridgeLua.pageLoad(2.9), "page_load(2)");
  assert.equal(BridgeLua.setContext(1.5, "x"), 'ctx_set(1,"x")');
});

test("midi_auto overrides reproduce the firmware defaults when unpinned", () => {
  // Verbatim from grid-fw common/src/lua/simplemidi.lua.
  assert.equal(
    MidiAutoLua.channel(undefined),
    "midi_auto_ch=function(self) return (gmy()*4+gpc())%16 end",
  );
  assert.equal(
    MidiAutoLua.parameter1(undefined, undefined),
    "midi_auto_p1=function(self) return (32+gmx()*16+self:ind())%128 end",
  );
  assert.match(MidiAutoLua.command(undefined), /event_function_name\(\)=="bc"/);
});

test("midi_auto overrides pin values when the context asks", () => {
  assert.equal(
    MidiAutoLua.channel(5),
    "midi_auto_ch=function(self) return 5%16 end",
  );
  assert.equal(
    MidiAutoLua.command(176),
    "midi_auto_cmd=function(self) return 176 end",
  );
  assert.equal(
    MidiAutoLua.parameter1(64, undefined),
    "midi_auto_p1=function(self) return (64+self:ind())%128 end",
  );
});

test("per-element parameter1 builds a lookup table with a fallback", () => {
  const script = MidiAutoLua.parameter1(64, { 3: 80, 4: 81 });
  assert.match(script, /local _ctx_p1=\{\[3\]=80,\[4\]=81\}/);
  assert.match(script, /_ctx_p1\[self:ind\(\)\] or \(64\+self:ind\(\)\)%128/);
});

test("joinScripts drops blanks so a switch costs one packet", () => {
  assert.equal(joinScripts("a()", undefined, "", "  ", "b()"), "a()\nb()");
});
