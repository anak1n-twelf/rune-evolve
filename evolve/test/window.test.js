"use strict";
// Loads init.js against a fake host: a server that answers like OpenCode's v2 API (fork, PATCH, agent, prompt, a
// message list with idle markers) and fake file operations over an in-memory skills folder. Events are sent in
// the shapes the server emits today (see core.test.js), so a review has to start from them.
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const core = require("../core");

const skill = (name, body) => "---\nname: " + name + "\ndescription: \"Use when " + name + "\"\n---\n\n" + body + "\n";

function hash(text) {
	let h = 0;
	for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
	return String(h);
}

function load({ reviewerWrites, agentFails, sessionInfo, reviewerText, initialState } = {}) {
	const values = initialState ? { state: core.saveState(initialState) } : {};
	const signal = () => ({ Connect() {}, Fire() {}, Version: () => 0 });
	const handlers = [];
	const calls = [];
	const toasts = [];
	const commands = {};
	let panel;
	let pill;
	let settings;
	// The skills folder and the copies taken for each run.
	let skills = { "rune-ui/SKILL.md": skill("rune-ui", "1. Build the plugin.") };
	const runs = {};
	const archives = {};
	let forkMessages = [];
	const files = {
		setPlatform() {},
		platform: async () => "windows",
		paths: async () => [undefined, { skills: "C:\\u\\.config\\opencode\\skills", agents: "C:\\u\\.config\\opencode\\agents", data: "C:\\u\\data" }],
		writeAgent: async (_, b64) => {
			files.agent = core.fromBase64(b64);
			return [undefined, "written"];
		},
		snapshot: async (_, runId) => {
			runs[runId] = { ...skills };
			return [undefined, Object.fromEntries(Object.entries(skills).map(([k, v]) => [k, hash(v)]))];
		},
		hashes: async () => [undefined, Object.fromEntries(Object.entries(skills).map(([k, v]) => [k, hash(v)]))],
		read: async (_, runId, rel) => {
			const before = runs[runId] && rel in runs[runId] ? core.base64(runs[runId][rel]) : null;
			const after = rel in skills ? core.base64(skills[rel]) : null;
			return [undefined, { before, after }];
		},
		restore: async (_, runId, rel) => {
			if (rel in runs[runId]) skills[rel] = runs[runId][rel];
			else delete skills[rel];
			return undefined;
		},
		drop: async (_, ids) => {
			for (const id of ids) delete runs[id];
			return undefined;
		},
		inventory: async () => {
			const names = [...new Set(Object.keys(skills).filter((k) => /^[^/]+\/SKILL\.md$/.test(k)).map((k) => k.split("/")[0]))].sort();
			return [undefined, names.map((name) => {
				const own = Object.keys(skills).filter((k) => k.startsWith(name + "/"));
				const fm = core.frontmatter(skills[name + "/SKILL.md"]);
				return { name, description: fm ? fm.description : "", files: own.length, bytes: own.reduce((n, k) => n + skills[k].length, 0) };
			})];
		},
		archive: async (_, name, stamp) => {
			const own = Object.keys(skills).filter((k) => k.startsWith(name + "/"));
			if (own.length === 0) return ["skill missing", undefined];
			const id = name + "-" + stamp;
			archives[id] = {};
			for (const k of own) {
				archives[id][k] = skills[k];
				delete skills[k];
			}
			return [undefined, id];
		},
		unarchive: async (_, id) => {
			const name = id.replace(/-[0-9]+$/, "");
			if (Object.keys(skills).some((k) => k.startsWith(name + "/"))) return "skill exists";
			Object.assign(skills, archives[id]);
			delete archives[id];
			return undefined;
		},
		classify: (r) => (String(r).includes("skill exists") ? "exists" : "failed"),
	};
	const server = {
		OnEvent: (prefix) => ({ Connect: (fn) => handlers.push({ prefix, fn }) }),
		EncodeUri: encodeURIComponent,
		CanWrite: () => true,
		async RequestAsync(method, path, body) {
			calls.push({ method, path, body });
			if (path.endsWith("/fork")) return { ok: true, json: { id: "ses_fork", metadata: { bots: { id: "x" } } } };
			if (method === "POST" && path === "/api/session") return { ok: true, json: { id: "ses_cur" } };
			if (path.endsWith("/agent")) return agentFails ? { ok: false, status: 400, text: "unknown agent" } : { ok: true, json: {} };
			if (/\/(ses_fork|ses_cur)\/message\?limit=1&/.test(path)) return { ok: true, json: [{ id: "msg_010", type: "user" }] };
			if (path.endsWith("/prompt")) {
				// The reviewer edits the skills folder through its tools, then its turn ends.
				if (reviewerWrites) reviewerWrites(skills, body.text);
				forkMessages = [
					{ id: "msg_013", type: "idle", outcome: "succeeded" },
					{ id: "msg_012", type: "assistant", content: [{ type: "text", text: reviewerText ?? "Updated rune-ui with the reload step." }] },
					{ id: "msg_011", type: "assistant", content: [{ type: "text", text: "Reading the skill…" }] },
				];
				return { ok: true, json: {} };
			}
			if (/\/(ses_fork|ses_cur)\/message\?limit=8&/.test(path)) return { ok: true, json: forkMessages };
			return { ok: true, json: {} };
		},
	};
	const services = {
		I18n: { T: (key, args) => key + (args ? JSON.stringify(args) : ""), Changed: signal() },
		Server: server,
		Servers: { Current: () => "local" },
		Sessions: { Get: (id) => (sessionInfo && sessionInfo[id]) || { title: "Fix the build", directory: "D:\\code\\proj", metadata: {} }, Routed: () => ({ id: "ses_main" }) },
		Store: { Value: (name, fallback) => ({ Changed: signal(), Get: () => (name in values ? values[name] : fallback), Set: (v) => { values[name] = v; }, Version: () => 0 }) },
		Toast: { Show: (spec) => { toasts.push(spec); return { Dismiss() {} }; }, Info: (title) => toasts.push({ title }) },
		Process: {},
		Layout: { OpenPanel() {}, OpenSettings() {}, PanelState: () => "closed" },
		App: { Platform: "windows" },
	};
	const nodes = [];
	const ui = new Proxy({}, { get: (_, name) => (...args) => { nodes.push({ name, args }); return { name, args }; } });
	const deps = { "@opencode/plugin": { defineWindow: (fn) => fn }, "@opencode/ui": ui, "./core": core, "./files": files };
	const sandbox = { require: (n) => deps[n], module: {}, task: { wait: async () => {}, spawn: (fn) => fn() } };
	vm.createContext(sandbox);
	vm.runInContext(fs.readFileSync(require.resolve("../init"), "utf8"), sandbox);
	sandbox.module.exports({
		id: "evolve",
		GetService: (name) => {
			if (!(name in services)) throw new Error("no service " + name);
			return services[name];
		},
		CreateSignal: signal,
		Disposing: signal(),
		AddPanel: (spec) => { panel = spec; },
		AddComposerPill: (spec) => { pill = spec; },
		AddCommand: (spec) => { commands[spec.id] = spec; },
		AddMenuItem() {},
		AddSettingsPage: (spec) => { settings = spec; },
	});
	const emit = async (type, data) => {
		for (const h of handlers) if (type.startsWith(h.prefix)) await h.fn({ type, serverId: "local", data });
		// The review runs in task.spawn (synchronous here) but awaits promises: let them settle.
		for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r));
	};
	const view = { Memo: (_, __, build) => build() };
	return {
		values, calls, toasts, commands, emit, files, nodes, archives,
		skills: () => skills,
		state: () => core.loadState(values.state),
		renderPanel: () => { nodes.length = 0; panel.render(view, { sessionId: "ses_main" }); return nodes; },
		// Opens a run's details (closed by default) and returns the panel drawn again.
		openRun: (runId) => {
			nodes.length = 0;
			panel.render(view, { sessionId: "ses_main" });
			const toggle = nodes.find((n) => n.name === "button" && n.args[0].key === "run-" + runId + "-toggle");
			if (!toggle) throw new Error("no details button for " + runId);
			toggle.args[0].onPress();
			nodes.length = 0;
			panel.render(view, { sessionId: "ses_main" });
			return nodes;
		},
		renderSettings: () => { nodes.length = 0; settings.render(view); return nodes; },
		pill: (sessionId) => pill.show({ sessionId }),
	};
}

