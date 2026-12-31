#!/usr/bin/env node
// Checks the root package.json that lets `opencode plugin add` install Evolve from the repository.
// Run from anywhere: node dev/check-package.mjs
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const errors = [];
const fail = (message) => errors.push(message);

let pkg;
try {
	pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
} catch (e) {
	console.error("check-package: package.json: " + e.message);
	process.exit(1);
}

const toml = readFileSync(join(root, "evolve", "plugin.toml"), "utf8");
const version = (/^version = "([^"]+)"/m.exec(toml) || [])[1];
if (!version) fail("evolve/plugin.toml has no version");
if (pkg.name !== "rune-evolve") fail("package.json name is not rune-evolve: " + pkg.name);
if (pkg.version !== version) fail("package.json version " + pkg.version + " differs from plugin.toml " + version);
if ("type" in pkg) fail('package.json sets "type"; the GUI files are CommonJS');

const exportsMap = pkg.exports && typeof pkg.exports === "object" ? pkg.exports : {};
const gui = exportsMap["./gui-experimental"];
if (typeof gui !== "string" || gui === "") fail('package.json exports["./gui-experimental"] is missing');
else if (basename(gui) !== "plugin.toml") fail("exports[./gui-experimental] does not point to plugin.toml: " + gui);
for (const [key, target] of Object.entries(exportsMap)) {
	if (typeof target !== "string" || target === "") {
		fail("exports[" + key + "] is not a path: " + JSON.stringify(target));
		continue;
	}
	const full = resolve(root, target);
	if (!existsSync(full)) fail("exports[" + key + "] target is missing: " + target);
}
if (typeof gui === "string" && gui !== "" && !existsSync(resolve(root, gui))) fail("exports[./gui-experimental] target is missing: " + gui);

const files = Array.isArray(pkg.files) ? pkg.files : [];
if (files.length === 0) fail("package.json has no files list");
for (const entry of files) {
	const full = resolve(root, entry);
	if (!existsSync(full) || !statSync(full).isFile()) fail("files entry is missing or not a file: " + entry);
}
// What the plugin needs at runtime: plugin.toml, the two GUI halves and their modules, both locales and the two icons init.js names.
const required = [
	"evolve/plugin.toml",
	"evolve/app.js",
	"evolve/init.js",
	"evolve/panel.js",
	"evolve/core.js",
	"evolve/files.js",
	"evolve/locales/en.json",
	"evolve/locales/es.json",
	"evolve/icons/evolve-learned.svg",
	"evolve/icons/evolve-working.svg",
];
for (const entry of required) {
	if (!files.includes(entry)) fail("files list does not ship " + entry);
	if (!existsSync(join(root, entry)) || !statSync(join(root, entry)).isFile()) fail("runtime file is missing: " + entry);
}

if (errors.length > 0) {
	for (const error of errors) console.error("check-package: " + error);
	process.exit(1);
}
console.log("check-package: ok (rune-evolve " + pkg.version + ", gui " + gui + ", " + files.length + " files)");
