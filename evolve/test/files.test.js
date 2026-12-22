"use strict";
// Runs files.js's real PowerShell (Windows) or sh (Linux) scripts against a throwaway home folder.
const test = require("node:test");
const assert = require("node:assert/strict");
const cp = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const files = require("../files");
const core = require("../core");

const windows = process.platform === "win32";
const home = fs.mkdtempSync(path.join(os.tmpdir(), "evolve-files-"));
const config = path.join(home, ".config", "opencode");
const skills = path.join(config, "skills");
const env = windows ? { USERPROFILE: home } : { HOME: home, XDG_CONFIG_HOME: "", XDG_DATA_HOME: "" };
const proc = {
	RunAsync: async (spec) => {
		const r = cp.spawnSync(spec.program, spec.args, { input: spec.stdin, env: { ...process.env, ...env, ...spec.env }, encoding: "utf8" });
		return { ok: r.status === 0, stdout: r.stdout, stderr: r.stderr };
	},
};
files.setPlatform(windows ? "windows" : "linux");
const skill = "---\nname: demo\ndescription: \"Use when demo\"\n---\n\nStep ñ.\n";

test.after(() => fs.rmSync(home, { recursive: true, force: true }));

test("without an OpenCode config folder nothing is created", async () => {
	const [err] = await files.paths(proc);
	assert.equal(files.classify(err), "noConfig");
	assert.equal(fs.existsSync(path.join(home, ".local")), false);
});

test("snapshot, hashes, read, restore and drop round-trip a review", async () => {
	fs.mkdirSync(path.join(skills, "demo"), { recursive: true });
	fs.writeFileSync(path.join(skills, "demo", "SKILL.md"), skill);
	const [e1, paths] = await files.paths(proc);
	assert.equal(e1, undefined);
	assert.equal(path.resolve(paths.skills), path.resolve(skills));

	const agent = core.base64(core.agentFile(paths.skills, [], windows));
	assert.deepEqual(await files.writeAgent(proc, agent), [undefined, "written"]);
	assert.deepEqual(await files.writeAgent(proc, agent), [undefined, "same"]);

	const [e2, before] = await files.snapshot(proc, "r-test");
	assert.equal(e2, undefined);
	assert.deepEqual(Object.keys(before), ["demo/SKILL.md"]);

	fs.writeFileSync(path.join(skills, "demo", "SKILL.md"), skill + "New step.\n");
	fs.mkdirSync(path.join(skills, "fresh", "references"), { recursive: true });
	fs.writeFileSync(path.join(skills, "fresh", "references", "a.md"), "hi");
	const [, after] = await files.hashes(proc);
	assert.deepEqual(core.diffSnapshots(before, after), [
		{ rel: "demo/SKILL.md", kind: "changed" },
		{ rel: "fresh/references/a.md", kind: "added" },
	]);

	const [, pair] = await files.read(proc, "r-test", "demo/SKILL.md");
	assert.equal(core.fromBase64(pair.before), skill);
	assert.equal(core.fromBase64(pair.after), skill + "New step.\n");
	const [, fresh] = await files.read(proc, "r-test", "fresh/references/a.md");
	assert.equal(fresh.before, null);

	assert.equal(await files.restore(proc, "r-test", "demo/SKILL.md"), undefined);
	assert.equal(fs.readFileSync(path.join(skills, "demo", "SKILL.md"), "utf8"), skill);
	assert.equal(await files.restore(proc, "r-test", "fresh/references/a.md"), undefined);
	assert.equal(fs.existsSync(path.join(skills, "fresh")), false, "an added file and its empty folders go");

	assert.equal(await files.drop(proc, ["r-test"]), undefined);
	assert.equal(fs.existsSync(path.join(paths.data, "runs", "r-test")), false);
});

test("paths outside the skills folder and bad run ids are refused before any script runs", async () => {
	assert.equal(await files.restore(proc, "r-test", "../outside.md"), "invalid path");
	assert.equal(await files.restore(proc, "r-test", "a\\b.md"), "invalid path");
	assert.equal(await files.restore(proc, "r-test", "C:/x.md"), "invalid path");
	assert.deepEqual(await files.read(proc, "../x", "demo/SKILL.md"), ["invalid path", undefined]);
	assert.deepEqual(await files.snapshot(proc, "R1"), ["invalid run id", undefined]);
});

test("inventory lists skills with their description; archive and unarchive move a skill out and back", async () => {
	fs.mkdirSync(path.join(skills, "umbrella", "references"), { recursive: true });
	fs.writeFileSync(path.join(skills, "umbrella", "SKILL.md"), "---\nname: umbrella\ndescription: \"Use when ñ things happen\"\n---\n\nBody\n");
	fs.writeFileSync(path.join(skills, "umbrella", "references", "a.md"), "abc");
	fs.mkdirSync(path.join(skills, "no-skill-md"), { recursive: true });
	const [err, rows] = await files.inventory(proc);
	assert.equal(err, undefined);
	const row = rows.find((r) => r.name === "umbrella");
	assert.equal(row.description, "Use when ñ things happen");
	assert.equal(row.files, 2);
	assert.ok(row.bytes > 40);
	assert.ok(!rows.some((r) => r.name === "no-skill-md"));

	const [e2, id] = await files.archive(proc, "umbrella", 20261220);
	assert.equal(e2, undefined);
	assert.equal(id, "umbrella-20261220");
	assert.equal(fs.existsSync(path.join(skills, "umbrella")), false);
	assert.equal(await files.unarchive(proc, id), undefined);
	assert.equal(fs.readFileSync(path.join(skills, "umbrella", "references", "a.md"), "utf8"), "abc");
	// A skill of the same name in the way blocks the restore instead of overwriting it.
	const [, id2] = await files.archive(proc, "umbrella", 20261221);
	fs.mkdirSync(path.join(skills, "umbrella"));
	assert.equal(files.classify(await files.unarchive(proc, id2)), "exists");
	assert.deepEqual(await files.archive(proc, "../x", 1234567890), ["invalid name", undefined]);
	assert.equal(await files.unarchive(proc, "../x-123456789"), "invalid archive");
});
