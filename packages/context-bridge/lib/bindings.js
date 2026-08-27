"use strict";

const { MATCH_FIELDS } = require("./resolver");

/**
 * Loading and validating binding documents.
 *
 * A binding document is hand-edited, so validation reports every problem it can
 * find in one pass and never throws: a typo in one context must not stop the
 * other contexts from working. `validateBindings` returns the normalised
 * document alongside the list of problems, and the caller decides how loudly to
 * complain.
 */

const DEFAULT_SETTINGS = Object.freeze({ debounceMs: 150 });
const DEFAULT_ANNOUNCE_PORT = 9009;
const DEFAULT_FALLBACK = Object.freeze({ name: "desktop" });

const BEHAVIOUR_KEYS = ["page", "midi", "elements", "actions"];

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIndex(value) {
  return Number.isInteger(value) && value >= 0;
}

/** "1,0" and "*" are both valid module selectors; anything else is a typo. */
function parseModuleSelector(selector) {
  if (selector === "*") {
    return { wildcard: true };
  }
  const match = /^(-?\d+)\s*,\s*(-?\d+)$/.exec(selector);
  if (!match) {
    return undefined;
  }
  return { wildcard: false, dx: Number(match[1]), dy: Number(match[2]) };
}

function validateBehaviour(
  behaviour,
  where,
  problems,
  { allowPage = true } = {},
) {
  const normalised = {};

  if (behaviour.page !== undefined) {
    if (!allowPage) {
      // Grid page changes are broadcast to the whole chain (the Editor sends
      // PAGEACTIVE to DX/DY -127), so one module cannot sit on a different page
      // to its neighbours. Accepting a per-module page here would silently do
      // something other than what the file says.
      problems.push(
        `${where}: page cannot be set per module — pages are chain-global`,
      );
    } else if (!isIndex(behaviour.page)) {
      problems.push(`${where}: page must be a non-negative integer`);
    } else {
      normalised.page = behaviour.page;
    }
  }

  if (behaviour.midi !== undefined) {
    if (!isPlainObject(behaviour.midi)) {
      problems.push(`${where}: midi must be an object`);
    } else {
      const midi = {};
      for (const [key, limit] of [
        ["channel", 15],
        ["command", 255],
        ["base", 127],
      ]) {
        const value = behaviour.midi[key];
        if (value === undefined) {
          continue;
        }
        if (!Number.isInteger(value) || value < 0 || value > limit) {
          problems.push(`${where}: midi.${key} must be an integer 0-${limit}`);
          continue;
        }
        midi[key] = value;
      }
      normalised.midi = midi;
    }
  }

  if (behaviour.elements !== undefined) {
    if (!isPlainObject(behaviour.elements)) {
      problems.push(
        `${where}: elements must be an object keyed by element index`,
      );
    } else {
      const elements = {};
      for (const [key, value] of Object.entries(behaviour.elements)) {
        const element = Number(key);
        if (!isIndex(element)) {
          problems.push(`${where}: "${key}" is not an element index`);
          continue;
        }
        if (!Number.isInteger(value) || value < 0 || value > 127) {
          problems.push(
            `${where}: elements["${key}"] must be an integer 0-127`,
          );
          continue;
        }
        elements[element] = value;
      }
      normalised.elements = elements;
    }
  }

  if (behaviour.actions !== undefined) {
    if (!Array.isArray(behaviour.actions)) {
      problems.push(`${where}: actions must be an array`);
    } else {
      const actions = [];
      behaviour.actions.forEach((action, index) => {
        const at = `${where}: actions[${index}]`;
        if (!isPlainObject(action)) {
          problems.push(`${at} must be an object`);
          return;
        }
        if (!isIndex(action.element)) {
          problems.push(`${at}.element must be a non-negative integer`);
          return;
        }
        if (!isIndex(action.event)) {
          problems.push(`${at}.event must be a non-negative integer`);
          return;
        }
        if (action.file !== undefined && typeof action.file !== "string") {
          problems.push(`${at}.file must be a path on the module`);
          return;
        }
        actions.push({
          element: action.element,
          event: action.event,
          file: action.file,
        });
      });
      normalised.actions = actions;
    }
  }

  if (behaviour.modules !== undefined) {
    if (!isPlainObject(behaviour.modules)) {
      problems.push(
        `${where}: modules must be an object keyed by "dx,dy" or "*"`,
      );
    } else {
      const modules = {};
      for (const [selector, override] of Object.entries(behaviour.modules)) {
        if (!parseModuleSelector(selector)) {
          problems.push(
            `${where}: "${selector}" is not a module selector (expected "dx,dy" or "*")`,
          );
          continue;
        }
        if (!isPlainObject(override)) {
          problems.push(`${where}: modules["${selector}"] must be an object`);
          continue;
        }
        modules[selector] = validateBehaviour(
          override,
          `${where}: modules["${selector}"]`,
          problems,
          { allowPage: false },
        );
      }
      normalised.modules = modules;
    }
  }

  for (const key of Object.keys(behaviour)) {
    if (
      !BEHAVIOUR_KEYS.includes(key) &&
      !["name", "match", "modules"].includes(key)
    ) {
      problems.push(`${where}: unknown key "${key}"`);
    }
  }

  return normalised;
}

