"use strict";
// Every control the plugin draws, against the props the host of record accepts: it refuses an unknown one, and the
// whole surface with it. test/host-props.json is that list, taken from the host's typings (contract 1.23).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const known = require("./host-props.json");
const root = path.join(__dirname, "..");
const files = ["init.js", "panel.js"];

// The names at the top level of the object literal that starts at `at`.
function keysOf(text, at) {
  const out = [];
  let depth = 0;
  let expect = false;
  for (let i = at; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      for (i += 1; i < text.length && text[i] !== ch; i += 1) if (text[i] === "\\") i += 1;
      expect = false;
      continue;
    }
    if (ch === "/" && text[i + 1] === "/") {
      i = text.indexOf("\n", i);
      continue;
    }
    if (ch === "{" || ch === "(" || ch === "[") {
      depth += 1;
      expect = depth === 1;
      continue;
    }
    if (ch === "}" || ch === ")" || ch === "]") {
      depth -= 1;
      if (depth === 0) return out;
      continue;
    }
    if (depth === 1 && ch === ",") {
      expect = true;
      continue;
    }
    if (/\s/.test(ch)) continue;
    if (expect && depth === 1) {
      const name = /^(\w+)\s*:/.exec(text.slice(i, i + 60));
      if (name) out.push(name[1]);
      expect = false;
    }
  }
  return out;
}

test("no control is given a prop its host does not know", () => {
  let seen = 0;
  const wrong = [];
  for (const file of files) {
    const text = fs.readFileSync(path.join(root, file), "utf8");
    for (const match of text.matchAll(/\bui\.(\w+)\(\s*(?:clean\(\s*)?(\{)?/g)) {
      const props = known[match[1]];
      if (!props) {
        if (match[1] !== "embed" && match[1] !== "hex") wrong.push(`${file}: ui.${match[1]} is not a control of the host`);
        continue;
      }
      if (!match[2]) continue;
      seen += 1;
      for (const key of keysOf(text, match.index + match[0].length - 1)) {
        if (!props.includes(key)) wrong.push(`${file}:${text.slice(0, match.index).split("\n").length} ui.${match[1]} has no prop ${key}`);
      }
    }
  }
  assert.ok(seen > 60, "the controls were found");
  assert.deepEqual(wrong, []);
});
