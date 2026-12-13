const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const model = require("../model");

test("manual reviews across two sessions show progress, then full evidence before approval", async () => {
	const body = "## Procedure\nInspect input.\n".repeat(60) + "## Pitfalls\nCheck encoding.\n## Verification\nCount all records.";
	const result = "Validated 45 records";
	const skill = { action: "create", id: "evo-read-tables", pattern: "read-tables",
		description: "Use when importing tables", body, result };
	const answer = "~~~json\n" + JSON.stringify({ skill }) + "\n~~~";
	const history = [{ type: "assistant", content: [{ type: "tool", state: { status: "completed", output: result } }] },
		{ type: "user", text: "Import this table" }];
	let parent = "alpha", stored, popover, command, settings;
	const notices = [], nodes = [], signal = { Connect() {}, Fire() {}, Version: () => 1 };
	const services = {
		Servers: { Current: () => "local" },
		Sessions: { Get: () => ({}), Routed: () => ({ id: parent }) },
		Store: { Value: (name, fallback) => ({ ...signal, Get: () => name === "evolve" ? stored : fallback, Set: (raw) => { stored = raw; } }) },
		I18n: { Changed: signal, T: (key, args) => key + JSON.stringify(args || {}) },
		Toast: { Show: () => ({ Dismiss() {} }), Info: (text) => notices.push(text) },
		Server: {
			OnEvent: () => signal, EncodeUri: encodeURIComponent,
			RequestAsync(method, path) {
				let json = {};
				if (path.endsWith("/fork")) json = { id: "review-" + parent };
				else if (path.includes("limit=100&")) json = history;
				else if (path.includes("limit=1&")) json = [{ id: "1" }];
				else if (path.includes("limit=10&")) json = [{ id: "3", type: "idle" },
					{ id: "2", type: "assistant", text: answer.replaceAll("~", String.fromCharCode(96)) }];
				return { ok: true, json };
			},
		},
	};
	const dependencies = {
		"@opencode/plugin": { defineWindow: (fn) => fn },
		"@opencode/ui": new Proxy({}, { get: (_, name) => (...args) => nodes.push({ name, args }) }),
		"./model": model, "./files": { setPlatform() {} },
	};
	const sandbox = { require: (name) => dependencies[name], module: {}, task: { wait() {} } };
	vm.runInNewContext(fs.readFileSync(require.resolve("../init"), "utf8"), sandbox);
	sandbox.module.exports({
		GetService: (name) => services[name], CreateSignal: () => signal, Disposing: signal,
		AddSlot() {}, AddCommand(spec) { command = spec; }, AddPopover(spec) { popover = spec; },
		AddSettingsPage(spec) { settings = spec; },
	});
	await command.run();
	assert.match(notices[0], /toast.pattern/);
	parent = "beta";
	await command.run();
	const state = model.loadState(stored);
	assert.equal(state.queue.length, 1);
	assert.deepEqual(state.skills, {});
	const view = { Memo: (_, version, build) => build() };
	settings.render(view);
	popover.render(view);
	assert.ok(!nodes.some(({ args }) => args[0] === body));
	nodes.find(({ name, args }) => name === "button" && args[0].key.startsWith("details-")).args[0].onPress();
	popover.render(view);
	assert.ok(nodes.some(({ args }) => args[0] === body));
	assert.ok(nodes.some(({ args }) => String(args[0]).includes(result)));
});

