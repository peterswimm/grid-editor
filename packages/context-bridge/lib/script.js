"use strict";

const {
  BridgeLua,
  MidiAutoLua,
  actionFilePath,
  joinScripts,
} = require("./contract");
const { behaviourFor } = require("./bindings");

/**
 * Turns a resolved context into the Lua the module should run.
 *
 * The whole switch is one script, so a context change costs a single packet
 * regardless of how much it changes.
 *
 * The MIDI overrides are emitted unconditionally, even when the context pins
 * nothing: a context that stayed silent would otherwise inherit whatever the
 * previous context installed. Emitting the firmware defaults explicitly makes
 * every switch absolute rather than differential, which is what keeps the
 * hardware honest after a long session of app-hopping.
 */
function buildContextScript(resolved, address) {
  const behaviour = behaviourFor(resolved.context, address);
  const midi = behaviour.midi ?? {};

  const actions = (behaviour.actions ?? []).map((action) =>
    BridgeLua.actionSet(
      action.element,
      action.event,
      action.file ??
        actionFilePath(behaviour.page ?? 0, action.element, action.event),
    ),
  );

  return joinScripts(
    BridgeLua.setContext(resolved.id, resolved.name),
    MidiAutoLua.channel(midi.channel),
    MidiAutoLua.command(midi.command),
    MidiAutoLua.parameter1(midi.base, behaviour.elements),
    ...actions,
    BridgeLua.applyFeedback(),
  );
}

/** The page a context wants, or undefined when it does not care. */
function pageFor(resolved, address) {
  return behaviourFor(resolved.context, address).page;
}

module.exports = { buildContextScript, pageFor };
