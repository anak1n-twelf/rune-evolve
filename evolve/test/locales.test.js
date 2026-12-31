"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const en = require("../locales/en.json");
const es = require("../locales/es.json");

test("English and Spanish have the same keys and every key init.js names exists", () => {
	assert.deepEqual(Object.keys(es).sort(), Object.keys(en).sort());
	const sources = ["init.js", "panel.js", "app.js"].map((name) => fs.readFileSync(require.resolve("../" + name.replace(/\.js$/, "")), "utf8"));
	const has = (k) => k in en || k + ".one" in en;
	for (const src of sources) {
		for (const m of src.matchAll(/\bt\("([a-zA-Z.]+)"/g)) {
			if (!m[1].endsWith(".")) assert.ok(has(m[1]), "missing locale key " + m[1]);
		}
	}
	// Keys built at run time: t("reason." + r), t("reasonLabel." + reason), t("toast.skip." + skip), t("toast." + refused).
	for (const r of ["deleted", "type", "size", "secret", "override", "frontmatter", "unreadable", "locked", "tooBig", "tooManySkills"]) assert.ok(has("reason." + r), r);
	for (const r of ["tools", "recovered", "correction", "manual", "curator"]) assert.ok(has("reasonLabel." + r), r);
	for (const r of ["reviewer", "child", "maintenance"]) assert.ok(has("toast.skip." + r), r);
	for (const r of ["busy", "readOnly", "remote", "unavailable"]) assert.ok(has("toast." + r), r);
	for (const id of ["auto", "threshold", "model", "curator", "scope", "locked"]) assert.ok(has("settings." + id), id);
	for (const v of ["evolve", "all"]) assert.ok(has("settings.scope." + v), v);
});
