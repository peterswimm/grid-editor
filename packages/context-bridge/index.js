"use strict";

const fs = require("fs");
const path = require("path");

const { BROADCAST } = require("./lib/contract");
const { Bridge } = require("./lib/bridge");
const { createAnnouncer } = require("./lib/announce");
const { pageFor } = require("./lib/script");

/**
 * Grid Editor package: keeps the modules on the desk mapped to whatever
 * application currently has focus.
 *
 * Focus data comes from another package (`package-active-win` by default) over
 * the Editor's package-to-package channel; commands go out as immediate Lua and
 * page changes. Bindings live in `bindings.json` beside this file and are
 * re-read whenever they change on disk.
 */

const BINDINGS_FILE = path.join(__dirname, "bindings.json");
const EXAMPLE_FILE = path.join(__dirname, "bindings.example.json");

let editor;
let bridge;
let announcer;
let watcher;
let reloadTimer;

function log(message) {
  editor?.sendMessageToEditor({
    type: "debug-error",
    message: `context-bridge: ${message}`,
  });
}

function notify(message, messageType = "alert") {
  editor?.sendMessageToEditor({ type: "show-message", message, messageType });
}

/**
 * Normalise a focus report.
 *
 * `package-active-win` is a separate package on its own release cycle, so the
 * exact key names are not something this package can pin. Accept the shapes
 * seen in the wild and fall back to nothing rather than guessing wrong — a
 * missing app name resolves to the fallback context, which is safe.
 */
function normaliseFocus(message) {
  if (!message || typeof message !== "object") {
    return undefined;
  }

  const source = message.window ?? message.activeWindow ?? message;
  const app =
    source.app ??
    source.appName ??
    source.application ??
    source.owner?.name ??
    source.processName;
  const title = source.title ?? source.windowTitle ?? source.name;
  const file = source.path ?? source.file ?? source.document ?? source.url;

  if (app === undefined && title === undefined && file === undefined) {
    return undefined;
  }

  return {
    app: typeof app === "string" ? app : undefined,
    title: typeof title === "string" ? title : undefined,
    path: typeof file === "string" ? file : undefined,
  };
}

function readBindings() {
  try {
    if (!fs.existsSync(BINDINGS_FILE)) {
      // First run: give the user something to edit rather than an empty file.
      fs.copyFileSync(EXAMPLE_FILE, BINDINGS_FILE);
      log(`created ${BINDINGS_FILE} from the example`);
    }
    return JSON.parse(fs.readFileSync(BINDINGS_FILE, "utf8"));
  } catch (error) {
    notify(`Context Bridge: could not read bindings.json — ${error.message}`);
    return {};
  }
}

function syncAnnouncer() {
  announcer?.close();
  announcer = undefined;

  const announce = bridge.document.settings.announce;
  if (!announce) {
    return;
  }
  announcer = createAnnouncer({ ...announce, log });
}

function loadBindings() {
  const problems = bridge.loadBindings(readBindings());
  if (problems.length > 0) {
    notify(
      `Context Bridge: ${problems.length} problem(s) in bindings.json — see the package debug log`,
    );
  }
  syncAnnouncer();
  // The document may have renamed or reordered contexts, so whatever the
  // hardware was told no longer means what it used to.
  bridge.invalidate();
  bridge.evaluate();
  return problems;
}

function watchBindings() {
  try {
    watcher = fs.watch(BINDINGS_FILE, () => {
      // Editors save in several steps; coalesce the burst.
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => {
        log("bindings.json changed, reloading");
        loadBindings();
      }, 200);
    });
  } catch (error) {
    log(`could not watch bindings.json: ${error.message}`);
  }
}

