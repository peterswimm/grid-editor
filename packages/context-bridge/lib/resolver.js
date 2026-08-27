"use strict";

/**
 * Turns a desktop state into a context.
 *
 * Pure and synchronous: given the focused application, window title and
 * whatever else the sources report, pick the first matching context from the
 * binding document. Everything time-dependent lives in `tracker.js`.
 */

/**
 * Compile a match pattern into a predicate.
 *
 * Patterns are case-insensitive and support `*` as a wildcard, which covers
 * essentially every real rule ("Ableton Live*", "*.drp", "*Fusion*") without
 * asking anyone to write a regular expression in a config file. An array
 * matches if any entry matches.
 */
function compilePattern(pattern) {
  if (Array.isArray(pattern)) {
    const predicates = pattern.map(compilePattern);
    return (value) => predicates.some((predicate) => predicate(value));
  }

  const source = String(pattern)
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  const regex = new RegExp(`^${source}$`, "i");
  return (value) => typeof value === "string" && regex.test(value);
}

/** Fields a context may match on, in the order they are reported. */
const MATCH_FIELDS = ["app", "title", "path", "transport", "layer"];

function compileMatcher(match) {
  const checks = [];
  for (const field of MATCH_FIELDS) {
    if (match?.[field] === undefined) {
      continue;
    }
    const predicate = compilePattern(match[field]);
    checks.push((state) => predicate(state?.[field]));
  }
  // A context with no match block matches nothing on its own; it can still be
  // selected by name as the fallback.
  if (checks.length === 0) {
    return () => false;
  }
  return (state) => checks.every((check) => check(state));
}

class ContextResolver {
  /**
   * @param {object} document a validated binding document
   */
  constructor(document) {
    this.document = document;
    this.matchers = document.contexts.map((context) => ({
      context,
      matches: compileMatcher(context.match),
    }));
  }

  /**
   * Resolve a desktop state to a context.
   *
   * Contexts are tried in document order and the first match wins, so the file
   * reads as a priority list — narrow rules on top, broad ones underneath.
   * Returns the document's fallback when nothing matches, which is what keeps
   * the surface usable while an unmapped application is focused.
   *
   * Context ids are 1-based document positions; the fallback is always 0. The
   * device only ever sees the id, so it stays stable as long as the order does.
   */
  resolve(state) {
    for (let index = 0; index < this.matchers.length; ++index) {
      const { context, matches } = this.matchers[index];
      if (matches(state)) {
        return { id: index + 1, name: context.name, context };
      }
    }
    return {
      id: 0,
      name: this.document.fallback.name,
      context: this.document.fallback,
    };
  }
}

module.exports = { ContextResolver, compilePattern, MATCH_FIELDS };
