"use strict";

/**
 * Decides *when* a resolved context is worth acting on.
 *
 * Two things make a naive "apply on every focus event" bridge unusable:
 *
 *  - Ableton Live and DaVinci Resolve rewrite their window titles constantly
 *    (track names, timecode). Resolving to a context first collapses most of
 *    that churn, so the tracker only ever sees a context name.
 *  - Alt-tabbing through windows briefly focuses everything in between. Holding
 *    a change for a short settle time means those intermediates never reach the
 *    hardware.
 *
 * The clock and timer are injected so this is testable without waiting.
 */
class ContextTracker {
  /**
   * @param {object} options
   * @param {number} options.debounceMs settle time before a change is emitted
   * @param {(fn: Function, ms: number) => any} [options.setTimer]
   * @param {(handle: any) => void} [options.clearTimer]
   */
  constructor({
    debounceMs = 150,
    setTimer = setTimeout,
    clearTimer = clearTimeout,
  } = {}) {
    this.debounceMs = debounceMs;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.applied = undefined;
    this.pending = undefined;
    this.handle = undefined;
  }

  /**
   * Feed a freshly resolved context in.
   *
   * @param {{id: number, name: string}} resolved
   * @param {(resolved: object) => void} commit called once the change settles
   */
  update(resolved, commit) {
    if (this.applied && this.applied.name === resolved.name) {
      // Already there. Cancel any pending move back to something else.
      this.cancel();
      return;
    }

    if (this.pending && this.pending.name === resolved.name) {
      // Same change still settling; let the existing timer run out.
      return;
    }

    this.cancel();
    this.pending = resolved;

    if (this.debounceMs <= 0) {
      this.flush(commit);
      return;
    }

    this.handle = this.setTimer(() => {
      this.handle = undefined;
      this.flush(commit);
    }, this.debounceMs);
  }

  /** Apply the pending context immediately. */
  flush(commit) {
    if (!this.pending) {
      return;
    }
    const resolved = this.pending;
    this.pending = undefined;
    this.applied = resolved;
    commit(resolved);
  }

  /** Drop a pending change without applying it. */
  cancel() {
    if (this.handle !== undefined) {
      this.clearTimer(this.handle);
      this.handle = undefined;
    }
    this.pending = undefined;
  }

  /**
   * Forget what is applied, so the next identical context is re-sent.
   * Used when a module reconnects or reports that it lost its Lua state.
   */
  invalidate() {
    this.applied = undefined;
  }

  get current() {
    return this.applied;
  }
}

module.exports = { ContextTracker };