async function correct(h, sessionId) {
	await h.emit("session.inbox.enqueued", { sessionID: sessionId, inboxID: "in_" + sessionId, item: { type: "user", payload: { text: "no, always reload Rune after editing init.js" }, delivery: "steer" } });
}

async function busySession(h, sessionId, n) {
	for (let i = 0; i < n; i++) {
		await h.emit("session.tool.success", { sessionID: sessionId, assistantMessageID: "msg_a", id: "call_" + i, executed: true, content: [] });
	}
}

test("a long session alone is not reviewed; a correction is, on the evolve agent, keeping a valid skill edit", async () => {
	const h = load({ reviewerWrites: (s) => { s["rune-ui/SKILL.md"] = skill("rune-ui", "1. Build the plugin.\n2. Reload Rune after editing init.js."); } });
	await busySession(h, "ses_main", 40);
	await h.emit("session.execution.succeeded", { sessionID: "ses_main" });
	assert.equal(h.calls.filter((c) => c.path.endsWith("/fork")).length, 0, "40 calls are not evidence");
	await correct(h, "ses_main");
	await h.emit("session.execution.succeeded", { sessionID: "ses_main" });
	const paths = h.calls.map((c) => c.method + " " + c.path.replace(/\?.*/, ""));
	assert.deepEqual(paths.filter((p) => !p.startsWith("GET")), [
		"POST /api/session/ses_main/fork",
		"PATCH /api/session/ses_fork",
		"POST /api/session/ses_fork/agent",
		"POST /api/session/ses_fork/prompt",
		"PATCH /api/session/ses_fork",
	]);
	const patch = h.calls.find((c) => c.method === "PATCH").body;
	assert.equal(patch.archived, true);
	assert.equal(patch.metadata.bots, null, "inherited metadata is cleared");
	assert.equal(patch.metadata.evolve.reviewer, true);
	assert.equal(h.calls.find((c) => c.path.endsWith("/agent")).body.agent, "evolve");
	assert.match(h.calls.find((c) => c.path.endsWith("/prompt")).body.text, /Saving NOTHING is the normal outcome/);
	assert.match(h.files.agent, /hidden: true/);
	const state = h.state();
	assert.equal(state.ledger.length, 1);
	assert.equal(state.ledger[0].reason, "correction");
	assert.equal(state.ledger[0].summary, "Updated rune-ui with the reload step.");
	assert.deepEqual(state.ledger[0].changes.map((c) => [c.rel, c.status, c.added, c.removed]), [["rune-ui/SKILL.md", "kept", 1, 0]]);
	assert.equal(state.sessions.ses_main.tools, 0);
	assert.ok(state.reviewers.includes("ses_fork"));
	assert.match(h.toasts.pop().title, /toast.improved/);
	// The fork's own events never count toward a review of the fork.
	await busySession(h, "ses_fork", 30);
	await h.emit("session.execution.succeeded", { sessionID: "ses_fork" });
	assert.equal(h.calls.filter((c) => c.path.endsWith("/fork")).length, 1);
});

