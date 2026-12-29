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
	// Another process changed the agent file: the next review writes it again instead of trusting its cache.
	fs.writeFileSync(path.join(paths.agents, "evolve.md"), "tampered");
	assert.deepEqual(await files.writeAgent(proc, agent), [undefined, "written"]);
	assert.equal(fs.readFileSync(path.join(paths.agents, "evolve.md"), "utf8"), core.agentFile(paths.skills, [], windows));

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

	assert.deepEqual(await files.baseline(proc, "r-test"), [undefined, before]);

	const [, read] = await files.readMany(proc, "r-test", ["demo/SKILL.md", "fresh/references/a.md"], 1000);
	assert.equal(core.fromBase64(read["demo/SKILL.md"].before), skill);
	assert.equal(core.fromBase64(read["demo/SKILL.md"].after), skill + "New step.\n");
	assert.equal(read["fresh/references/a.md"].before, null);
	const [, limited] = await files.readMany(proc, "r-test", ["demo/SKILL.md", "fresh/references/a.md"], 10);
	assert.deepEqual([limited["demo/SKILL.md"].large, limited["demo/SKILL.md"].after], [true, null], "a file over the limit is not read");
	assert.equal(limited["fresh/references/a.md"].large, false);

	assert.equal(await files.restore(proc, "r-test", "demo/SKILL.md", "changed"), undefined);
	assert.equal(fs.readFileSync(path.join(skills, "demo", "SKILL.md"), "utf8"), skill);
	assert.equal(await files.restore(proc, "r-test", "fresh/references/a.md", "added"), undefined);
	assert.equal(fs.existsSync(path.join(skills, "fresh")), false, "an added file and its empty folders go");

	assert.equal(await files.drop(proc, ["r-test"]), undefined);
	assert.equal(fs.existsSync(path.join(paths.data, "runs", "r-test")), false);
});

test("without its copy an undo removes nothing, whatever the change was", async () => {
	const file = path.join(skills, "kept", "SKILL.md");
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, skill);
	for (const kind of ["changed", "added", "deleted", undefined]) {
		const err = await files.restore(proc, "r-gone", "kept/SKILL.md", kind);
		assert.equal(files.classify(err), "noCopy", String(kind));
		assert.equal(fs.readFileSync(file, "utf8"), skill);
	}
	// The run's copy is there, but it never had this file: only a file the run added may go.
	const [, paths] = await files.paths(proc);
	fs.mkdirSync(path.join(paths.data, "runs", "r-part", "before"), { recursive: true });
	assert.equal(files.classify(await files.restore(proc, "r-part", "kept/SKILL.md", "changed")), "noCopy");
	assert.equal(fs.existsSync(file), true);
	assert.equal((await files.baseline(proc, "r-gone"))[0].includes("copy missing"), true);
	fs.rmSync(path.dirname(file), { recursive: true });
});

test("one process puts files back, stores what stays, and keeps what it replaced", async () => {
	const at = (...p) => path.join(skills, ...p);
	const write = (text, ...p) => {
		fs.mkdirSync(path.dirname(at(...p)), { recursive: true });
		fs.writeFileSync(at(...p), text);
	};
	write("one", "ñandú", "SKILL.md");
	write("two", "gone", "SKILL.md");
	write("same", "stays", "SKILL.md");
	assert.equal((await files.snapshot(proc, "r-many"))[0], undefined);
	write("one, edited", "ñandú", "SKILL.md");
	fs.rmSync(at("gone"), { recursive: true });
	write("same, better", "stays", "SKILL.md");
	write("run me", "stays", "scripts", "x.sh");
	let spawned = 0;
	const counting = { RunAsync: (spec) => (spawned++, proc.RunAsync(spec)) };
	const [err, failed] = await files.apply(counting, "r-many", [
		{ op: "changed", rel: "ñandú/SKILL.md" }, { op: "deleted", rel: "gone/SKILL.md" }, { op: "keep", rel: "stays/SKILL.md" },
		{ op: "added", rel: "stays/scripts/x.sh" }, { op: "changed", rel: "stays/never.md" },
	]);
	assert.equal(err, undefined);
	assert.equal(spawned, 1);
	assert.deepEqual(Object.keys(failed), ["stays/never.md"], "one file that cannot be put back does not stop the rest");
	assert.equal(fs.readFileSync(at("ñandú", "SKILL.md"), "utf8"), "one");
	assert.equal(fs.readFileSync(at("gone", "SKILL.md"), "utf8"), "two");
	assert.equal(fs.existsSync(at("stays", "scripts")), false);
	const [, paths] = await files.paths(proc);
	const replaced = path.join(paths.data, "runs", "r-many", "replaced");
	const stamp = fs.readdirSync(replaced)[0];
	assert.equal(fs.readFileSync(path.join(replaced, stamp, "ñandú", "SKILL.md"), "utf8"), "one, edited");
	assert.equal(fs.readFileSync(path.join(replaced, stamp, "stays", "scripts", "x.sh"), "utf8"), "run me");
	// The diff of a run shows what that run left, not what came after it.
	write("same, edited later", "stays", "SKILL.md");
	const [, texts] = await files.readMany(proc, "r-many", ["stays/SKILL.md", "ñandú/SKILL.md"], 1000, true);
	assert.deepEqual([texts["stays/SKILL.md"].after, texts["stays/SKILL.md"].saved], [core.base64("same, better"), true]);
	assert.deepEqual([texts["ñandú/SKILL.md"].after, texts["ñandú/SKILL.md"].saved], [core.base64("one"), false]);
	for (const name of ["ñandú", "gone", "stays"]) fs.rmSync(at(name), { recursive: true });
});

