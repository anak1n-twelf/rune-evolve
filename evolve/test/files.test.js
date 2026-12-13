const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const files = require("../files");
const model = require("../model");

const platforms = process.platform === "win32" ? ["windows"] : ["linux"];
if (process.platform === "win32" && process.env.EVOLVE_TEST_SH) platforms.push("linux");
function serviceFor(home) {
	return {
		RunAsync(spec) {
			const command = spec.program === "sh" ? process.env.EVOLVE_TEST_SH || "sh" : spec.program;
			const dir = home.replace(/\\/g, "/").replace(/^([A-Za-z]):/, "/$1");
			const result = spawnSync(command, spec.args, {
				input: spec.stdin, encoding: "utf8", windowsHide: true, timeout: 12000,
				env: { ...process.env, USERPROFILE: home, HOME: dir, XDG_CONFIG_HOME: dir + "/.config", ...spec.env },
			});
			if (result.error) throw result.error;
			return { ok: result.status === 0, stderr: result.stderr, stdout: result.stdout };
		},
	};
}

for (const platform of platforms) {
	test(platform + " guards edits and round-trips disable, enable, patch and undo", async (t) => {
		const home = fs.mkdtempSync(path.join(os.tmpdir(), "evolve-test-"));
		t.after(() => fs.rmSync(home, { recursive: true, force: true }));
		const config = path.join(home, ".config", "opencode");
		fs.mkdirSync(config, { recursive: true });
		const id = "evo-check-data";
		const file = path.join(config, "skills", id, "SKILL.md");
		files.setPlatform(platform);
		const service = serviceFor(home);

		const old = model.base64("Prueba ñ\n");
		const next = model.base64("Revisión actualizada\n");
		assert.equal(await files.writeSkill(service, id, old, "create"), undefined);
		assert.equal(fs.readFileSync(file, "utf8"), "Prueba ñ\n");
		assert.equal(await files.toggleSkill(service, id, false, old), undefined);
		assert.ok(await files.writeSkill(service, id, next, "create"));
		assert.equal(await files.toggleSkill(service, id, true, old), undefined);
		assert.equal(await files.writeSkill(service, id, next, "patch", old), undefined);
		assert.equal(files.classify(await files.writeSkill(service, id, old, "patch", old)), "conflict");
		assert.ok(await files.toggleSkill(service, id, false, old));
		assert.ok(await files.removeSkill(service, id, old));
		assert.equal(fs.readFileSync(file, "utf8"), "Revisión actualizada\n");
		assert.equal(await files.removeSkill(service, id, next), undefined);
		assert.equal(fs.existsSync(file), false);
	});

	test(platform + " a refused AGENTS.md write keeps the file and its backup", async (t) => {
		const home = fs.mkdtempSync(path.join(os.tmpdir(), "evolve-test-"));
		t.after(() => fs.rmSync(home, { recursive: true, force: true }));
		const config = path.join(home, ".config", "opencode");
		fs.mkdirSync(config, { recursive: true });
		const file = path.join(config, "AGENTS.md");
		const backup = file + ".evolve-backup";
		files.setPlatform(platform);
		const service = serviceFor(home);
		const a = model.base64("\ufeffA\n"), b = model.base64("\ufeffA\nB\n");
		assert.equal(await files.writeAgents(service, "", a), undefined);
		assert.equal(await files.writeAgents(service, a, b), undefined);
		assert.equal(fs.readFileSync(backup, "utf8"), "\ufeffA\n");
		const [readErr, current] = await files.readAgents(service);
		assert.equal(readErr, undefined);
		assert.equal(model.fromBase64(current), "\ufeffA\nB\n");
		// Stale: Evolve still thinks the file is "A". Nothing changes, the backup included.
		assert.equal(files.classify(await files.writeAgents(service, a, model.base64("C\n"))), "changed");
		assert.equal(fs.readFileSync(file, "utf8"), "\ufeffA\nB\n");
		assert.equal(fs.readFileSync(backup, "utf8"), "\ufeffA\n");
	});
}