test("a deletion, a script and a broken skill are put back; undo restores the kept change", async () => {
	const h = load({
		reviewerWrites: (s) => {
			s["rune-ui/SKILL.md"] = skill("rune-ui", "1. Build.\n2. Reload.");
			s["new-skill/SKILL.md"] = skill("other-name", "body");
			s["rune-ui/scripts/x.ps1"] = "Remove-Item C:\\";
			s["helper/SKILL.md"] = skill("helper", "Steps.");
		},
	});
	h.skills()["old/SKILL.md"] = skill("old", "keep me");
	const before = h.skills()["rune-ui/SKILL.md"];
	const write = h.skills;
	// The reviewer also deletes a skill.
	const original = h.calls;
	await h.commands.review.run();
	assert.ok(original.some((c) => c.path.endsWith("/fork")));
	const run = h.state().ledger[0];
	const by = Object.fromEntries(run.changes.map((c) => [c.rel, c]));
	assert.equal(by["new-skill/SKILL.md"].status, "reverted");
	assert.deepEqual(by["new-skill/SKILL.md"].reasons, ["frontmatter"]);
	assert.equal(by["rune-ui/scripts/x.ps1"].status, "reverted");
	assert.equal(by["helper/SKILL.md"].status, "kept");
	assert.ok(!("new-skill/SKILL.md" in write()) && !("rune-ui/scripts/x.ps1" in write()));
	assert.equal(run.reason, "manual");
	// Undo from the panel puts the file back as it was before the review.
	const undo = h.openRun(run.id).find((n) => n.name === "iconButton" && n.args[0].key === run.id + "|rune-ui/SKILL.md-undo");
	await undo.args[0].onPress();
	for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
	assert.equal(write()["rune-ui/SKILL.md"], before);
	assert.equal(h.state().ledger[0].changes.find((c) => c.rel === "rune-ui/SKILL.md").status, "undone");
});

