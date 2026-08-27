"use strict";

const { BROADCAST, parseBridgeReport } = require("./contract");
const { validateBindings } = require("./bindings");
const { ContextResolver } = require("./resolver");
const { ContextTracker } = require("./tracker");
const { buildContextScript } = require("./script");

/**
 * The bridge itself: desktop state in, module scripts out.
 *
 * Deliberately free of Electron and of the Editor's package API — everything
 * that talks to the outside world arrives as a `transport`. That keeps the
 * policy testable, and means the same object can be driven by a standalone
 * daemon later without touching this file.
 *
 * @typedef {object} Transport
 * @property {(script: string, address: {dx: number, dy: number}) => void} executeLua
 * @property {(page: number) => void} changePage
 * @property {(message: string, type?: string) => void} [notify]
 */
class Bridge {
  /**
   * @param {object} options
   * @param {Transport} options.transport
   * @param {(message: string) => void} [options.log]
   * @param {object} [options.timers] `{setTimer, clearTimer}`, injected for tests
   */
  constructor({ transport, log = () => {}, timers = {} }) {
    this.transport = transport;
    this.log = log;
    this.timers = timers;

    this.state = {};
    /** Modules that have announced themselves, keyed "dx,dy". */
    this.modules = new Map();
    this.elementListeners = new Set();
    this.contextListeners = new Set();

    this.loadBindings({});
  }

  /**
   * Replace the binding document.
   *
   * Returns the validation problems rather than throwing: a half-broken
   * hand-edited file should still give you the contexts that do parse.
   */
  loadBindings(input) {
    const { document, problems } = validateBindings(input);
    this.document = document;
    this.resolver = new ContextResolver(document);
    this.tracker = new ContextTracker({
      debounceMs: document.settings.debounceMs,
      ...this.timers,
    });
    for (const problem of problems) {
      this.log(`bindings: ${problem}`);
    }
    return problems;
  }

  /** Merge in whatever a focus source reported and re-resolve. */
  setDesktopState(partial) {
    this.state = { ...this.state, ...partial };
    this.evaluate();
  }

  /** Re-resolve the current state, applying the result once it settles. */
  evaluate() {
    const resolved = this.resolver.resolve(this.state);
    this.tracker.update(resolved, (settled) => this.apply(settled));
  }

  /**
   * Push a context to the hardware.
   *
   * The page change goes first and on its own: it is a chain-wide instruction
   * that the Editor may refuse (it rejects page changes while the Editor holds
   * unsaved element edits), and the per-module scripts should not be sent
   * mid-flight behind it.
   */
  apply(resolved, addresses = this.targets()) {
    const page = resolved.context?.page;
    if (page !== undefined) {
      this.transport.changePage(page);
    }

    for (const address of addresses) {
      this.transport.executeLua(buildContextScript(resolved, address), address);
    }

    for (const listener of this.contextListeners) {
      listener(resolved, addresses);
    }

    this.log(`context ${resolved.name} -> ${addresses.length} target(s)`);
  }

  /**
   * Which addresses to send to.
   *
   * Until a module has said hello there is nothing to enumerate, so the first
   * switch broadcasts. Once modules are known each gets its own script, which is
   * what makes per-position bindings work.
   */
  targets() {
    if (this.modules.size === 0) {
      return [BROADCAST];
    }
    return [...this.modules.values()];
  }

  /** Handle a `package_send` payload from a module. */
  handleReport(args, source) {
    const report = parseBridgeReport(args, source);
    if (!report) {
      this.log(`ignored malformed report: ${JSON.stringify(args)}`);
      return undefined;
    }

    switch (report.kind) {
      case "hello":
      case "request": {
        if (report.source) {
          this.modules.set(
            `${report.source.dx},${report.source.dy}`,
            report.source,
          );
        }
        // A module says hello after boot, after a reconnect and after a page
        // load — all cases where it has just lost the context it was told about.
        // Re-send to that module alone; the rest of the chain is still correct.
        const resolved =
          this.tracker.current ?? this.resolver.resolve(this.state);
        this.apply(resolved, [report.source ?? BROADCAST]);
        break;
      }
      case "element":
        for (const listener of this.elementListeners) {
          listener(report, this.tracker.current);
        }
        break;
    }

    return report;
  }

  /** Called whenever a context is pushed to the hardware. */
  onContext(listener) {
    this.contextListeners.add(listener);
    return () => this.contextListeners.delete(listener);
  }

  /** Called for every element report, with the context that was active. */
  onElement(listener) {
    this.elementListeners.add(listener);
    return () => this.elementListeners.delete(listener);
  }

  /** Forget the applied context so the next resolve re-sends even if unchanged. */
  invalidate() {
    this.tracker.invalidate();
  }

  get context() {
    return this.tracker.current;
  }
}

module.exports = { Bridge };
