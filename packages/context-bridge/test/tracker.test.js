"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { ContextTracker } = require("../lib/tracker");

/** Minimal controllable scheduler, so debounce behaviour is tested without waiting. */
function fakeTimers() {
  let nextId = 1;
  const scheduled = new Map();
  return {
    setTimer(fn, ms) {
      const id = nextId++;
      scheduled.set(id, { fn, ms });
      return id;
    },
    clearTimer(id) {
      scheduled.delete(id);
    },
    run() {
      const entries = [...scheduled.entries()];
      scheduled.clear();
      for (const [, entry] of entries) {
        entry.fn();
      }
    },
    get pending() {
      return scheduled.size;
    },
  };
}

test("a change is held until it settles", () => {
  const timers = fakeTimers();
  const tracker = new ContextTracker({ debounceMs: 150, ...timers });
  const applied = [];

  tracker.update({ id: 1, name: "live" }, (r) => applied.push(r.name));
  assert.deepEqual(applied, []);
  timers.run();
  assert.deepEqual(applied, ["live"]);
});

test("alt-tabbing through windows only applies the resting context", () => {
  const timers = fakeTimers();
  const tracker = new ContextTracker({ debounceMs: 150, ...timers });
  const applied = [];
  const commit = (r) => applied.push(r.name);

  tracker.update({ id: 1, name: "live" }, commit);
  tracker.update({ id: 2, name: "davinci" }, commit);
  tracker.update({ id: 3, name: "rituals" }, commit);
  timers.run();

  assert.deepEqual(applied, ["rituals"]);
});

test("title churn inside one context never reaches the hardware", () => {
  const timers = fakeTimers();
  const tracker = new ContextTracker({ debounceMs: 150, ...timers });
  const applied = [];
  const commit = (r) => applied.push(r.name);

  tracker.update({ id: 1, name: "live" }, commit);
  timers.run();
  for (let i = 0; i < 20; ++i) {
    tracker.update({ id: 1, name: "live" }, commit);
  }
  timers.run();

  assert.deepEqual(applied, ["live"]);
  assert.equal(timers.pending, 0);
});

test("returning to the applied context cancels a pending move away", () => {
  const timers = fakeTimers();
  const tracker = new ContextTracker({ debounceMs: 150, ...timers });
  const applied = [];
  const commit = (r) => applied.push(r.name);

  tracker.update({ id: 1, name: "live" }, commit);
  timers.run();
  tracker.update({ id: 2, name: "davinci" }, commit);
  tracker.update({ id: 1, name: "live" }, commit);
  timers.run();

  assert.deepEqual(applied, ["live"]);
});

test("a repeated pending change does not restart the timer", () => {
  const timers = fakeTimers();
  const tracker = new ContextTracker({ debounceMs: 150, ...timers });

  tracker.update({ id: 1, name: "live" }, () => {});
  tracker.update({ id: 1, name: "live" }, () => {});
  assert.equal(timers.pending, 1);
});

test("zero debounce applies immediately", () => {
  const tracker = new ContextTracker({ debounceMs: 0, ...fakeTimers() });
  const applied = [];
  tracker.update({ id: 1, name: "live" }, (r) => applied.push(r.name));
  assert.deepEqual(applied, ["live"]);
});

test("invalidate makes the next identical context re-apply", () => {
  const tracker = new ContextTracker({ debounceMs: 0, ...fakeTimers() });
  const applied = [];
  const commit = (r) => applied.push(r.name);

  tracker.update({ id: 1, name: "live" }, commit);
  tracker.update({ id: 1, name: "live" }, commit);
  assert.deepEqual(applied, ["live"]);

  tracker.invalidate();
  tracker.update({ id: 1, name: "live" }, commit);
  assert.deepEqual(applied, ["live", "live"]);
});

test("cancel drops a pending change", () => {
  const timers = fakeTimers();
  const tracker = new ContextTracker({ debounceMs: 150, ...timers });
  const applied = [];

  tracker.update({ id: 1, name: "live" }, (r) => applied.push(r.name));
  tracker.cancel();
  timers.run();
  assert.deepEqual(applied, []);
  assert.equal(tracker.current, undefined);
});