test("the reviewer may not delete a skill", async () => {
	const h = load({ reviewerWrites: (s) => { delete s["rune-ui/SKILL.md"]; } });
	await h.commands.review.run();
	assert.ok("rune-ui/SKILL.md" in h.skills());
	assert.deepEqual(h.state().ledger[0].changes[0].reasons, ["deleted"]);
});

test("if OpenCode refuses the evolve agent, nothing is prompted and the user is told", async () => {
	const h = load({ agentFails: true, reviewerWrites: (s) => { s["x/SKILL.md"] = "nope"; } });
	await h.commands.review.run();
	assert.ok(!h.calls.some((c) => c.path.endsWith("/prompt")));
	assert.ok(h.toasts.some((t) => /toast.agentFailed/.test(t.title)));
	// The fork is still archived.
	assert.equal(h.calls.filter((c) => c.method === "PATCH").pop().body.archived, true);
});

test("a review with nothing to change leaves no ledger entry and drops its copy", async () => {
	const h = load({});
	await h.commands.review.run();
	assert.equal(h.state().ledger.length, 0);
	assert.equal(h.state().stats.reviews, 1);
	assert.ok(h.toasts.some((t) => /toast.nothing/.test(t.title)));
});

test("subagent sessions, bots and memory maintenance are not reviewed automatically", async () => {
	const h = load({
		sessionInfo: {
			ses_child: { parentId: "ses_main", metadata: {} },
			ses_bot: { agent: "bot-alba", metadata: {} },
			ses_mem: { metadata: { homeMemoryMaintenance: true } },
		},
	});
	for (const id of ["ses_child", "ses_bot", "ses_mem"]) {
		await busySession(h, id, 40);
		await correct(h, id);
		await h.emit("session.execution.succeeded", { sessionID: id });
	}
	assert.equal(h.calls.filter((c) => c.path.endsWith("/fork")).length, 0);
});

test("the panel and the settings page render", () => {
	const h = load({});
	const panel = h.renderPanel();
	assert.ok(panel.some((n) => n.name === "text" && /panel.emptyTitle/.test(n.args[0])));
	const settings = h.renderSettings();
	assert.ok(settings.some((n) => n.name === "settingsRow" && n.args[0].id === "threshold"));
	assert.ok(settings.some((n) => n.name === "settingsRow" && n.args[0].id === "locked-none"));
});

test("undo asks first when the file changed after the review, and Undo anyway restores it", async () => {
	const h = load({ reviewerWrites: (s) => { s["rune-ui/SKILL.md"] = skill("rune-ui", "1. Build the plugin.\n2. Reload."); } });
	const original = h.skills()["rune-ui/SKILL.md"];
	await h.commands.review.run();
	const run = h.state().ledger[0];
	// Something else (the user, OpenCode's memory maintenance) edits the file afterwards.
	h.skills()["rune-ui/SKILL.md"] = skill("rune-ui", "1. Build the plugin.\n2. Reload.\n3. Edited by hand.");
	const press = async () => {
		const btn = h.openRun(run.id).find((n) => n.name === "iconButton" && n.args[0].key === run.id + "|rune-ui/SKILL.md-undo");
		await btn.args[0].onPress();
		for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
	};
	await press();
	assert.match(h.skills()["rune-ui/SKILL.md"], /Edited by hand/);
	const ask = h.toasts.pop();
	assert.match(ask.title, /toast.undoChanged/);
	await ask.actions[0].run();
	for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
	assert.equal(h.skills()["rune-ui/SKILL.md"], original);
	assert.equal(h.state().ledger[0].changes[0].status, "undone");
});

