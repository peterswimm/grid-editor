"use strict";

/**
 * Wire contract between the bridge and Grid hardware.
 *
 * The canonical copy of this contract lives in `grid-protocol`
 * (`src/device-bridge.ts`). It is mirrored here rather than imported because
 * this package is loaded with `require()` inside the Editor's package-manager
 * utility process, and `@intechstudio/grid-protocol` ships an ES module with no
 * `"type": "module"` — plain Node cannot load it either way round. The tests in
 * `test/contract.test.js` pin every string that crosses the wire, so drift shows
 * up as a failure here rather than as silence on the device.
 */

const BRIDGE_PACKAGE_ID = "context-bridge";
const BRIDGE_PROTOCOL_VERSION = 1;

/** Chain-wide address, as used by the Editor's own broadcast instructions. */
const BROADCAST = Object.freeze({ dx: -127, dy: -127 });

/** Report tags. Two characters each: `package_send` builds its payload in a 1024 byte buffer. */
const ReportTag = Object.freeze({
  HELLO: "hi",
  ELEMENT: "ev",
  REQUEST: "rq",
});

function isFiniteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * Decode the arguments of a `package_send("context-bridge", ...)` call.
 * Returns undefined for anything unrecognised: the payload is assembled by
 * string concatenation on the module, so malformed reports are expected.
 */
function parseBridgeReport(args, source) {
  if (!Array.isArray(args) || args.length === 0) {
    return undefined;
  }

  const [tag, ...rest] = args;

  switch (tag) {
    case ReportTag.HELLO:
      return {
        kind: "hello",
        version: isFiniteNumber(rest[0]) ? rest[0] : 0,
        source,
      };
    case ReportTag.ELEMENT: {
      const [element, value] = rest;
      if (!isFiniteNumber(element) || !isFiniteNumber(value)) {
        return undefined;
      }
      return { kind: "element", element, value, source };
    }
    case ReportTag.REQUEST:
      return { kind: "request", source };
    default:
      return undefined;
  }
}

/**
 * Quote a Lua string literal.
 *
 * `package_send` does not escape what it concatenates and the Editor parses the
 * result as JSON, so an unescaped quote in a context name would corrupt the
 * whole payload.
 */
function luaString(value) {
  const escaped = String(value)
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r");
  return `"${escaped}"`;
}

/** Integer literal, defensive against fractional values arriving from a binding file. */
function luaInt(value) {
  return String(Math.trunc(value));
}

/**
 * Path of an on-module action file, in the layout the firmware's own `init.lua`
 * scans at boot: `<page>/<element>/<event>.cfg`, each component lowercase hex,
 * zero padded to two digits.
 */
function actionFilePath(page, element, event) {
  const hex = (value) =>
    Math.trunc(value).toString(16).padStart(2, "0").toLowerCase();
  return `${hex(page)}/${hex(element)}/${hex(event)}.cfg`;
}

/** Join snippets so one context switch costs one packet instead of several. */
function joinScripts(...scripts) {
  return scripts
    .filter((script) => typeof script === "string" && script.trim().length > 0)
    .map((script) => script.trim())
    .join("\n");
}

const BridgeLua = {
  /** Hand the on-device agent its new context. */
  setContext(id, name) {
    return `ctx_set(${luaInt(id)},${luaString(name)})`;
  },

  /** Switch the active page. Pages are chain-global on Grid hardware. */
  pageLoad(page) {
    return `page_load(${luaInt(page)})`;
  },

  /**
   * Rebind one element event to a script already stored on the module.
   * A RAM-level swap: nothing is written to flash.
   */
  actionSet(element, event, path) {
    return `action_set(${luaInt(element)},${luaInt(event)},${luaString(path)})`;
  },

  /** Ask the agent to re-announce itself. */
  requestHello() {
    return "ctx_hello()";
  },

  /** Run the agent's user-authored feedback hook. */
  applyFeedback() {
    return "ctx_feedback()";
  },
};

/**
 * Overrides for the firmware's automatic MIDI mapping.
 *
 * `midi_auto_ch`, `midi_auto_cmd` and `midi_auto_p1` are plain Lua globals
 * defined in the firmware's `simplemidi.lua` and documented as user
 * overridable. Redefining them re-maps every element on the module at once,
 * with no flash write and no config upload.
 *
 * Each builder can reproduce the firmware default verbatim, so a context that
 * does not pin a value still restores stock behaviour instead of inheriting
 * whatever the previous context left behind.
 */
const MidiAutoLua = {
  /** Firmware default: (gmy() * 4 + gpc()) % 16 — module row and active page. */
  channel(channel) {
    const body =
      channel === undefined || channel === null
        ? "(gmy()*4+gpc())%16"
        : `${luaInt(channel)}%16`;
    return `midi_auto_ch=function(self) return ${body} end`;
  },

  /** Firmware default: 144 (note on) for button events, 176 (control change) otherwise. */
  command(command) {
    const body =
      command === undefined || command === null
        ? `if event_function_name()=="bc" then return 144 else return 176 end`
        : `return ${luaInt(command)}`;
    return `midi_auto_cmd=function(self) ${body} end`;
  },

  /**
   * Firmware default: (32 + gmx() * 16 + self:ind()) % 128 — module column and
   * element index. `perElement` pins individual elements; anything not pinned
   * falls back to `base + index` when a base is given, else to the default.
   */
  parameter1(base, perElement) {
    const entries = Object.entries(perElement ?? {})
      .map(([element, value]) => `[${luaInt(element)}]=${luaInt(value)}`)
      .join(",");
    const fallback =
      base === undefined || base === null
        ? "(32+gmx()*16+self:ind())%128"
        : `(${luaInt(base)}+self:ind())%128`;
    if (entries.length === 0) {
      return `midi_auto_p1=function(self) return ${fallback} end`;
    }
    return `local _ctx_p1={${entries}}\nmidi_auto_p1=function(self) return _ctx_p1[self:ind()] or ${fallback} end`;
  },
};

module.exports = {
  BRIDGE_PACKAGE_ID,
  BRIDGE_PROTOCOL_VERSION,
  BROADCAST,
  BridgeLua,
  MidiAutoLua,
  ReportTag,
  actionFilePath,
  joinScripts,
  luaInt,
  luaString,
  parseBridgeReport,
};