// Loads init.js against fake host services with one Store value per key; `extra` replaces services.
function loadWindow(values, extra) {
	const nodes = [], signal = { Connect() {}, Fire() {}, Version: () => 1 };
	let popover, settings, command;
	const services = {
		Servers: { Current: () => "local" },
		Sessions: { Get: () => ({}), Routed: () => ({ id: "s" }) },
		Store: { Value: (name, fallback) => ({ ...signal, Get: () => name in values ? values[name] : fallback, Set: (raw) => { values[name] = raw; } }) },
		I18n: { Changed: signal, T: (key, args) => key + JSON.stringify(args || {}) },
		Toast: { Show: () => ({ Dismiss() {} }), Info() {} },
		Server: { OnEvent: () => signal, EncodeUri: encodeURIComponent, RequestAsync: async () => ({ ok: true, json: {} }) },
		...extra,
	};
	const dependencies = {
		"@opencode/plugin": { defineWindow: (fn) => fn },
		"@opencode/ui": new Proxy({}, { get: (_, name) => (...args) => nodes.push({ name, args }) }),
		"./model": model, "./files": { setPlatform() {} },
	};
	const sandbox = { require: (name) => dependencies[name], module: {}, task: { wait() {}, spawn: (fn) => fn() } };
	vm.runInNewContext(fs.readFileSync(require.resolve("../init"), "utf8"), sandbox);
	sandbox.module.exports({
		GetService: (name) => services[name], CreateSignal: () => signal, Disposing: signal,
		AddSlot() {}, AddCommand(spec) { command = spec; }, AddPopover(spec) { popover = spec; }, AddSettingsPage(spec) { settings = spec; },
	});
	const view = { Memo: (_, version, build) => build() };
	const texts = () => nodes.filter(({ name }) => name === "text" || name === "settingsRow").map(({ args }) => typeof args[0] === "string" ? args[0] : [args[0].title, args[0].description].join("\n")).join("\n");
	const press = (key) => nodes.filter(({ name, args }) => name === "button" && args[0].key === key).pop().args[0].onPress();
	return { render: () => { popover.render(view); settings.render(view); return texts(); }, press, run: () => command.run(), nodes };
}

test("an unreadable Store value is backed up before Evolve writes over it", () => {
	const values = { evolve: "{\"memories\": [trunc" };
	loadWindow(values);
	assert.equal(values["evolve.corrupt-backup"], "{\"memories\": [trunc");
	const state = model.loadState(values.evolve);
	assert.equal(state.notices[0].key, "notice.stateCorrupt");
	assert.equal(state.notices[0].args.key, "evolve.corrupt-backup");
	// A second, different damage keeps the first copy.
	const again = { evolve: "garbage", "evolve.corrupt-backup": "first" };
	loadWindow(again);
	assert.equal(again["evolve.corrupt-backup"], "first");
	assert.ok(Object.keys(again).some((key) => key.startsWith("evolve.corrupt-backup.") && again[key] === "garbage"));
	// A new installation writes nothing.
	const fresh = {};
	loadWindow(fresh);
	assert.deepEqual(Object.keys(fresh), []);
});

test("the popover and settings show left-out memories, a full queue and skill corrections", () => {
	const state = model.emptyState();
	state.memories = Array.from({ length: 40 }, (_, i) => ({ topic: "item-" + i, text: "a".repeat(100), at: i }))
		.concat([{ topic: "repo-rule", text: "r".repeat(3000), at: 50, project: "/work/repo" }]);
	state.queue = Array.from({ length: model.QUEUE_LIMIT }, (_, i) => ({ id: "p" + i, proposal: { memories: [], lessons: [] } }));
	state.skills = { "evo-read-tables": { description: "Use when reading", body: "x", at: 1, created: Date.now(), used: Date.now(), uses: 2, corrections: 2, history: [] } };
	const text = loadWindow({ evolve: model.saveState(state) }).render();
	assert.match(text, /popover\.omitted\{"count":\d+\}/);
	assert.match(text, /popover\.queueFull\{"count":20\}/);
	assert.match(text, /scopes\.omitted\{"count":1\}/);
	assert.match(text, /maintenance\.corrections\{"count":2\}/);
});

test("discarding a proposal records it as rejected, and Settings forgets the list", () => {
	const state = model.emptyState();
	state.queue = [{ id: "p1", project: "/work/repo", sessionTitle: "t", proposal: {
		memories: [{ topic: "language", scope: "global", text: "Answer in Spanish", evidence: "I prefer Spanish answers" }], lessons: [] } }];
	const values = { evolve: model.saveState(state) };
	const win = loadWindow(values);
	win.render();
	win.press("discard-p1");
	const after = model.loadState(values.evolve);
	assert.equal(after.queue.length, 0);
	assert.equal(after.rejected.length, 1);
	assert.equal(after.rejected[0].topic, "language");
	assert.equal(after.rejected[0].source, "discard");
	assert.ok(!values.evolve.includes("I prefer Spanish answers"));
	assert.match(win.render(), /settings\.rejected\.count\{"count":1\}/);
	win.press("forget-rejected");
	assert.deepEqual(model.loadState(values.evolve).rejected, []);
	assert.match(win.render(), /settings\.rejected\.count\{"count":0\}/);
});

