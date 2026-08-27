"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { ContextResolver, compilePattern } = require("../lib/resolver");
const { validateBindings } = require("../lib/bindings");

function resolverFor(contexts, fallback = { name: "desktop" }) {
  const { document, problems } = validateBindings({ contexts, fallback });
  assert.deepEqual(problems, []);
  return new ContextResolver(document);
}

test("patterns are case-insensitive and support wildcards", () => {
  const live = compilePattern("Ableton Live*");
  assert.ok(live("Ableton Live 12 Suite"));
  assert.ok(live("ableton live"));
  assert.ok(!live("Live"));

  const inner = compilePattern("*Fusion*");
  assert.ok(inner("Resolve — Fusion — shot 3"));
  assert.ok(!inner("Resolve — Color"));
});

test("patterns treat regex metacharacters literally", () => {
  const dotted = compilePattern("project.drp");
  assert.ok(dotted("project.drp"));
  assert.ok(!dotted("projectXdrp"));
});

test("an array pattern matches any entry", () => {
  const app = compilePattern(["Live", "Ableton Live*"]);
  assert.ok(app("Live"));
  assert.ok(app("Ableton Live 12"));
  assert.ok(!app("Logic"));
});

test("a pattern never matches a missing field", () => {
  assert.ok(!compilePattern("*")(undefined));
});

test("first matching context wins, so the file reads as a priority list", () => {
  const resolver = resolverFor([
    {
      name: "davinci/color",
      match: { app: "DaVinci Resolve*", layer: "color" },
    },
    { name: "davinci", match: { app: "DaVinci Resolve*" } },
  ]);

  assert.equal(
    resolver.resolve({ app: "DaVinci Resolve 19", layer: "color" }).name,
    "davinci/color",
  );
  assert.equal(resolver.resolve({ app: "DaVinci Resolve 19" }).name, "davinci");
});

test("all specified match fields must hold", () => {
  const resolver = resolverFor([
    { name: "live/arrange", match: { app: "Live", title: "*Arrangement*" } },
  ]);

  assert.equal(
    resolver.resolve({ app: "Live", title: "Arrangement View" }).name,
    "live/arrange",
  );
  assert.equal(
    resolver.resolve({ app: "Live", title: "Session View" }).name,
    "desktop",
  );
});

test("unmatched state falls back, so the surface stays usable", () => {
  const resolver = resolverFor([{ name: "live", match: { app: "Live" } }]);
  const resolved = resolver.resolve({ app: "Mail" });
  assert.equal(resolved.name, "desktop");
  assert.equal(resolved.id, 0);
});

test("context ids are 1-based document positions and the fallback is 0", () => {
  const resolver = resolverFor([
    { name: "a", match: { app: "A" } },
    { name: "b", match: { app: "B" } },
  ]);
  assert.equal(resolver.resolve({ app: "A" }).id, 1);
  assert.equal(resolver.resolve({ app: "B" }).id, 2);
  assert.equal(resolver.resolve({ app: "C" }).id, 0);
});

test("empty state resolves to the fallback rather than throwing", () => {
  const resolver = resolverFor([{ name: "live", match: { app: "Live" } }]);
  assert.equal(resolver.resolve({}).name, "desktop");
  assert.equal(resolver.resolve(undefined).name, "desktop");
});