/**
 * Validate and normalise a binding document.
 *
 * @returns {{document: object, problems: string[]}}
 */
function validateBindings(input) {
  const problems = [];
  const document = {
    version: 1,
    settings: { ...DEFAULT_SETTINGS },
    contexts: [],
    fallback: { ...DEFAULT_FALLBACK },
  };

  if (!isPlainObject(input)) {
    problems.push("bindings must be a JSON object");
    return { document, problems };
  }

  if (input.version !== undefined && input.version !== 1) {
    problems.push(`unsupported bindings version ${input.version} (expected 1)`);
  }

  if (input.settings !== undefined) {
    if (!isPlainObject(input.settings)) {
      problems.push("settings must be an object");
    } else {
      if (input.settings.debounceMs !== undefined) {
        const value = input.settings.debounceMs;
        if (!Number.isInteger(value) || value < 0 || value > 5000) {
          problems.push("settings.debounceMs must be an integer 0-5000");
        } else {
          document.settings.debounceMs = value;
        }
      }

      if (input.settings.forwardElementsTo !== undefined) {
        if (typeof input.settings.forwardElementsTo !== "string") {
          problems.push("settings.forwardElementsTo must be a package id");
        } else {
          document.settings.forwardElementsTo =
            input.settings.forwardElementsTo;
        }
      }

      if (input.settings.announce !== undefined) {
        const announce = input.settings.announce;
        if (!isPlainObject(announce)) {
          problems.push(
            'settings.announce must be an object like { "host": "...", "port": 9009 }',
          );
        } else if (
          typeof announce.host !== "string" ||
          announce.host.trim() === ""
        ) {
          problems.push("settings.announce.host is required");
        } else if (
          announce.port !== undefined &&
          (!Number.isInteger(announce.port) ||
            announce.port < 1 ||
            announce.port > 65535)
        ) {
          problems.push("settings.announce.port must be an integer 1-65535");
        } else {
          document.settings.announce = {
            host: announce.host,
            port: announce.port ?? DEFAULT_ANNOUNCE_PORT,
          };
        }
      }
    }
  }

  if (input.contexts !== undefined && !Array.isArray(input.contexts)) {
    problems.push("contexts must be an array");
  } else {
    const seen = new Set();
    (input.contexts ?? []).forEach((context, index) => {
      const where = `contexts[${index}]`;
      if (!isPlainObject(context)) {
        problems.push(`${where} must be an object`);
        return;
      }
      if (typeof context.name !== "string" || context.name.trim() === "") {
        problems.push(`${where}.name is required`);
        return;
      }
      if (seen.has(context.name)) {
        problems.push(`${where}.name "${context.name}" is used more than once`);
        return;
      }
      seen.add(context.name);

      if (context.match !== undefined) {
        if (!isPlainObject(context.match)) {
          problems.push(`${where}.match must be an object`);
        } else {
          for (const field of Object.keys(context.match)) {
            if (!MATCH_FIELDS.includes(field)) {
              problems.push(
                `${where}.match.${field} is not a matchable field (${MATCH_FIELDS.join(", ")})`,
              );
            }
          }
        }
      } else {
        problems.push(
          `${where}.match is required — a context with no match can never activate`,
        );
      }

      document.contexts.push({
        name: context.name,
        match: isPlainObject(context.match) ? context.match : undefined,
        ...validateBehaviour(context, where, problems),
      });
    });
  }

  if (input.fallback !== undefined) {
    if (!isPlainObject(input.fallback)) {
      problems.push("fallback must be an object");
    } else {
      document.fallback = {
        name:
          typeof input.fallback.name === "string" && input.fallback.name.trim()
            ? input.fallback.name
            : DEFAULT_FALLBACK.name,
        ...validateBehaviour(input.fallback, "fallback", problems),
      };
    }
  }

  return { document, problems };
}

/**
 * Flatten a context's behaviour for one module address.
 *
 * A module-specific block overrides the context defaults key by key, so a
 * context can say "channel 2 everywhere, except the module at 1,0 which is the
 * transport strip". `*` applies to every address and is applied before the
 * exact match, so an exact selector always wins.
 */
function behaviourFor(context, address) {
  const layers = [context];
  const modules = context?.modules ?? {};

  if (modules["*"]) {
    layers.push(modules["*"]);
  }
  if (address) {
    const exact = `${address.dx},${address.dy}`;
    if (modules[exact]) {
      layers.push(modules[exact]);
    }
  }

  const merged = {};
  for (const layer of layers) {
    for (const key of BEHAVIOUR_KEYS) {
      if (layer[key] === undefined) {
        continue;
      }
      if (key === "midi" || key === "elements") {
        merged[key] = { ...merged[key], ...layer[key] };
      } else {
        merged[key] = layer[key];
      }
    }
  }
  return merged;
}

module.exports = {
  BEHAVIOUR_KEYS,
  DEFAULT_SETTINGS,
  behaviourFor,
  parseModuleSelector,
  validateBindings,
};