test("a review runs on the first model the server accepts and says when it fell back", async () => {
	const requests = [];
	const kimi = { providerId: "go", modelId: "kimi", name: "Kimi", free: false };
	const free = { providerId: "zen", modelId: "free-a", name: "Free A", free: true };
	const reply = "~~~json\n" + JSON.stringify({ memories: [], lessons: [], skill: { action: "none" }, reject: "nothing" }) + "\n~~~";
	const values = { prefs: { ...model.DEFAULT_PREFS, reviewModel: { providerId: "go", modelId: "kimi" } } };
	const win = loadWindow(values, {
		Models: { List: () => [kimi, free], Changed: { Connect() {} } },
		Server: {
			OnEvent: () => ({ Connect() {} }), EncodeUri: encodeURIComponent,
			async RequestAsync(method, path, body) {
				requests.push({ method, path, body });
				if (path.endsWith("/model") && body.model.id === "kimi") return { ok: false, status: 400, text: "unknown model" };
				let json = {};
				if (path.endsWith("/fork")) json = { id: "fork-1" };
				else if (path.includes("limit=100&")) json = [{ type: "user", text: "Import this table" }];
				else if (path.includes("limit=1&")) json = [{ id: "1" }];
				else if (path.includes("limit=10&")) json = [{ id: "3", type: "idle" }, { id: "2", type: "assistant", text: reply.replaceAll("~", String.fromCharCode(96)) }];
				return { ok: true, json };
			},
		},
	});
	await win.run();
	const calls = requests.filter(({ path }) => /\/(agent|model|prompt)$/.test(path)).map(({ path, body }) => path.split("/").pop() + (body.model ? ":" + body.model.providerID + "/" + body.model.id : ""));
	assert.deepEqual(calls, ["agent", "model:go/kimi", "model:zen/free-a", "prompt"]);
	const notices = model.loadState(values.evolve).notices;
	assert.deepEqual(notices.map((n) => [n.key, n.args.model]), [["notice.reviewModelFallback", "Free A"]]);
	// Settings lists free models first, the session choice for the analysis model, and every row is searchable.
	win.render();
	const selects = win.nodes.filter(({ name, args }) => name === "select" && args[0].key === "reviewModel");
	assert.deepEqual(Array.from(selects.pop().args[0].options, (o) => o.value), ["", "session", "zen/free-a", "go/kimi"]);
});

test("approving a queued proposal honours settings turned off after it was queued", async () => {
	const state = model.emptyState();
	state.queue = [{ id: "p1", sessionTitle: "t", proposal: { memories: [], lessons: [{ topic: "csv", scope: "global", text: "a", fix: "b", error: "c" }] } }];
	const values = { evolve: model.saveState(state), prefs: { ...model.DEFAULT_PREFS, lessons: false } };
	const win = loadWindow(values);
	win.render();
	win.press("approve-p1");
	await new Promise((resolve) => setImmediate(resolve));
	const after = model.loadState(values.evolve);
	assert.equal(after.queue.length, 0);
	assert.deepEqual(after.memories, []);
});

// The node a recorded child stands for: the Proxy returns nodes.push(...), the 1-based index of the node.
const child = (nodes, ref) => nodes[ref - 1];

test("settings show the feature switches in rows of four", () => {
	const win = loadWindow({});
	win.render();
	const features = ["autoReview", "memories", "lessons", "skills", "projectMemories", "reinforce", "rejectedGuard", "lossWarnings", "maintenance"];
	const switches = win.nodes.filter(({ name }) => name === "switch").map(({ args }) => args[0].key);
	assert.deepEqual(switches, features);
	const rows = win.nodes.filter(({ name, args }) => name === "row" && String(args[0].key).startsWith("features-"));
	assert.equal(rows.length, 3);
	for (const row of rows) {
		const cells = row.args[1].map((ref) => child(win.nodes, ref));
		assert.equal(cells.length, 4);
		assert.ok(cells.every((cell) => cell.name === "box" && cell.args[0].grow === 1 && cell.args[0].minW === 0));
	}
	const filled = rows.map((row) => row.args[1].filter((ref) => child(win.nodes, ref).args[1]).length);
	assert.deepEqual(filled, [4, 4, 1]);
	// Each switch sits in a settings row whose id search can reveal.
	const ids = win.nodes.filter(({ name }) => name === "settingsRow").map(({ args }) => args[0].id);
	for (const key of features) assert.ok(ids.includes(key), key);
	// The switches moved out of the lists: the default page still has its selects but no duplicate switch rows.
	assert.equal(ids.filter((id) => id === "lessons").length, 1);
	assert.ok(!ids.includes("autoThreshold"));
});