async function loadPackage(editorApi, persistedData) {
  editor = editorApi;

  bridge = new Bridge({
    transport: {
      executeLua(script, address) {
        editor.sendMessageToEditor({
          type: "execute-lua-script",
          script,
          targetDx: address?.dx ?? BROADCAST.dx,
          targetDy: address?.dy ?? BROADCAST.dy,
        });
      },
      changePage(page) {
        editor.sendMessageToEditor({ type: "change-page", num: page });
      },
    },
    log,
  });

  bridge.onContext((resolved) => {
    announcer?.announce({
      type: "context",
      id: resolved.id,
      name: resolved.name,
      page: resolved.context?.page ?? null,
    });
  });

  const problems = loadBindings();
  watchBindings();

  bridge.onElement((report, context) => {
    const target = bridge.document.settings.forwardElementsTo;
    if (!target) {
      return;
    }
    // Element reports are forwarded to an application-specific package (for
    // example package-ableton-js) which owns the actual app integration.
    editor.sendMessageToEditor({
      type: "send-package-message",
      targetPackageId: target,
      message: {
        type: "context-bridge-element",
        context: context?.name,
        element: report.element,
        value: report.value,
        source: report.source,
      },
    });
  });

  if (persistedData?.state) {
    bridge.setDesktopState(persistedData.state);
  }

  log(
    `loaded with ${bridge.document.contexts.length} context(s)` +
      (problems.length ? `, ${problems.length} problem(s)` : ""),
  );
}

async function unloadPackage() {
  clearTimeout(reloadTimer);
  watcher?.close();
  watcher = undefined;
  announcer?.close();
  announcer = undefined;
  bridge?.tracker.cancel();

  editor?.sendMessageToEditor({
    type: "persist-data",
    data: { state: bridge?.state ?? {} },
  });

  bridge = undefined;
  editor = undefined;
}

/**
 * Replies the Editor sends back on the same channel as module reports, in
 * answer to a `change-page`, `load-profile` or `load-preset` request.
 */
const EDITOR_REPLIES = new Set([
  "page-change-failed",
  "load-profile-done",
  "load-profile-failed",
  "load-preset-done",
  "load-preset-failed",
]);

function handleEditorReply([tag, ...rest]) {
  if (tag === "page-change-failed") {
    // Almost always unsaved element edits held open in the Editor, which block
    // page changes. Worth saying out loud: the surface is now on a page the
    // context did not ask for.
    notify(
      `Context Bridge: could not switch to page ${Number(rest[0]) + 1} — ${rest[1]}`,
    );
    return;
  }
  log(`${tag}: ${rest.join(" ")}`);
}

/**
 * Messages arrive in two shapes: an array is a payload from the wire — either a
 * module's `package_send` (with the reporting module's position as `source`) or
 * a reply from the Editor — and an object is another package talking to this
 * one.
 */
async function sendMessage(message, source) {
  if (!bridge) {
    return;
  }

  if (Array.isArray(message)) {
    if (EDITOR_REPLIES.has(message[0])) {
      handleEditorReply(message);
      return;
    }
    bridge.handleReport(message, source ?? message.source);
    return;
  }

  if (!message || typeof message !== "object") {
    return;
  }

  switch (message.type) {
    case "context-bridge-focus":
    case "active-window":
    case "window-change": {
      const focus = normaliseFocus(message.data ?? message);
      if (focus) {
        bridge.setDesktopState(focus);
      }
      break;
    }
    case "context-bridge-set-state":
      // Manual override, e.g. a transport or layer signal from another source.
      bridge.setDesktopState(message.state ?? {});
      break;
    case "context-bridge-reload":
      loadBindings();
      break;
    default: {
      // package-active-win may not label its messages at all; if the payload
      // looks like a window report, treat it as one.
      const focus = normaliseFocus(message.data ?? message);
      if (focus) {
        bridge.setDesktopState(focus);
      }
      break;
    }
  }
}

/** The Editor asks for this when a package ships UI components. This one does not. */
async function addMessagePort() {}

module.exports = {
  loadPackage,
  unloadPackage,
  sendMessage,
  addMessagePort,
  // exported for tests
  normaliseFocus,
  pageFor,
};