test("curate now: the curator merges an Evolve skill into an umbrella, Evolve archives it, and Restore brings it back", async () => {
	const curatorText = 'Merged build-fix into rune-ui.\n```json\n{"consolidations": [{"from": "build-fix", "into": "rune-ui", "reason": "same class of work"}, {"from": "users-skill", "into": "rune-ui", "reason": "x"}]}\n```';
	const h = load({
		reviewerText: curatorText,
		initialState: { ...core.emptyState(), created: ["build-fix"] },
		reviewerWrites: (s, prompt) => {
			assert.match(prompt, /skill CURATOR/);
			assert.match(prompt, /- build-fix \[may-absorb/);
			assert.match(prompt, /- users-skill \[keep-as-is/);
			s["rune-ui/SKILL.md"] = skill("rune-ui", "1. Build the plugin.\n\n## Build failures\n- Create build.config.json first.");
		},
	});
	h.skills()["build-fix/SKILL.md"] = skill("build-fix", "Create build.config.json first.");
	h.skills()["users-skill/SKILL.md"] = skill("users-skill", "Mine.");
	await h.commands.curate.run();
	const paths = h.calls.filter((c) => c.method !== "GET").map((c) => c.method + " " + c.path);
	assert.deepEqual(paths, [
		"POST /api/session",
		"PATCH /api/session/ses_cur",
		"POST /api/session/ses_cur/agent",
		"POST /api/session/ses_cur/prompt",
		"PATCH /api/session/ses_cur",
	]);
	assert.equal(h.calls.find((c) => c.method === "PATCH").body.metadata.evolve.curator, true);
	assert.ok(!("build-fix/SKILL.md" in h.skills()), "the absorbed Evolve skill is archived");
	assert.ok("users-skill/SKILL.md" in h.skills(), "the user's own skill is never archived by default");
	const run = h.state().ledger[0];
	assert.equal(run.reason, "curator");
	assert.deepEqual(run.changes.map((c) => [c.rel, c.kind, c.status]), [["rune-ui/SKILL.md", "changed", "kept"], ["build-fix/", "archived", "kept"]]);
	assert.equal(run.summary, "Merged build-fix into rune-ui.");
	assert.equal(h.state().curator.dirty, false);
	assert.ok(h.state().curator.last > 0);
	assert.match(h.toasts.pop().title, /toast.curated/);
	const restore = h.openRun(run.id).find((n) => n.name === "iconButton" && n.args[0].key === run.id + "|build-fix/-undo");
	await restore.args[0].onPress();
	for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
	assert.ok("build-fix/SKILL.md" in h.skills());
	assert.equal(h.state().ledger[0].changes[1].status, "undone");
});

test("the weekly curator runs after a turn when it is due, with only the unused-skill pass if nothing changed", async () => {
	const old = Date.now() - 70 * 24 * 60 * 60 * 1000;
	const h = load({
		initialState: { ...core.emptyState(), created: ["stale-one"], firstSeen: { "stale-one": old, "rune-ui": old }, curator: { last: old, dirty: false } },
	});
	h.skills()["stale-one/SKILL.md"] = skill("stale-one", "Old.");
	await h.emit("session.execution.succeeded", { sessionID: "ses_main" });
	assert.ok(!h.calls.some((c) => c.path === "/api/session"), "no model pass without changes since the last one");
	assert.ok(!("stale-one/SKILL.md" in h.skills()));
	assert.ok("rune-ui/SKILL.md" in h.skills(), "an unused skill of the user's stays");
	const run = h.state().ledger[0];
	assert.deepEqual(run.changes.map((c) => [c.rel, c.kind, c.unused]), [["stale-one/", "archived", true]]);
	assert.ok(h.state().curator.last > old);
});

test("a review that adds a skill makes it Evolve's and marks the library for the curator", async () => {
	const h = load({ reviewerWrites: (s) => { s["deploy-flow/SKILL.md"] = skill("deploy-flow", "1. Deploy."); } });
	await h.commands.review.run();
	assert.deepEqual(h.state().created, ["deploy-flow"]);
	assert.equal(h.state().curator.dirty, true);
});

test("an edit the reviewer was refused shows as not applied, even if its summary claims it", async () => {
	let h;
	h = load({
		reviewerText: "The agent now reloads after a build. I updated `rune-ui` and `computer-use`.",
		reviewerWrites: (s, prompt) => {
			assert.match(prompt, /Mention only edits whose tool call succeeded/);
			assert.match(prompt, /ONE short paragraph in English/, "the fake host has no locale: the fallback language");
			s["rune-ui/SKILL.md"] = skill("rune-ui", "1. Build the plugin.\n2. Reload.");
			const base = { sessionID: "ses_fork", assistantMessageID: "msg_r" };
			h.emit("session.tool.input.started", { ...base, id: "e1", name: "edit" });
			h.emit("session.tool.called", { ...base, id: "e1", input: { filePath: "C:\\Users\\u\\.claude\\skills\\computer-use\\SKILL.md" } });
			h.emit("session.tool.failed", { ...base, id: "e1", error: { type: "permission", message: "Permission denied: edit" } });
		},
	});
	await h.commands.review.run();
	const run = h.state().ledger[0];
	assert.deepEqual(run.refused, [{ tool: "edit", target: "computer-use/SKILL.md", error: "Permission denied: edit" }]);
	const closed = h.renderPanel();
	assert.ok(closed.some((n) => n.name === "text" && n.args[0] === "The agent now reloads after a build."), "the headline is the first sentence");
	assert.ok(closed.some((n) => n.name === "text" && /panel.notApplied/.test(n.args[0])));
	assert.ok(!closed.some((n) => n.name === "iconButton" && /-undo$/.test(n.args[0].key)), "details are closed by default");
	const opened = h.openRun(run.id);
	assert.ok(opened.some((n) => n.name === "text" && /change.refused.*computer-use\/SKILL.md/.test(n.args[0])));
	assert.ok(opened.some((n) => n.name === "iconButton" && n.args[0].key === run.id + "|rune-ui/SKILL.md-undo"));
	// The refusals of the user's own sessions are not mixed in.
	assert.equal(h.state().sessions.ses_fork, undefined);
});

test("the composer pill says Evolving while this session is reviewed, Evolved +N briefly after, and hides at rest", async () => {
	let h;
	let during;
	h = load({
		reviewerWrites: (s) => {
			during = [h.pill("ses_main"), h.pill("ses_other")];
			s["rune-ui/SKILL.md"] = skill("rune-ui", "1. Build the plugin.\n2. Reload.");
		},
	});
	assert.equal(h.pill("ses_main"), undefined, "nothing at rest");
	await h.commands.review.run();
	assert.equal(during[0].label, "pill.evolving");
	assert.equal(during[0].icon, "evolve-working");
	assert.equal(during[1], undefined, "another session's composer stays quiet");
	const after = h.pill("ses_main");
	assert.equal(after.icon, "evolve-learned");
	assert.equal(after.tone, "success");
	assert.match(after.label, /pill.evolved/);
	assert.equal(h.pill("ses_fork"), undefined, "never in a reviewer session");
});

test("a review that writes a whole page is put back by its budget", async () => {
	const page = Array.from({ length: 45 }, (_, i) => "- rule " + i).join("\n");
	const h = load({ reviewerWrites: (s) => { s["rune-ui/references/notes.md"] = page; } });
	await h.commands.review.run();
	assert.ok(!("rune-ui/references/notes.md" in h.skills()));
	const run = h.state().ledger[0];
	assert.deepEqual(run.changes.map((c) => [c.rel, c.status, c.reasons]), [["rune-ui/references/notes.md", "reverted", ["tooBig"]]]);
});