test("maintenance off hides its section and the stale warning; loss warnings off hide the queue-full warning", () => {
	const state = model.emptyState();
	state.memories = Array.from({ length: 40 }, (_, i) => ({ topic: "item-" + i, text: "a".repeat(100), at: i }));
	state.queue = Array.from({ length: model.QUEUE_LIMIT }, (_, i) => ({ id: "p" + i, proposal: { memories: [], lessons: [] } }));
	state.skills = { "evo-old": { description: "Use when old", body: "x", at: 1, created: 1, used: 1, uses: 1, history: [] } };
	const on = loadWindow({ evolve: model.saveState(state) });
	const onText = on.render();
	assert.match(onText, /popover\.queueFull/);
	assert.match(onText, /popover\.omitted/);
	assert.match(onText, /popover\.stale/);
	assert.match(onText, /scopes\.omitted/);
	assert.ok(on.nodes.some(({ name, args }) => name === "text" && String(args[0]).startsWith("maintenance.title")));
	// The host refuses unknown props: ui.settingsList takes a title, never a description.
	assert.ok(!on.nodes.some(({ name, args }) => name === "settingsList" && args[0] && "description" in args[0]));
	// Flip both switches the way the user does.
	const values = { evolve: model.saveState(state) };
	const off = loadWindow(values);
	off.render();
	for (const key of ["maintenance", "lossWarnings"]) {
		off.nodes.filter(({ name, args }) => name === "switch" && args[0].key === key).pop().args[0].onChange({ checked: false });
	}
	assert.equal(values.prefs.maintenance, false);
	assert.equal(values.prefs.lossWarnings, false);
	off.nodes.length = 0;
	const offText = off.render();
	assert.doesNotMatch(offText, /popover\.queueFull/);
	assert.doesNotMatch(offText, /popover\.omitted/);
	assert.doesNotMatch(offText, /popover\.stale/);
	assert.doesNotMatch(offText, /scopes\.omitted/);
	assert.doesNotMatch(offText, /staleDays/);
	assert.ok(!off.nodes.some(({ name, args }) => name === "text" && String(args[0]).startsWith("maintenance.title")));
	// Turning them off deleted nothing.
	const after = model.loadState(values.evolve);
	assert.equal(Object.keys(after.skills).length, 1);
	assert.equal(after.queue.length, model.QUEUE_LIMIT);
});

test("a failed model restore never retries the prompt on the previous provider", async () => {
	for (const parent of [{}, { providerId: "original", modelId: "parent" }]) {
		let prompts = 0, restores = 0;
		const win = loadWindow({}, {
			Sessions: { Get: () => parent, Routed: () => ({ id: "s" }) },
			Models: { List: () => [{ providerId: "zen", modelId: "free-a", free: true }], Changed: { Connect() {} } },
			Server: {
				OnEvent: () => ({ Connect() {} }), EncodeUri: encodeURIComponent,
				async RequestAsync(method, path, body) {
					if (path.endsWith("/model") && body.model.id === "parent") {
						restores++;
						return { ok: false, status: 400, text: "unavailable" };
					}
					if (path.endsWith("/prompt")) {
						prompts++;
						return { ok: false, status: 429, text: "quota" };
					}
					if (path.endsWith("/fork")) return { ok: true, json: { id: "fork-1" } };
					if (path.includes("limit=100&")) return { ok: true, json: [{ type: "user", text: "Import this table" }] };
					if (path.includes("limit=1&")) return { ok: true, json: [{ id: "1" }] };
					return { ok: true, json: {} };
				},
			},
		});
		await win.run();
		assert.equal(prompts, 1);
		assert.equal(restores, parent.modelId ? 1 : 0);
	}
});