test("paths outside the skills folder and bad run ids are refused before any script runs", async () => {
	assert.equal(await files.restore(proc, "r-test", "../outside.md"), "invalid path");
	assert.equal(await files.restore(proc, "r-test", "a\\b.md"), "invalid path");
	assert.equal(await files.restore(proc, "r-test", "C:/x.md"), "invalid path");
	assert.deepEqual(await files.readMany(proc, "../x", ["demo/SKILL.md"], 10), ["invalid path", undefined]);
	assert.deepEqual(await files.readMany(proc, "r-test", ["demo/SKILL.md", "../x"], 10), ["invalid path", undefined]);
	assert.deepEqual(await files.apply(proc, "r-test", [{ op: "keep", rel: "a\nadded\tb" }]), ["invalid path", undefined]);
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

test("inventory reads backslashes and quotes in a description through the sh script", async (t) => {
	const sh = windows
		? [path.join(process.env.ProgramFiles || "C:\\Program Files", "Git", "usr", "bin", "sh.exe"), path.join(process.env.ProgramFiles || "C:\\Program Files", "Git", "bin", "sh.exe")].find((p) => fs.existsSync(p))
		: "sh";
	if (!sh) return t.skip("sh is not available");
	const name = "quoted";
	const dir = path.join(skills, name);
	fs.mkdirSync(dir, { recursive: true });
	const description = 'Use C:\\work\\new "quoted" and\t tabs';
	fs.writeFileSync(path.join(dir, "SKILL.md"), "---\nname: " + name + "\ndescription: " + description + "\n---\n");
	let shProc = proc;
	if (windows) {
		const homePosix = home.replace(/\\/g, "/").replace(/^([A-Za-z]):/, (_, drive) => "/" + drive.toLowerCase());
		const bin = path.dirname(sh).replace(/\\/g, "/");
		const shEnv = { HOME: homePosix, XDG_CONFIG_HOME: "", XDG_DATA_HOME: "", PATH: bin + ":" + bin.replace(/\/usr\/bin$/, "/bin") + ":" + process.env.PATH };
		const scriptFile = path.join(home, "sh-script.sh");
		shProc = {
			RunAsync: async (spec) => {
				// Windows mangles quotes and backslashes in an argv script; a script file runs the same text byte for byte.
				fs.writeFileSync(scriptFile, spec.args[1], "utf8");
				const r = cp.spawnSync(sh, [scriptFile.replace(/\\/g, "/")], { input: spec.stdin, env: { ...process.env, ...shEnv, ...spec.env }, encoding: "utf8" });
				return { ok: r.status === 0, stdout: r.stdout, stderr: r.stderr };
			},
		};
	}
	files.setPlatform("linux");
	try {
		const [err, rows] = await files.inventory(shProc);
		assert.equal(err, undefined);
		const row = rows.find((r) => r.name === name);
		assert.equal(row.description, 'Use C:\\work\\new "quoted" and tabs');
	} finally {
		files.setPlatform(windows ? "windows" : "linux");
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("linked skills are left out of the copy, the inventory and what the reviewer may edit", async () => {
	const outside = path.join(home, "elsewhere", "linked");
	fs.mkdirSync(outside, { recursive: true });
	fs.writeFileSync(path.join(outside, "SKILL.md"), skill);
	fs.mkdirSync(path.join(skills, "own"), { recursive: true });
	fs.writeFileSync(path.join(skills, "own", "SKILL.md"), skill);
	const link = path.join(skills, "linked");
	fs.symlinkSync(outside, link, windows ? "junction" : "dir");
	try {
		assert.deepEqual(await files.linked(proc), [undefined, ["linked"]]);
		const [err, before] = await files.snapshot(proc, "r-link");
		assert.equal(err, undefined, "a link does not stop the review");
		assert.equal("own/SKILL.md" in before, true);
		assert.equal(Object.keys(before).some((rel) => rel.startsWith("linked/")), false);
		const [, rows] = await files.inventory(proc);
		assert.equal(rows.some((row) => row.name === "linked"), false);
		await files.drop(proc, ["r-link"]);
		assert.equal(fs.existsSync(path.join(outside, "SKILL.md")), true, "dropping the copy leaves the linked folder alone");
	} finally {
		fs.unlinkSync(link);
	}
	assert.deepEqual(await files.linked(proc), [undefined, []]);
	fs.rmSync(path.join(skills, "own"), { recursive: true });
});
