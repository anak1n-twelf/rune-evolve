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
	let parent = "alpha", stored, popover, command, settings, panelCommand;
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
		AddSlot() {}, AddCommand(spec) { if (spec.id === "openPanel") panelCommand = spec; else command = spec; }, AddPopover(spec) { popover = spec; },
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
	// Fake file operations, recorded so a test can see what the deletion paths asked for and make one fail.
	const fileCalls = { removeSkill: [], readAgents: [], writeAgents: [] };
	// Server event handlers registered through the default OnEvent, fired by the returned emit().
	const eventHandlers = [];
	let removeSkillError;
	// A vm context has its own Date intrinsic, separate from this process's Date, so patching the outer
	// Date.now() would not move the plugin's clock. After load the context's Date.now is pointed at this
	// sandbox global, and advanceTime(ms) below moves it without waiting in real time.
	let fakeNow = null;
	const fakeNowFn = () => (fakeNow !== null ? fakeNow : Date.now());
	let popover, settings, command, pill, panel;
	const commands = {};
	const slots = {};
	const menuItems = {};
	const owners = [];
	const openedPanels = [];
	// An extra Server keeps a custom RequestAsync (a test's fake server) but the default OnEvent still captures
	// the plugin's handlers, unless the test brought its own OnEvent.
	const extraServer = (extra && extra.Server) || {};
	const extraSessions = (extra && extra.Sessions) || {};
	const extraApp = (extra && extra.App) || {};
	const restExtra = { ...(extra || {}) };
	delete restExtra.Server;
	delete restExtra.Sessions;
	delete restExtra.App;
	const services = {
		Servers: { Current: () => "local" },
		App: {
			// Follows the test's own Sessions.Routed unless the test supplies its own App.Route.
			Route: () => {
				const routed = typeof extraSessions.Routed === "function" ? extraSessions.Routed() : { id: "s" };
				return { kind: "session", sessionId: routed && routed.id, directory: routed && routed.directory };
			},
			...extraApp,
		},
		Sessions: {
			Get: () => ({}),
			Routed: () => ({ id: "s" }),
			SetOwner: (sessionId, spec) => owners.push({ sessionId, spec }),
			...extraSessions,
		},
		Store: { Value: (name, fallback) => ({ ...signal, Get: () => name in values ? values[name] : fallback, Set: (raw) => { values[name] = raw; } }) },
		I18n: { Changed: signal, T: (key, args) => key + JSON.stringify(args || {}) },
		Toast: { Show: () => ({ Dismiss() {} }), Info() {} },
		Layout: { OpenPanel: (id, opts) => openedPanels.push({ id, opts }) },
		...restExtra,
		Server: {
			OnEvent: typeof extraServer.OnEvent === "function" ? extraServer.OnEvent : (prefix) => ({ Connect: (callback) => { eventHandlers.push({ prefix, callback }); } }),
			EncodeUri: typeof extraServer.EncodeUri === "function" ? extraServer.EncodeUri : encodeURIComponent,
			RequestAsync: typeof extraServer.RequestAsync === "function" ? extraServer.RequestAsync : async () => ({ ok: true, json: {} }),
			...(typeof extraServer.CanWrite === "function" ? { CanWrite: extraServer.CanWrite } : {}),
		},
	};
	const dependencies = {
		"@opencode/plugin": { defineWindow: (fn) => fn },
		"@opencode/ui": new Proxy({}, { get: (_, name) => (...args) => nodes.push({ name, args }) }),
		"./model": model, "./files": {
			setPlatform() {}, projectRoot: async () => "", toggleSkill: async () => undefined,
			removeSkill: async (...args) => { fileCalls.removeSkill.push(args); return removeSkillError; },
			readAgents: async (...args) => { fileCalls.readAgents.push(args); return [undefined, ""]; },
			writeAgents: async (...args) => { fileCalls.writeAgents.push(args); return undefined; },
			classify: (reason) => String(reason ?? "").includes("skill missing") ? "missing" : String(reason ?? "").includes("skill changed") ? "conflict" : "failed",
		},
	};
	const sandbox = { require: (name) => dependencies[name], module: {}, task: { wait() {}, spawn: (fn) => fn() }, __evolveFakeNow: fakeNowFn };
	vm.createContext(sandbox);
	vm.runInContext(fs.readFileSync(require.resolve("../init"), "utf8"), sandbox);
	vm.runInContext("Date.now = __evolveFakeNow;", sandbox);
	sandbox.module.exports({
		GetService: (name) => services[name], CreateSignal: () => signal, Disposing: signal,
		AddSlot(spec) { if (spec && spec.id) slots[spec.id] = spec; }, AddCommand(spec) { commands[spec.id] = spec; if (spec.id === "review") command = spec; }, AddPopover(spec) { popover = spec; }, AddSettingsPage(spec) { settings = spec; },
		AddComposerPill(spec) { pill = spec; }, AddPanel(spec) { panel = spec; },
		AddMenuItem(spec) { if (spec && typeof spec.menu === "string") (menuItems[spec.menu] = menuItems[spec.menu] || []).push(spec); },
	});
	const view = { Memo: (_, version, build) => build() };
	const texts = () => nodes.filter(({ name }) => name === "text" || name === "settingsRow").map(({ args }) => typeof args[0] === "string" ? args[0] : [args[0].title, args[0].description].join("\n")).join("\n");
	const press = (key) => nodes.filter(({ name, args }) => name === "button" && args[0].key === key).pop().args[0].onPress();
	const menu = (name) => menuItems[name] || [];
	return { render: () => { popover.render(view); settings.render(view); return texts(); }, press, run: () => commands.review.run(), command: (id) => commands[id], nodes, pill: () => pill, panel: () => panel, slot: (id) => slots[id], menu: (name) => menu(name), menuItem: (menuName, id) => menu(menuName).find((item) => item.id === id), owners: () => owners, opened: () => openedPanels[openedPanels.length - 1], fileCalls, setRemoveSkillError: (err) => { removeSkillError = err; }, advanceTime: (ms) => { fakeNow = (fakeNow !== null ? fakeNow : Date.now()) + ms; }, emit: (type, data) => { const event = { type, serverId: "local", data }; for (const handler of eventHandlers) { if (type.startsWith(handler.prefix)) handler.callback(event); } } };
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
	const features = ["autoReview", "memories", "lessons", "skills", "projectMemories", "reinforce", "rejectedGuard", "lossWarnings", "headerChip", "composerPill", "composerBefore", "sideMenu", "maintenance"];
	const switches = win.nodes.filter(({ name }) => name === "switch").map(({ args }) => args[0].key);
	assert.deepEqual(switches, features);
	const rows = win.nodes.filter(({ name, args }) => name === "row" && String(args[0].key).startsWith("features-"));
	assert.equal(rows.length, 4);
	for (const row of rows) {
		const cells = row.args[1].map((ref) => child(win.nodes, ref));
		assert.equal(cells.length, 4);
		assert.ok(cells.every((cell) => cell.name === "box" && cell.args[0].grow === 1 && cell.args[0].minW === 0));
	}
	const filled = rows.map((row) => row.args[1].filter((ref) => child(win.nodes, ref).args[1]).length);
	assert.deepEqual(filled, [4, 4, 4, 1]);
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

test("composer pill opens the Evolve panel; header chip honors its toggle", async () => {
	const state = model.emptyState();
	state.queue = [{ id: "p1", origin: "auto", tools: 3, sessionId: "s1", sessionTitle: "Chat uno", project: "/work/repo", created: 1, proposal: { memories: [{ topic: "lang", text: "always Spanish", evidence: "always Spanish" }] } }];
	state.memories = [{ topic: "lang", text: "always Spanish", evidence: "always Spanish", at: 1 }];
	state.learned = [{ id: "l1", kind: "memory", topic: "lang", text: "always Spanish", at: 2, origin: "auto", sessionTitle: "Chat uno" }];
	const values = { evolve: JSON.stringify(state), prefs: { ...model.DEFAULT_PREFS } };
	const w = loadWindow(values);
	assert.ok(w.pill(), "composer pill registered");
	assert.ok(w.panel(), "panel registered");
	const view = { Memo: (_, __, build) => build() };
	const show = w.pill().show({ sessionId: "s1", directory: "/work/repo" });
	assert.equal(show.icon, "graduation-cap");
	assert.equal(show.label, "2");
	// At rest the pill stays muted with how many memories this session reads: the global one and this
	// project's, not the other project's. It is never an empty capsule.
	const quiet = model.emptyState();
	quiet.memories = [
		{ topic: "lang", text: "always Spanish", evidence: "always Spanish", at: 1 },
		{ topic: "tabs", text: "use tabs", evidence: "use tabs", at: 2, project: "/work/repo" },
		{ topic: "other", text: "other rule", evidence: "other rule", at: 3, project: "/work/other" },
	];
	const rest = loadWindow({ evolve: JSON.stringify(quiet), prefs: { ...model.DEFAULT_PREFS } });
	const restShow = rest.pill().show({ sessionId: "s1", directory: "/work/repo" });
	assert.equal(restShow.icon, "graduation-cap");
	assert.equal(restShow.label, "2");
	assert.equal(restShow.tone, undefined);
	assert.match(restShow.title, /pill\.restTitle\{"count":2\}/);
	// Without a directory from the host, the session's own directory resolves its project the same way.
	const restBySession = loadWindow({ evolve: JSON.stringify(quiet), prefs: { ...model.DEFAULT_PREFS } }, {
		Sessions: { Get: () => ({ directory: "/work/repo" }), Routed: () => ({ id: "s1" }) },
	});
	assert.equal(restBySession.pill().show({ sessionId: "s1" }).label, "2");
	// A fresh install with nothing saved hides the pill instead of showing a "0".
	const emptyWin = loadWindow({ evolve: JSON.stringify(model.emptyState()), prefs: { ...model.DEFAULT_PREFS } });
	assert.equal(emptyWin.pill().show({ sessionId: "s1", directory: "/work/repo" }), undefined);
	// With a skill saved but no visible memory, the pill still shows its muted "0".
	const skillOnly = model.emptyState();
	skillOnly.skills = { "evo-read-tables": { description: "Use when reading", body: "x", at: 1, created: 1, uses: 0, history: [] } };
	const skillWin = loadWindow({ evolve: JSON.stringify(skillOnly), prefs: { ...model.DEFAULT_PREFS } });
	const skillShow = skillWin.pill().show({ sessionId: "s1", directory: "/work/repo" });
	assert.equal(skillShow.label, "0");
	assert.equal(skillShow.tone, undefined);
	assert.match(skillShow.title, /pill\.restTitle\{"count":0\}/);
	// Turning the pill off hides it even with news waiting.
	const pillOff = loadWindow({ evolve: JSON.stringify(state), prefs: { ...model.DEFAULT_PREFS, composerPill: false } });
	assert.equal(pillOff.pill().show({ sessionId: "s1", directory: "/work/repo" }), undefined);
	// At rest the header chip stays as a compact graduation-cap icon button that opens this session's panel.
	const restChip = rest.slot("chip").render(view, { sessionId: "s1" });
	assert.ok(restChip !== undefined);
	assert.equal(child(rest.nodes, restChip).name, "iconButton");
	const restButton = child(rest.nodes, restChip);
	assert.equal(restButton.args[0].icon, "graduation-cap");
	assert.equal(restButton.args[0].variant, "ghost-muted");
	assert.equal(restButton.args[0].size, "small");
	assert.match(restButton.args[0].label, /chip\.open/);
	assert.match(restButton.args[0].help, /chip\.open/);
	restButton.args[0].onPress();
	assert.equal(rest.opened().id, "evolve");
	assert.equal(rest.opened().opts.sessionId, "s1");
	// Checked before opening the panel: pill().run() marks learned items as seen, so afterwards only the pending proposal would count.
	const chip = w.slot("chip");
	assert.ok(chip.render(view, { sessionId: "s1" }) !== undefined);
	// With a proposal pending (plus one unseen learned item) the chip is still the counted button.
	const chipButton = w.nodes.filter(({ name, args }) => name === "button" && args[0].key === "evolve-chip-s1").pop();
	assert.ok(chipButton, "header chip button with news");
	assert.equal(chipButton.args[0].icon, "graduation-cap");
	assert.equal(chipButton.args[0].text, "2");
	await w.pill().run({ sessionId: "s1", directory: "/work/repo" });
	assert.equal(w.opened().id, "evolve");
	assert.equal(w.opened().opts.sessionId, "s1");
	w.panel().render(view, { sessionId: "s1", directory: "/work/repo" });
	const all = w.nodes.map((n) => JSON.stringify(n.args)).join("\n");
	assert.ok(all.includes("always Spanish"));
	assert.ok(all.includes("panel.metric.pending"));
	// A single pending proposal on its own shows its count of 1.
	const pendingState = model.emptyState();
	pendingState.queue = [state.queue[0]];
	const pending = loadWindow({ evolve: JSON.stringify(pendingState), prefs: { ...model.DEFAULT_PREFS } });
	pending.slot("chip").render(view, { sessionId: "s1" });
	const pendingButton = pending.nodes.filter(({ name, args }) => name === "button" && args[0].key === "evolve-chip-s1").pop();
	assert.ok(pendingButton, "header chip button with one pending proposal");
	assert.equal(pendingButton.args[0].text, "1");
	// The pill shows that same pending proposal highlighted, not muted.
	const pendingShow = pending.pill().show({ sessionId: "s1", directory: "/work/repo" });
	assert.equal(pendingShow.label, "1");
	assert.equal(pendingShow.tone, "accent");
	// With only an unseen learned item (empty queue) pressing the chip opens the panel, not the queue popover.
	const unseenState = model.emptyState();
	unseenState.learned = [{ id: "l1", kind: "memory", topic: "lang", text: "always Spanish", at: 2, origin: "auto", sessionTitle: "Chat uno" }];
	const unseenWin = loadWindow({ evolve: JSON.stringify(unseenState), prefs: { ...model.DEFAULT_PREFS } });
	unseenWin.slot("chip").render(view, { sessionId: "s1" });
	const unseenButton = unseenWin.nodes.filter(({ name, args }) => name === "button" && args[0].key === "evolve-chip-s1").pop();
	assert.ok(unseenButton, "header chip button with only an unseen learned item");
	assert.equal(unseenButton.args[0].text, "1");
	unseenButton.args[0].onPress();
	assert.equal(unseenWin.opened().id, "evolve");
	assert.equal(unseenWin.opened().opts.sessionId, "s1");
	const off = loadWindow({ evolve: JSON.stringify(state), prefs: { ...model.DEFAULT_PREFS, headerChip: false } });
	assert.equal(off.slot("chip").render(view, { sessionId: "s1" }), undefined);
	const restOff = loadWindow({ evolve: JSON.stringify(quiet), prefs: { ...model.DEFAULT_PREFS, headerChip: false } });
	assert.equal(restOff.slot("chip").render(view, { sessionId: "s1" }), undefined);
	// The reviewer's own session gets no chip and no pill at all.
	const reviewerState = model.emptyState();
	reviewerState.reviewers = ["s1"];
	reviewerState.memories = [{ topic: "lang", text: "always Spanish", evidence: "always Spanish", at: 1 }];
	const reviewerWin = loadWindow({ evolve: JSON.stringify(reviewerState), prefs: { ...model.DEFAULT_PREFS } });
	assert.equal(reviewerWin.slot("chip").render(view, { sessionId: "s1" }), undefined);
	assert.equal(reviewerWin.pill().show({ sessionId: "s1", directory: "/work/repo" }), undefined);
});

// Text nodes of the last panel render, and one recorded button by key.
function panelTexts(win) {
	return win.nodes.filter(({ name }) => name === "text").map(({ args }) => String(args[0])).join("\n");
}
function panelButton(win, key) {
	return win.nodes.find(({ name, args }) => name === "button" && args[0].key === key);
}
function panelIconButton(win, key) {
	return win.nodes.find(({ name, args }) => name === "iconButton" && args[0].key === key);
}
function panelNodes(win, name) {
	return win.nodes.filter((node) => node.name === name);
}
// Badge, metric and shimmer labels live in their own props, not in ui.text nodes.
function panelStrings(win) {
	const parts = [];
	for (const { name, args } of win.nodes) {
		if (name === "text" || name === "shimmer") parts.push(String(args[0]));
		if (name === "badge" || name === "metric") parts.push(String(args[0].text), String(args[0].help ?? ""));
		if (name === "segmented") for (const item of args[0].items) parts.push(String(item.label));
	}
	return parts.join("\n");
}

test("panel header has refresh and settings icon buttons, metrics, and does not repeat just-learned memories", () => {
	const state = model.emptyState();
	state.memories = [
		{ topic: "terminar-con-ejemplo", text: "Siempre termina con un ejemplo de una sola línea", evidence: "termina siempre con un ejemplo", at: 10, reinforced: 2 },
		{ topic: "repo-rule", text: "Usa pnpm en este repo", evidence: "usa pnpm", at: 9, project: "/work/repo" },
		{ topic: "csv-tabs", kind: "lesson", text: "El CSV con comas rompe la importación", fix: "Usa tabuladores", at: 8, reinforced: 3 },
		{ topic: "other-one", text: "Regla externa número uno", evidence: "externa uno", at: 7, project: "/work/other" },
		{ topic: "other-two", text: "Regla externa número dos", evidence: "externa dos", at: 6, project: "/work/other" },
		{ topic: "other-three", text: "Regla externa número tres", evidence: "externa tres", at: 5, project: "/work/third" },
	];
	state.learned = [{ id: "l1", kind: "memory", topic: "terminar-con-ejemplo", text: "Siempre termina con un ejemplo de una sola línea", at: 10, origin: "auto", sessionTitle: "Chat" }];
	const now = Date.now();
	state.skills = { "evo-read-tables": { description: "Use when reading tables", body: "x", at: now, created: now, uses: 0, history: [] } };
	const opened = [];
	const win = loadWindow({ evolve: model.saveState(state) }, {
		Layout: { OpenPanel() {}, OpenSettings: (page) => opened.push(page) },
	});
	const view = { Memo: (_, __, build) => build() };
	win.panel().render(view, { sessionId: "s1", directory: "/work/repo" });
	let text = panelTexts(win);
	let strings = panelStrings(win);
	// Header: refresh and settings-gear icon buttons at the right, then the scope line (project, then session).
	const reviewNow = panelIconButton(win, "review-now");
	assert.ok(reviewNow, "Review now icon button");
	assert.equal(reviewNow.args[0].icon, "refresh");
	assert.match(reviewNow.args[0].label, /panel\.review/);
	assert.match(reviewNow.args[0].help, /panel\.review/);
	assert.equal(reviewNow.args[0].variant, "ghost-muted");
	assert.equal(reviewNow.args[0].size, "small");
	assert.equal(reviewNow.args[0].disabled, false);
	const settingsButton = panelIconButton(win, "open-settings");
	assert.ok(settingsButton, "Settings icon button");
	assert.equal(settingsButton.args[0].icon, "settings-gear");
	assert.match(settingsButton.args[0].label, /panel\.settings/);
	settingsButton.args[0].onPress();
	assert.deepEqual(opened, ["evolve"]);
	assert.ok(!panelButton(win, "open-settings"), "no footer Settings text button");
	assert.match(text, /repo · panel\.thisSession\{\}/);
	assert.doesNotMatch(text, /panel\.summary/);
	// Metrics: pending, memories and skills counts in order, with their labels below.
	const metrics = panelNodes(win, "metric").map(({ args }) => [args[0].value, args[0].text]);
	assert.deepEqual(metrics, [[0, "0"], [6, "6"], [1, "1"]]);
	assert.match(text, /panel\.metric\.pending\{\}/);
	assert.match(text, /panel\.metric\.memories\{\}/);
	assert.match(text, /panel\.metric\.skills\{\}/);
	// No pending section when the queue is empty.
	assert.doesNotMatch(text, /panel\.pending\{\}/);
	// The just-learned memory shows once, under Just learned, with an Undo icon button, and is not repeated in Memories.
	assert.match(text, /panel\.justLearned/);
	assert.equal((text.match(/Siempre termina con un ejemplo/g) || []).length, 1);
	const undoButton = panelIconButton(win, "undo-l1");
	assert.ok(undoButton, "Undo icon button");
	assert.equal(undoButton.args[0].icon, "outline-undo");
	assert.match(undoButton.args[0].label, /action\.undo/);
	assert.match(undoButton.args[0].help, /action\.undo/);
	// No technical topic ids in the visible rows.
	for (const topic of ["terminar-con-ejemplo", "repo-rule", "csv-tabs", "other-one", "other-two", "other-three"]) {
		assert.ok(!text.includes(topic), topic);
	}
	// With a project the Memories header carries the scope segmented control, on "This project" first.
	const segmented = panelNodes(win, "segmented");
	assert.equal(segmented.length, 1);
	assert.deepEqual(Array.from(segmented[0].args[0].items, (item) => item.id), ["project", "global"]);
	assert.match(segmented[0].args[0].items[0].label, /panel\.scopeProject/);
	assert.match(segmented[0].args[0].items[1].label, /scopes\.global/);
	assert.equal(segmented[0].args[0].value, "project");
	assert.match(text, /panel\.memories\{\}/);
	assert.ok(text.includes("Usa pnpm en este repo"));
	assert.doesNotMatch(text, /El CSV con comas/);
	// Other projects are only summarized below the card.
	assert.match(strings, /panel\.alsoOtherProjects\{"count":2\} · scopes\.memories\{"count":3\}/);
	// Switching the scope to all projects shows the lesson with its fix and its reinforced badge.
	segmented[0].args[0].onChange({ value: "global" });
	win.nodes.length = 0;
	win.panel().render(view, { sessionId: "s1", directory: "/work/repo" });
	text = panelTexts(win);
	strings = panelStrings(win);
	assert.equal(panelNodes(win, "segmented")[0].args[0].value, "global");
	assert.ok(text.includes("El CSV con comas rompe la importación"));
	assert.match(text, /entry\.fix\{"fix":"Usa tabuladores"\}/);
	assert.doesNotMatch(text, /Usa pnpm en este repo/);
	assert.ok(panelNodes(win, "badge").some(({ args }) => args[0].text === "×3"), "reinforced badge");
	// Skills: an unused skill says so and is switched on, with no Keep button while it is fresh.
	assert.match(text, /panel\.skills\{\}/);
	assert.match(text, /panel\.skillNotUsedYet/);
	assert.doesNotMatch(text, /maintenance\.none|maintenance\.used|maintenance\.title/);
	const skillSwitch = panelNodes(win, "switch").find(({ args }) => args[0].key === "skill-switch-evo-read-tables");
	assert.ok(skillSwitch, "skill switch");
	assert.equal(skillSwitch.args[0].checked, true);
	assert.equal(skillSwitch.args[0].label, "evo-read-tables");
	assert.ok(!panelButton(win, "keep-evo-read-tables"));
	assert.ok(!panelButton(win, "disable-evo-read-tables"));
});

test("panel memories show six rows until Show all is pressed, with no segmented control without a project", () => {
	const state = model.emptyState();
	state.memories = Array.from({ length: 8 }, (_, i) => ({ topic: "rule-" + i, text: "Recuerdo mostrado " + i, evidence: "recuerdo " + i, at: 100 - i }));
	const win = loadWindow({ evolve: model.saveState(state) });
	const view = { Memo: (_, __, build) => build() };
	const render = () => {
		win.nodes.length = 0;
		win.panel().render(view, { sessionId: "s1" });
		return panelTexts(win);
	};
	let text = render();
	// No project behind this session: the scope segmented control is not shown at all.
	assert.equal(panelNodes(win, "segmented").length, 0);
	for (let i = 0; i < 6; i++) assert.ok(text.includes("Recuerdo mostrado " + i), "shown " + i);
	assert.ok(!text.includes("Recuerdo mostrado 6"));
	assert.ok(!text.includes("Recuerdo mostrado 7"));
	const toggle = panelButton(win, "mem-toggle-global");
	assert.ok(toggle, "Show all button");
	assert.equal(toggle.args[0].w, undefined);
	assert.match(toggle.args[0].text, /panel\.showAll\{"count":8\}/);
	win.press("mem-toggle-global");
	text = render();
	assert.ok(text.includes("Recuerdo mostrado 6"));
	assert.ok(text.includes("Recuerdo mostrado 7"));
	assert.match(panelButton(win, "mem-toggle-global").args[0].text, /panel\.showLess/);
	win.press("mem-toggle-global");
	text = render();
	assert.ok(!text.includes("Recuerdo mostrado 6"));
});

test("panel shows a pending proposal card with scope pills and details, and notices as callouts", () => {
	const state = model.emptyState();
	state.queue = [{
		id: "p1", sessionId: "s1", sessionTitle: "Chat uno", created: Date.now(), project: "/work/repo",
		proposal: {
			memories: [{ topic: "lang", scope: "project", text: "Responde siempre en español", evidence: "siempre en español" }],
			lessons: [{ topic: "csv-tabs", scope: "global", text: "El CSV con comas rompe la importación", fix: "Usa tabuladores", error: "fallo csv", result: "importó bien" }],
			skill: { action: "create", id: "evo-read-tables", description: "When reading tables", body: "BODY-TEXT", result: "45 records" },
		},
	}];
	state.notices = [
		{ key: "notice.skillFailed", args: { id: "evo-x" }, at: 1 },
		{ key: "notice.agentsFailed", args: {}, at: 2 },
	];
	const values = { evolve: model.saveState(state) };
	const win = loadWindow(values, { Layout: { OpenPanel() {} } });
	const view = { Memo: (_, __, build) => build() };
	const render = () => {
		win.nodes.length = 0;
		win.panel().render(view, { sessionId: "s1" });
		return panelTexts(win);
	};
	let text = render();
	// Pending header with its count badge, and the proposal as a card with its From line and age.
	assert.match(text, /panel\.pending\{\}/);
	assert.ok(panelNodes(win, "badge").some(({ args }) => args[0].text === "1"), "pending count badge");
	assert.ok(panelNodes(win, "col").some(({ args }) => args[0].key === "p1" && args[0].fill === "surface-1" && args[0].radius === 10), "proposal card");
	assert.match(text, /entry\.from\{"title":"Chat uno"\}/);
	assert.match(text, /maintenance\.today\{\}/);
	for (const icon of ["comment", "outline-brain", "outline-hexagonal-warning", "post-skill"]) {
		assert.ok(panelNodes(win, "icon").some(({ args }) => args[0] === icon), icon);
	}
	assert.ok(text.includes("Responde siempre en español"));
	assert.match(text, /entry\.fix\{"fix":"Usa tabuladores"\}/);
	assert.ok(text.includes("evo-read-tables"));
	assert.ok(text.includes("When reading tables"));
	// The scope button sits under each item: the project name with a folder, or all projects with a globe.
	const pills = panelNodes(win, "button").filter(({ args }) => String(args[0].key).startsWith("scope-"));
	assert.equal(pills.length, 2);
	const projectPill = pills.find(({ args }) => args[0].key === "scope-memories-lang");
	assert.equal(projectPill.args[0].text, "repo");
	assert.equal(projectPill.args[0].icon, "folder");
	const globalPill = pills.find(({ args }) => args[0].key === "scope-lessons-csv-tabs");
	assert.match(globalPill.args[0].text, /scopes\.global/);
	assert.equal(globalPill.args[0].icon, "globe");
	projectPill.args[0].onPress();
	assert.equal(model.loadState(values.evolve).queue[0].proposal.memories[0].scope, "global");
	// Closed, there is no evidence yet and Details carries a right chevron.
	assert.doesNotMatch(text, /entry\.evidence|BODY-TEXT/);
	const details = panelButton(win, "details-p1");
	assert.equal(details.args[0].icon, "chevron-right");
	assert.match(details.args[0].text, /action\.details/);
	win.press("details-p1");
	text = render();
	assert.match(text, /entry\.evidence\{"quote":"siempre en español"\}/);
	assert.match(text, /entry\.error\{"quote":"fallo csv"\}/);
	assert.match(text, /entry\.result\{"quote":"importó bien"\}/);
	assert.ok(text.includes("BODY-TEXT"));
	assert.equal(panelButton(win, "details-p1").args[0].icon, "chevron-down");
	// Each notice is a warning callout; only the last carries the close button that clears them all.
	const callouts = panelNodes(win, "box").filter(({ args }) => args[0].fill === "status-warning-bg");
	assert.equal(callouts.length, 2);
	assert.equal(panelNodes(win, "icon").filter(({ args }) => args[0] === "warning").length, 2);
	assert.ok(text.includes('notice.skillFailed{"id":"evo-x"}'));
	assert.match(text, /notice\.agentsFailed\{\}/);
	assert.ok(!text.includes("panel.notices"));
	const clearButton = panelIconButton(win, "clear-notices");
	assert.ok(clearButton, "close icon button on the last callout");
	assert.equal(clearButton.args[0].icon, "close-small");
	assert.match(clearButton.args[0].label, /action\.clear/);
	// No settings-gear button without Layout.OpenSettings.
	assert.ok(!panelIconButton(win, "open-settings"));
	clearButton.args[0].onPress();
	text = render();
	assert.doesNotMatch(text, /notice\.skillFailed|notice\.agentsFailed/);
	assert.equal(panelNodes(win, "box").filter(({ args }) => args[0].fill === "status-warning-bg").length, 0);
});

test("panel skills offer Keep for a stale skill and switch skills on and off", async () => {
	const state = model.emptyState();
	const now = Date.now();
	const old = now - 40 * model.DAY;
	state.memories = [{ topic: "lang", text: "Responde en español", evidence: "responde en español", at: now }];
	state.skills = {
		"evo-old": { description: "Use when old", body: "x", at: old, created: old, used: old, uses: 1, history: [] },
		"evo-new": { description: "Use when new", body: "x", at: now, created: now, used: now, uses: 2, history: [] },
		"evo-off": { description: "Use when off", body: "x", at: now, created: now, used: now, uses: 3, disabled: true, history: [] },
	};
	const values = { evolve: model.saveState(state) };
	const win = loadWindow(values);
	const view = { Memo: (_, __, build) => build() };
	const render = () => {
		win.nodes.length = 0;
		win.panel().render(view, { sessionId: "s1" });
		return panelTexts(win);
	};
	let text = render();
	const skillSwitch = (id) => panelNodes(win, "switch").find(({ args }) => args[0].key === "skill-switch-" + id);
	// Only the stale skill offers Keep, and its detail is the warning line.
	assert.match(panelButton(win, "keep-evo-old").args[0].text, /action\.keep/);
	assert.ok(!panelButton(win, "keep-evo-new"));
	assert.ok(!panelButton(win, "keep-evo-off"));
	assert.match(text, /panel\.skillStale\{"days":30\}/);
	assert.match(text, /panel\.skillUsed\{"when":"maintenance\.today\{\}","count":2\}/);
	assert.match(text, /panel\.skillOff\{\}/);
	assert.equal(panelNodes(win, "text").find(({ args }) => String(args[0]).startsWith("panel.skillStale")).args[1].color, "status-warning");
	assert.equal(skillSwitch("evo-old").args[0].checked, true);
	assert.equal(skillSwitch("evo-new").args[0].checked, true);
	assert.equal(skillSwitch("evo-off").args[0].checked, false);
	// Keeping the stale skill clears the warning and the Keep button.
	win.press("keep-evo-old");
	assert.equal(typeof model.loadState(values.evolve).skills["evo-old"].kept, "number");
	text = render();
	assert.ok(!panelButton(win, "keep-evo-old"));
	assert.doesNotMatch(text, /panel\.skillStale/);
	// The switch turns a skill off through the same setSkillEnabled path as before.
	skillSwitch("evo-new").args[0].onChange({ checked: false });
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(model.loadState(values.evolve).skills["evo-new"].disabled, true);
	render();
	assert.equal(skillSwitch("evo-new").args[0].checked, false);
});

test("panel Review now refuses a reviewer session (or no session) and an empty panel has no metrics", () => {
	const state = model.emptyState();
	state.reviewers = ["s1"];
	const toasts = [];
	const win = loadWindow({ evolve: model.saveState(state) }, {
		Toast: { Show: () => ({ Dismiss() {} }), Info: (text) => toasts.push(text) },
	});
	const view = { Memo: (_, __, build) => build() };
	win.panel().render(view, { sessionId: "s1" });
	const text = panelTexts(win);
	// The scope line is project first, then the session; counts live in the metrics, gone in the empty state.
	assert.match(text, /scopes\.global\{\} · panel\.thisSession\{\}/);
	assert.equal(panelNodes(win, "metric").length, 0);
	assert.match(text, /panel\.emptyTitle\{\}/);
	assert.ok(!text.includes("popover.empty"));
	const reviewNow = panelIconButton(win, "review-now");
	assert.ok(reviewNow, "Review now icon button");
	assert.equal(reviewNow.args[0].icon, "refresh");
	assert.equal(reviewNow.args[0].disabled, false);
	reviewNow.args[0].onPress();
	assert.equal(toasts.length, 1);
	assert.match(toasts[0], /toast\.isReviewer/);
	// Without a session the button says so instead of reviewing anything.
	const noSessionToasts = [];
	const noSessionWin = loadWindow({ evolve: model.saveState(model.emptyState()) }, {
		Toast: { Show: () => ({ Dismiss() {} }), Info: (text) => noSessionToasts.push(text) },
	});
	noSessionWin.panel().render(view, {});
	assert.ok(panelIconButton(noSessionWin, "review-now"));
	panelIconButton(noSessionWin, "review-now").args[0].onPress();
	assert.equal(noSessionToasts.length, 1);
	assert.match(noSessionToasts[0], /toast\.noSession/);
});

test("an empty panel replaces metrics and sections with the empty state and its review button", async () => {
	const win = loadWindow({ evolve: model.saveState(model.emptyState()) });
	const view = { Memo: (_, __, build) => build() };
	win.panel().render(view, { sessionId: "s1" });
	const text = panelTexts(win);
	assert.equal(panelNodes(win, "metric").length, 0, "no metrics in the empty state");
	assert.doesNotMatch(text, /panel\.metric|panel\.memories\{\}|panel\.skills\{\}|panel\.pending\{\}/);
	assert.ok(panelNodes(win, "icon").some(({ args }) => args[0] === "graduation-cap" && args[1].size === 28), "empty state icon");
	assert.match(text, /panel\.emptyTitle\{\}/);
	assert.match(text, /panel\.emptyBody\{\}/);
	const reviewButton = panelButton(win, "empty-review");
	assert.ok(reviewButton, "Review this session button");
	assert.match(reviewButton.args[0].text, /panel\.emptyReview/);
	assert.equal(reviewButton.args[0].variant, "primary");
	assert.equal(reviewButton.args[0].size, "small");
	// Pressing it runs the same review action as the header refresh button (a no-op toast here: no messages).
	reviewButton.args[0].onPress();
	await new Promise((resolve) => setImmediate(resolve));
});

// One global memory (also in Learned, with a different date so its row stays under Memories) and one skill.
function deletableState() {
	const state = model.emptyState();
	const now = Date.now();
	state.memories = [{ topic: "lang", text: "Always answer in Spanish", evidence: "always Spanish", at: now }];
	state.learned = [{ id: "l1", kind: "memory", topic: "lang", text: "Always answer in Spanish", at: now - 1, origin: "auto", sessionTitle: "Chat" }];
	state.skills = { "evo-read-tables": { description: "Use when reading tables", body: "x", at: now, created: now, used: now, uses: 1, history: [] } };
	return state;
}
function renderPanelOnly(win) {
	const view = { Memo: (_, __, build) => build() };
	win.nodes.length = 0;
	win.panel().render(view, { sessionId: "s1" });
}
const flushDeletes = async () => {
	await new Promise((resolve) => setImmediate(resolve));
	await new Promise((resolve) => setImmediate(resolve));
};

test("deleting a memory asks twice, removes it, rejects it and rewrites AGENTS.md", async () => {
	const values = { evolve: model.saveState(deletableState()) };
	const win = loadWindow(values);
	renderPanelOnly(win);
	const trash = panelIconButton(win, "delete-m::lang");
	assert.ok(trash, "trash icon button on the memory row");
	assert.equal(trash.args[0].icon, "outline-trash");
	assert.equal(trash.args[0].variant, "ghost-muted");
	assert.equal(trash.args[0].size, "small");
	assert.match(trash.args[0].label, /action\.delete/);
	assert.match(trash.args[0].help, /action\.delete/);
	trash.args[0].onPress();
	renderPanelOnly(win);
	// The first press only asks: nothing is removed and nothing is written.
	assert.equal(model.loadState(values.evolve).memories.length, 1);
	assert.equal(win.fileCalls.writeAgents.length, 0);
	const confirm = panelButton(win, "confirm-delete-m::lang");
	assert.ok(confirm, "confirm delete button");
	assert.equal(confirm.args[0].variant, "danger");
	assert.match(confirm.args[0].text, /action\.confirmDelete/);
	const cancel = panelIconButton(win, "cancel-delete-m::lang");
	assert.ok(cancel, "cancel icon button");
	assert.equal(cancel.args[0].icon, "close-small");
	assert.match(cancel.args[0].label, /action\.cancel/);
	win.press("confirm-delete-m::lang");
	await flushDeletes();
	const after = model.loadState(values.evolve);
	assert.deepEqual(after.memories, []);
	assert.equal(after.rejected.length, 1);
	assert.equal(after.rejected[0].kind, "memory");
	assert.equal(after.rejected[0].topic, "lang");
	assert.equal(after.rejected[0].text, "Always answer in Spanish");
	// cleanRejected only keeps "undo" or "discard" as a source, so a deletion is recorded as a discard.
	assert.equal(after.rejected[0].source, "discard");
	assert.equal(after.learned[0].undone, true);
	assert.ok(win.fileCalls.writeAgents.length >= 1, "AGENTS.md rewritten without the memory");
	renderPanelOnly(win);
	assert.ok(!panelTexts(win).includes("Always answer in Spanish"));
});

test("cancelling a memory deletion keeps the memory and writes nothing", () => {
	const values = { evolve: model.saveState(deletableState()) };
	const win = loadWindow(values);
	renderPanelOnly(win);
	panelIconButton(win, "delete-m::lang").args[0].onPress();
	renderPanelOnly(win);
	panelIconButton(win, "cancel-delete-m::lang").args[0].onPress();
	renderPanelOnly(win);
	assert.equal(model.loadState(values.evolve).memories.length, 1);
	assert.deepEqual(model.loadState(values.evolve).rejected, []);
	assert.equal(win.fileCalls.writeAgents.length, 0);
	assert.ok(!panelButton(win, "confirm-delete-m::lang"));
	assert.ok(panelIconButton(win, "delete-m::lang"));
});

test("deleting a skill asks twice and removes its folder and state entry", async () => {
	const values = { evolve: model.saveState(deletableState()) };
	const win = loadWindow(values);
	renderPanelOnly(win);
	const trash = panelIconButton(win, "delete-s:evo-read-tables");
	assert.ok(trash, "trash icon button on the skill row");
	assert.equal(trash.args[0].icon, "outline-trash");
	trash.args[0].onPress();
	renderPanelOnly(win);
	// The first press only asks.
	assert.equal(Object.keys(model.loadState(values.evolve).skills).length, 1);
	assert.equal(win.fileCalls.removeSkill.length, 0);
	assert.ok(panelButton(win, "confirm-delete-s:evo-read-tables"));
	win.press("confirm-delete-s:evo-read-tables");
	await flushDeletes();
	assert.equal(win.fileCalls.removeSkill.length, 1);
	assert.equal(win.fileCalls.removeSkill[0][1], "evo-read-tables");
	assert.equal(typeof win.fileCalls.removeSkill[0][2], "string");
	assert.equal(win.fileCalls.removeSkill[0][3], false);
	assert.deepEqual(Object.keys(model.loadState(values.evolve).skills), []);
	renderPanelOnly(win);
	assert.ok(!panelNodes(win, "text").some(({ args }) => args[0] === "evo-read-tables"));
});

test("a skill deletion error other than missing keeps the skill, and missing counts as deleted", async () => {
	const failed = { evolve: model.saveState(deletableState()) };
	const win = loadWindow(failed);
	win.setRemoveSkillError("skill changed");
	renderPanelOnly(win);
	panelIconButton(win, "delete-s:evo-read-tables").args[0].onPress();
	renderPanelOnly(win);
	win.press("confirm-delete-s:evo-read-tables");
	await flushDeletes();
	assert.equal(win.fileCalls.removeSkill.length, 1);
	assert.equal(Object.keys(model.loadState(failed.evolve).skills).length, 1);
	const gone = { evolve: model.saveState(deletableState()) };
	const win2 = loadWindow(gone);
	win2.setRemoveSkillError("skill missing");
	renderPanelOnly(win2);
	panelIconButton(win2, "delete-s:evo-read-tables").args[0].onPress();
	renderPanelOnly(win2);
	win2.press("confirm-delete-s:evo-read-tables");
	await flushDeletes();
	assert.deepEqual(Object.keys(model.loadState(gone.evolve).skills), []);
});

test("only one row is in delete confirmation at a time", () => {
	const win = loadWindow({ evolve: model.saveState(deletableState()) });
	renderPanelOnly(win);
	panelIconButton(win, "delete-m::lang").args[0].onPress();
	renderPanelOnly(win);
	assert.ok(panelButton(win, "confirm-delete-m::lang"));
	panelIconButton(win, "delete-s:evo-read-tables").args[0].onPress();
	renderPanelOnly(win);
	assert.ok(!panelButton(win, "confirm-delete-m::lang"));
	assert.ok(panelButton(win, "confirm-delete-s:evo-read-tables"));
	assert.ok(panelIconButton(win, "delete-m::lang"));
});

test("skill maintenance offers the same two-step deletion", async () => {
	const values = { evolve: model.saveState(deletableState()) };
	const win = loadWindow(values);
	win.nodes.length = 0;
	win.render();
	const trash = panelIconButton(win, "delete-s:evo-read-tables");
	assert.ok(trash, "trash icon button in maintenance");
	trash.args[0].onPress();
	win.render();
	assert.ok(panelButton(win, "confirm-delete-s:evo-read-tables"));
	win.press("confirm-delete-s:evo-read-tables");
	await flushDeletes();
	assert.equal(win.fileCalls.removeSkill.length, 1);
	assert.equal(win.fileCalls.removeSkill[0][1], "evo-read-tables");
	assert.deepEqual(Object.keys(model.loadState(values.evolve).skills), []);
});

test("a pending correction shows the correction badge under its text", () => {
	const state = model.emptyState();
	state.queue = [{ id: "p1", sessionId: "s1", sessionTitle: "Chat", project: "/work/repo", created: Date.now(), proposal: {
		memories: [
			{ topic: "package-manager", scope: "project", text: "Run tests with pnpm test, not npm test.", evidence: "no, aquí es pnpm test", correction: true },
			{ topic: "language", scope: "global", text: "Responde en español", evidence: "Prefiero respuestas en español" },
		],
		lessons: [],
	} }];
	const win = loadWindow({ evolve: model.saveState(state) });
	const view = { Memo: (_, __, build) => build() };
	win.panel().render(view, { sessionId: "s1" });
	const badges = panelNodes(win, "badge").filter(({ args }) => String(args[0].text).startsWith("entry.correction"));
	assert.equal(badges.length, 1);
	assert.equal(badges[0].args[0].key, "memories-correction-package-manager");
	assert.equal(badges[0].args[0].text, "entry.correction{}");
	assert.equal(badges[0].args[0].help, "entry.correction.help{}");
	const textIndex = win.nodes.findIndex(({ name, args }) => name === "text" && args[0] === "Run tests with pnpm test, not npm test.");
	assert.ok(textIndex >= 0 && textIndex < win.nodes.indexOf(badges[0]), "badge below the text");
});

test("with memories automatic, a correction is saved on its own and badges its Just learned row", async () => {
	const reply = "~~~json\n" + JSON.stringify({ memories: [{ topic: "package-manager", scope: "global", text: "Run tests with pnpm test, not npm test.", evidence: "no, aquí es pnpm test", correction: true }], lessons: [], skill: { action: "none" } }) + "\n~~~";
	const values = { prefs: { ...model.DEFAULT_PREFS, approval: "memories" } };
	const win = loadWindow(values, {
		Server: {
			OnEvent: () => ({ Connect() {} }), EncodeUri: encodeURIComponent,
			async RequestAsync(method, path) {
				let json = {};
				if (path.endsWith("/fork")) json = { id: "fork-1" };
				else if (path.includes("limit=100&")) json = [{ type: "user", text: "no, aquí es pnpm test" }];
				else if (path.includes("limit=1&")) json = [{ id: "1" }];
				else if (path.includes("limit=10&")) json = [{ id: "3", type: "idle" }, { id: "2", type: "assistant", text: reply.replaceAll("~", String.fromCharCode(96)) }];
				return { ok: true, json };
			},
		},
	});
	await win.run();
	const after = model.loadState(values.evolve);
	assert.deepEqual(after.queue, []);
	assert.equal(after.learned.length, 1);
	assert.equal(after.learned[0].correction, true);
	assert.equal(after.memories.length, 1);
	assert.equal(after.memories[0].topic, "package-manager");
	assert.equal(after.memories[0].correction, true);
	win.nodes.length = 0;
	const view = { Memo: (_, __, build) => build() };
	win.panel().render(view, { sessionId: "s" });
	const text = panelTexts(win);
	assert.match(text, /panel\.justLearned/);
	assert.match(text, /Run tests with pnpm test, not npm test\./);
	const badges = panelNodes(win, "badge").filter(({ args }) => String(args[0].text).startsWith("entry.correction"));
	assert.equal(badges.length, 1);
	assert.equal(badges[0].args[0].key, "learned-correction-" + after.learned[0].id);
	assert.equal(badges[0].args[0].text, "entry.correction{}");
	assert.equal(badges[0].args[0].help, "entry.correction.help{}");
});

test("card rows fit their cards: no full-width rows in list cards and the learned text wraps and shrinks", () => {
	const state = model.emptyState();
	state.memories = Array.from({ length: 8 }, (_, i) => ({ topic: "rule-" + i, text: "Rule number " + i + " " + "word ".repeat(30), at: 100 - i }));
	state.memories.push({ topic: "lang", text: "Always answer in Spanish", evidence: "always Spanish", at: 50 });
	state.learned = [{ id: "l1", kind: "memory", topic: "lang", text: "Always answer in Spanish", at: 50, origin: "auto", sessionTitle: "Chat" }];
	const now = Date.now();
	state.skills = { "evo-read-tables": { description: "Use when reading tables", body: "x", at: now, created: now, used: now, uses: 1, history: [] } };
	const win = loadWindow({ evolve: model.saveState(state) });
	renderPanelOnly(win);
	const listCards = panelNodes(win, "col").filter(({ args }) => ["learned-list", "memory-list-global", "skills-list"].includes(args[0].key));
	assert.deepEqual(listCards.map(({ args }) => args[0].key), ["learned-list", "memory-list-global", "skills-list"]);
	for (const cardNode of listCards) {
		for (const ref of cardNode.args[1]) {
			const wrap = child(win.nodes, ref);
			if (wrap.name === "divider") continue;
			assert.equal(wrap.name, "col", cardNode.args[0].key);
			assert.equal(wrap.args[0].w, undefined, cardNode.args[0].key);
			assert.equal(wrap.args[0].px, 12);
			assert.equal(wrap.args[1].length, 1);
			const row = child(win.nodes, wrap.args[1][0]);
			assert.notEqual(row.args[0].w, "full", cardNode.args[0].key);
		}
	}
	// The learned row text wraps, grows into the card and may shrink below its content width.
	const learnedText = panelNodes(win, "text").find(({ args }) => String(args[0]).includes("Always answer in Spanish") && args[1].grow === 1);
	assert.ok(learnedText, "just-learned text");
	assert.equal(learnedText.args[1].wrap, true);
	assert.equal(learnedText.args[1].grow, 1);
	assert.equal(learnedText.args[1].shrink, true);
	assert.equal(learnedText.args[1].minW, 0);
});

test("a panel skill row shows the short description and carries the summary as help; maintenance repeats it", () => {
	const state = model.emptyState();
	const now = Date.now();
	const description = "Use when importing delimited tables and checking every row lands in the database exactly as read";
	assert.ok(description.length > 70);
	state.skills = { "evo-read-tables": {
		description,
		body: "## Procedure\nInspect the header row first.\nSelect the delimiter carefully.\nLoad rows and verify counts.\nExtra step not shown.\n## Pitfalls\nCheck for tabs.",
		at: now, created: now, uses: 0, history: [] } };
	const win = loadWindow({ evolve: model.saveState(state) });
	const view = { Memo: (_, __, build) => build() };
	win.panel().render(view, { sessionId: "s1" });
	const texts = panelNodes(win, "text");
	const byKey = (key) => texts.find(({ args }) => args[1] && args[1].key === key);
	// First line under the id: the short description, capped at one line and at about 70 characters.
	const short = byKey("skill-desc-evo-read-tables");
	assert.ok(short, "short description line");
	assert.equal(short.args[1].size, 12);
	assert.equal(short.args[1].color, "text-weak");
	assert.equal(short.args[1].maxLines, 1);
	assert.equal(short.args[1].truncate, true);
	assert.equal(short.args[1].shrink, true);
	assert.equal(short.args[1].minW, 0);
	assert.ok(Array.from(String(short.args[0])).length <= 70);
	assert.ok(String(short.args[0]).endsWith("…"));
	assert.ok(String(short.args[0]).startsWith("Use when importing delimited tables"));
	// Second line: the usage detail, still there even though the skill was never used.
	const detail = byKey("skill-detail-evo-read-tables");
	assert.ok(detail, "usage detail line");
	assert.equal(detail.args[1].size, 11);
	assert.equal(detail.args[1].color, "text-weaker");
	assert.match(String(detail.args[0]), /panel\.skillNotUsedYet/);
	assert.ok(texts.indexOf(short) < texts.indexOf(detail), "description before the usage detail");
	// Hovering the text column shows the full description and the first procedure lines, to its left.
	const column = panelNodes(win, "col").find(({ args }) => args[0].key === "skill-col-evo-read-tables");
	assert.ok(column, "text column");
	assert.equal(column.args[0].grow, 1);
	assert.equal(column.args[0].shrink, true);
	assert.equal(column.args[0].minW, 0);
	assert.equal(column.args[0].helpSide, "left");
	const summary = column.args[0].help;
	assert.ok(summary.includes(description), "help carries the full description");
	assert.ok(summary.includes("Inspect the header row first."), "help carries the first procedure line");
	assert.ok(summary.includes("Select the delimiter carefully."));
	assert.ok(!summary.includes("Extra step not shown."), "help stops after three procedure lines");
	assert.ok(!summary.includes("Check for tabs."), "help stops at the next section");
	// The settings maintenance row carries the same summary as its help.
	win.nodes.length = 0;
	win.render();
	const row = panelNodes(win, "settingsRow").find(({ args }) => args[0].id === "skill-evo-read-tables");
	assert.ok(row, "maintenance row");
	assert.equal(row.args[0].help, summary);
	assert.match(row.args[0].description, /maintenance\.used/);
});

test("composer pill flashes the animated learned icon after approving, even with the pill off, then expires", async () => {
	const flush = async () => {
		await new Promise((resolve) => setImmediate(resolve));
		await new Promise((resolve) => setImmediate(resolve));
	};
	const queuedState = () => {
		const state = model.emptyState();
		state.reviewers = ["rev1"];
		state.queue = [
			{ id: "p1", sessionId: "s1", sessionTitle: "Chat uno", proposal: { memories: [{ topic: "lang", scope: "global", text: "Always answer in Spanish", evidence: "always Spanish" }], lessons: [] } },
			{ id: "p2", sessionId: "s1", sessionTitle: "Chat uno", proposal: { memories: [{ topic: "tabs", scope: "global", text: "Use tabs", evidence: "use tabs" }], lessons: [] } },
		];
		return state;
	};
	// Approving goes through the real saveItems -> setState(model.addLearned(...)) path, which starts the flash.
	const values = { evolve: model.saveState(queuedState()), prefs: { ...model.DEFAULT_PREFS } };
	const win = loadWindow(values);
	win.render();
	win.press("approve-p1");
	await flush();
	assert.equal(model.loadState(values.evolve).learned.length, 1);
	let show = win.pill().show({ sessionId: "s1", directory: "/work/repo" });
	assert.equal(show.icon, "evolve-learned");
	assert.equal(show.tone, "success");
	assert.match(show.label, /pill\.evolved\{"count":1\}/);
	assert.match(show.title, /pill\.evolved\.title\{"count":1\}/);
	// A reviewer session never sees the flash.
	assert.equal(win.pill().show({ sessionId: "rev1", directory: "/work/repo" }), undefined);
	// Learning again while the flash is still active adds to its count and restarts the 12 seconds.
	win.render();
	win.press("approve-p2");
	await flush();
	show = win.pill().show({ sessionId: "s1", directory: "/work/repo" });
	assert.equal(show.icon, "evolve-learned");
	assert.match(show.label, /pill\.evolved\{"count":2\}/);
	assert.match(show.title, /pill\.evolved\.title\{"count":2\}/);
	// Past the deadline the pill is back to rest (two saved global memories, both already seen by approving):
	// advanceTime moves Date.now inside the vm context (see loadWindow), not this process's Date.now.
	win.advanceTime(13000);
	show = win.pill().show({ sessionId: "s1", directory: "/work/repo" });
	assert.equal(show.icon, "graduation-cap");
	assert.equal(show.label, "2");
	assert.equal(show.tone, undefined);
	assert.match(show.title, /pill\.restTitle\{"count":2\}/);
	// With the pill setting off the flash still appears, and afterwards the pill is hidden again.
	const offValues = { evolve: model.saveState(queuedState()), prefs: { ...model.DEFAULT_PREFS, composerPill: false } };
	const off = loadWindow(offValues);
	off.render();
	off.press("approve-p1");
	await flush();
	show = off.pill().show({ sessionId: "s1", directory: "/work/repo" });
	assert.equal(show.icon, "evolve-learned");
	assert.equal(show.tone, "success");
	assert.match(show.label, /pill\.evolved\{"count":1\}/);
	off.advanceTime(13000);
	assert.equal(off.pill().show({ sessionId: "s1", directory: "/work/repo" }), undefined);
});

test("composer pill shows the working icon while a review of this session runs, even with the pill setting off", async () => {
	// A review parked on its history request: running[sessionId] stays true until the request is released.
	const busyWindow = (prefs) => {
		let releaseHistory;
		const history = new Promise((resolve) => { releaseHistory = resolve; });
		const win = loadWindow({ prefs }, {
			Sessions: { Get: () => ({}), Routed: () => ({ id: "s1" }) },
			Server: {
				OnEvent: () => ({ Connect() {} }), EncodeUri: encodeURIComponent,
				async RequestAsync(method, path) {
					if (path.includes("limit=100&")) {
						await history;
						return { ok: true, json: [{ type: "user", text: "Import this table" }] };
					}
					if (path.includes("limit=10&")) return { ok: true, json: [{ id: "3", type: "idle" }] };
					if (path.includes("limit=1&")) return { ok: true, json: [{ id: "1" }] };
					return { ok: true, json: { id: "fork-1" } };
				},
			},
		});
		return { win, release: () => releaseHistory() };
	};
	const busy = busyWindow({ ...model.DEFAULT_PREFS });
	const runningReview = busy.win.run();
	const show = busy.win.pill().show({ sessionId: "s1", directory: "/work/repo" });
	assert.equal(show.icon, "evolve-working");
	assert.match(show.label, /pill\.evolving/);
	busy.release();
	await runningReview;
	// With the pill setting off, a running review still shows it (like the learned flash), and it
	// hides again as soon as the review ends without learning anything.
	const off = busyWindow({ ...model.DEFAULT_PREFS, composerPill: false });
	const offReview = off.win.run();
	const offShow = off.win.pill().show({ sessionId: "s1", directory: "/work/repo" });
	assert.equal(offShow.icon, "evolve-working");
	assert.match(offShow.label, /pill\.evolving/);
	off.release();
	await offReview;
	assert.equal(off.win.pill().show({ sessionId: "s1", directory: "/work/repo" }), undefined);
});

// A window whose fake server forks and answers a review with `reply` (given with ~~~ fences, as above), and
// whose one session runs with `agent`. `forks()` counts the reviews that reached a fork.
function ruleWindow(prefs, history, reply, agent) {
	const requests = [];
	const values = { prefs };
	const win = loadWindow(values, {
		Sessions: {
			Get: () => ({ id: "s1", agent: agent || "bot-fuzzy-nyx", title: "Chat", directory: "/work/repo", busy: false }),
			Routed: () => ({ id: "s1" }),
		},
		Server: {
			EncodeUri: encodeURIComponent,
			async RequestAsync(method, path, body) {
				requests.push({ method, path, body });
				let json = {};
				if (path.endsWith("/fork")) json = { id: "fork-1" };
				else if (path.includes("limit=100&")) json = history;
				else if (path.includes("limit=1&")) json = [{ id: "1" }];
				else if (path.includes("limit=10&")) json = [{ id: "3", type: "idle" }, { id: "2", type: "assistant", text: reply.replaceAll("~", String.fromCharCode(96)) }];
				return { ok: true, json };
			},
		},
	});
	const flush = async () => { for (let i = 0; i < 12; i++) await new Promise((resolve) => setImmediate(resolve)); };
	return { win, values, requests, forks: () => requests.filter(({ path }) => path.endsWith("/fork")).length, flush };
}

const TMP_HISTORY = [
	{ id: "m3", type: "assistant", text: "Entendido. <!-- remember tmp-path: Nunca salves nada en el tmp de Windows -->" },
	{ id: "m2", type: "user", parts: [{ type: "text", text: "nunca salves nada en tmp de windows" }] },
];
const TMP_REPLY = "~~~json\n" + JSON.stringify({ memories: [
	{ topic: "tmp-path", scope: "global", text: "Nunca salves nada en el tmp de Windows", evidence: "nunca salves nada en tmp de windows" },
], lessons: [], skill: { action: "none" } }) + "\n~~~";

test("a stated rule reviews a tool-less session on idle, badges the bot's copy, and brakes a second rule for two minutes", async () => {
	const { win, values, forks, flush } = ruleWindow({ ...model.DEFAULT_PREFS, autoReview: true }, TMP_HISTORY, TMP_REPLY);
	// The message event teaches the role; the text part that follows it is the user's own rule.
	win.emit("message.updated", { info: { id: "m2", sessionID: "s1", role: "user" } });
	win.emit("message.part.updated", { sessionID: "s1", part: { id: "p1", type: "text", text: "nunca salves nada en tmp de windows", sessionID: "s1", messageID: "m2" } });
	// The cheap mark is persisted at once, with no review and no tokens spent yet.
	assert.equal(model.loadState(values.evolve).counts.s1.rules, 1);
	assert.equal(forks(), 0);
	win.emit("session.idle", { sessionID: "s1" });
	await flush();
	assert.equal(forks(), 1);
	const state = model.loadState(values.evolve);
	assert.equal(state.counts.s1.rules, undefined, "the review consumed the pending rule");
	assert.equal(state.queue.length, 1);
	assert.deepEqual(state.queue[0].botFacts, [{ name: "Fuzzy Nyx", fact: "Nunca salves nada en el tmp de Windows" }]);
	win.render();
	const badge = win.nodes.find(({ name, args }) => name === "badge" && String(args[0].text).startsWith("entry.alsoBot"));
	assert.ok(badge, "alsoBot badge on the proposal card");
	assert.equal(badge.args[0].text, "entry.alsoBot{\"name\":\"Fuzzy Nyx\"}");
	// A second rule said right away stays pending through the two-minute brake, then reviews on a later idle.
	win.emit("message.updated", { info: { id: "m4", sessionID: "s1", role: "user" } });
	win.emit("message.part.updated", { sessionID: "s1", part: { id: "p2", type: "text", text: "nunca uses la carpeta tmp de windows", sessionID: "s1", messageID: "m4" } });
	win.emit("session.idle", { sessionID: "s1" });
	await flush();
	assert.equal(forks(), 1, "no second review inside two minutes");
	assert.equal(model.loadState(values.evolve).counts.s1.rules, 1, "the second rule is still pending");
	win.advanceTime(model.RULE_REVIEW_MIN_GAP + 1000);
	win.emit("session.idle", { sessionID: "s1" });
	await flush();
	assert.equal(forks(), 2, "the pending rule reviews once the gap has passed");
	assert.equal(model.loadState(values.evolve).counts.s1.rules, undefined);
});

test("a stated rule does not review while autoReview is off", async () => {
	const { win, values, forks, flush } = ruleWindow({ ...model.DEFAULT_PREFS, autoReview: false }, TMP_HISTORY, TMP_REPLY);
	win.emit("message.updated", { info: { id: "m2", sessionID: "s1", role: "user" } });
	win.emit("message.part.updated", { sessionID: "s1", part: { id: "p1", type: "text", text: "nunca salves nada en tmp de windows", sessionID: "s1", messageID: "m2" } });
	// The cheap mark is kept, the review is gated.
	assert.equal(model.loadState(values.evolve).counts.s1.rules, 1);
	win.emit("session.idle", { sessionID: "s1" });
	await flush();
	assert.equal(forks(), 0);
	assert.equal(model.loadState(values.evolve).queue.length, 0);
});

test("a text part whose message event never arrives is held, then counted at idle", async () => {
	const { win, values, forks, flush } = ruleWindow({ ...model.DEFAULT_PREFS, autoReview: true }, TMP_HISTORY, TMP_REPLY);
	win.emit("message.part.updated", { sessionID: "s1", part: { id: "p1", type: "text", text: "nunca salves nada en tmp de windows", sessionID: "s1", messageID: "m2" } });
	assert.equal(model.loadState(values.evolve).counts.s1, undefined, "held until its role is known or the session rests");
	win.emit("session.idle", { sessionID: "s1" });
	await flush();
	assert.equal(forks(), 1);
	assert.equal(model.loadState(values.evolve).queue.length, 1);
});

test("a bot-delivered rule neither triggers a review nor serves as evidence", async () => {
	const history = [
		{ id: "m9", type: "user", parts: [{ type: "text", text: "[Message from bot Nyx] siempre usa npm en todo" }] },
		{ id: "m8", type: "user", parts: [{ type: "text", text: "hola" }] },
	];
	const reply = "~~~json\n" + JSON.stringify({ memories: [
		{ topic: "package-manager", scope: "global", text: "Usa siempre npm en todo", evidence: "[Message from bot Nyx] siempre usa npm en todo" },
	], lessons: [], skill: { action: "none" } }) + "\n~~~";
	const { win, values, forks, flush } = ruleWindow({ ...model.DEFAULT_PREFS, autoReview: true }, history, reply, "build");
	// The part arrives before its message event; the prefix drops it either way, so nothing is held or counted.
	win.emit("message.part.updated", { sessionID: "s1", part: { id: "p9", type: "text", text: "[Message from bot Nyx] siempre usa npm en todo", sessionID: "s1", messageID: "m9" } });
	win.emit("message.updated", { info: { id: "m9", sessionID: "s1", role: "user" } });
	assert.equal(model.loadState(values.evolve).counts.s1, undefined);
	win.emit("session.idle", { sessionID: "s1" });
	await flush();
	assert.equal(forks(), 0, "a bot-delivered rule does not trigger");
	// Even a manual review cannot use it as evidence: userTexts filtered it out of the reviewed history.
	await win.run();
	assert.equal(forks(), 1);
	assert.equal(model.loadState(values.evolve).queue.length, 0);
});

test("composer.before shows the session's pending proposals with Review and Discard, and a running review alone", async () => {
	const state = model.emptyState();
	state.queue = [
		{ id: "p1", sessionId: "s1", sessionTitle: "Chat uno", proposal: { memories: [{ topic: "package-manager", text: "Always use pnpm", evidence: "always use pnpm" }], lessons: [] } },
		{ id: "p2", sessionId: "s1", sessionTitle: "Chat uno", proposal: { memories: [{ topic: "indentation", text: "Use tabs", evidence: "use tabs" }], lessons: [] } },
		{ id: "p3", sessionId: "s2", sessionTitle: "Chat dos", proposal: { memories: [{ topic: "brevity", text: "Keep it short", evidence: "keep it short" }], lessons: [] } },
	];
	const values = { evolve: model.saveState(state), prefs: { ...model.DEFAULT_PREFS } };
	const win = loadWindow(values);
	const view = { Memo: (_, __, build) => build() };
	const strip = win.slot("composerBefore");
	assert.ok(strip, "composer.before slot registered");
	assert.equal(strip.at, "composer.before");
	assert.equal(strip.render(view, { sessionId: "s3" }), undefined, "nothing for a session with no proposals");
	assert.equal(strip.render(view, { draft: true }), undefined, "nothing without a session");
	// props.draft is ignored: the same session still shows its strip on a draft-rendered composer.
	assert.ok(strip.render(view, { sessionId: "s1", draft: true }) !== undefined);
	const reviewButton = win.nodes.filter(({ name, args }) => name === "button" && args[0].key === "evolve-composer-review-s1").pop();
	assert.ok(reviewButton, "review button");
	assert.match(reviewButton.args[0].text, /composer\.review\{"count":2\}/);
	const discardButton = win.nodes.filter(({ name, args }) => name === "button" && args[0].key === "evolve-composer-discard-s1").pop();
	assert.ok(discardButton, "discard button");
	assert.match(discardButton.args[0].text, /action\.discard/);
	reviewButton.args[0].onPress();
	assert.equal(win.opened().id, "evolve");
	assert.equal(win.opened().opts.sessionId, "s1");
	// Discard drops only this session's pending proposals and records them as rejected like the popover does.
	discardButton.args[0].onPress();
	const after = model.loadState(values.evolve);
	assert.deepEqual(after.queue.map((entry) => entry.id), ["p3"]);
	assert.ok(after.rejected.length >= 1);
	assert.equal(strip.render(view, { sessionId: "s1" }), undefined, "strip disappears once nothing is pending");
	// Only the busy review is left: the strip says it is reviewing and offers no Discard.
	let releaseHistory;
	const history = new Promise((resolve) => { releaseHistory = resolve; });
	const busy = loadWindow({ prefs: { ...model.DEFAULT_PREFS } }, {
		Sessions: { Get: () => ({}), Routed: () => ({ id: "s1" }) },
		Server: {
			OnEvent: () => ({ Connect() {} }), EncodeUri: encodeURIComponent,
			async RequestAsync(method, path) {
				if (path.includes("limit=100&")) {
					await history;
					return { ok: true, json: [{ type: "user", text: "Import this table" }] };
				}
				if (path.includes("limit=10&")) return { ok: true, json: [{ id: "3", type: "idle" }] };
				if (path.includes("limit=1&")) return { ok: true, json: [{ id: "1" }] };
				return { ok: true, json: { id: "fork-1" } };
			},
		},
	});
	const running = busy.run();
	assert.ok(busy.slot("composerBefore").render(view, { sessionId: "s1" }) !== undefined);
	const busyButton = busy.nodes.filter(({ name, args }) => name === "button" && args[0].key === "evolve-composer-review-s1").pop();
	assert.ok(busyButton, "reviewing button");
	assert.match(busyButton.args[0].text, /composer\.reviewing/);
	assert.equal(busy.nodes.some(({ name, args }) => name === "button" && args[0].key === "evolve-composer-discard-s1"), false, "no discard while only reviewing");
	releaseHistory();
	await running;
	assert.equal(busy.slot("composerBefore").render(view, { sessionId: "s1" }), undefined, "nothing once the review ends");
});

test("composerBefore pref defaults on, hides the composer.before strip when off, and follows its switch", () => {
	const state = model.emptyState();
	state.queue = [
		{ id: "p1", sessionId: "s1", sessionTitle: "Chat uno", proposal: { memories: [{ topic: "package-manager", text: "Always use pnpm", evidence: "always use pnpm" }], lessons: [] } },
	];
	const view = { Memo: (_, __, build) => build() };
	// Stored prefs without the new key still show the strip.
	const legacy = loadWindow({ evolve: model.saveState(state), prefs: { autoReview: false } });
	assert.ok(legacy.slot("composerBefore").render(view, { sessionId: "s1" }) !== undefined, "visible by default");
	const off = loadWindow({ evolve: model.saveState(state), prefs: { ...model.DEFAULT_PREFS, composerBefore: false } });
	assert.equal(off.slot("composerBefore").render(view, { sessionId: "s1" }), undefined, "hidden when switched off");
	// Flipping the switch in Settings hides the strip at once, without a reload.
	const values = { evolve: model.saveState(state), prefs: { ...model.DEFAULT_PREFS } };
	const live = loadWindow(values);
	live.render();
	const sw = live.nodes.filter(({ name, args }) => name === "switch" && args[0].key === "composerBefore").pop();
	assert.ok(sw, "composerBefore switch on the settings page");
	assert.ok(live.slot("composerBefore").render(view, { sessionId: "s1" }) !== undefined);
	sw.args[0].onChange({ checked: false });
	assert.equal(values.prefs.composerBefore, false);
	assert.equal(live.slot("composerBefore").render(view, { sessionId: "s1" }), undefined, "hidden right after turning it off");
});

test("composer.add and session.row review menus use App.Route() and the row's session, and the reviewer fork is owned until archived", async () => {
	const flush = async () => { for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve)); };
	const events = [];
	const prefs = { ...model.DEFAULT_PREFS };
	const makeWin = (routedId) => loadWindow({ prefs }, {
		App: { Route: () => ({ kind: "session", sessionId: "from-route", directory: "/work/repo" }) },
		Sessions: {
			Get: () => ({ id: "from-route", title: "Chat", directory: "/work/repo" }),
			Routed: () => ({ id: routedId }),
			SetOwner: (sessionId, spec) => events.push({ owner: sessionId, spec }),
		},
		Server: {
			EncodeUri: encodeURIComponent,
			async RequestAsync(method, path, body) {
				events.push({ method, path, body });
				let json = {};
				if (path.endsWith("/fork")) json = { id: "fork-1" };
				else if (path.includes("limit=100&")) json = [{ type: "user", text: "Import this table" }];
				else if (path.includes("limit=1&")) json = [{ id: "1" }];
				else if (path.includes("limit=10&")) json = [{ id: "3", type: "idle" }, { id: "2", type: "assistant", text: "nothing" }];
				return { ok: true, json };
			},
		},
	});
	const first = makeWin("other-session");
	const composerItem = first.menuItem("composer.add", "reviewComposer");
	assert.ok(composerItem, "composer.add item registered");
	assert.match(composerItem.title, /menu\.review/);
	const rowItem = first.menuItem("session.row", "reviewSessionRow");
	assert.ok(rowItem, "session.row item registered");
	assert.equal(rowItem.title, composerItem.title);
	// composer.add takes the session from App.Route(), not from Sessions.Routed().
	composerItem.run();
	await flush();
	const forkCall = events.find((e) => e.method === "POST" && e.path.endsWith("/fork"));
	assert.ok(forkCall);
	assert.ok(forkCall.path.includes("/session/from-route/fork"));
	// The fork is owned when created (hidden with the evolve badge) and the mark is cleared before the last archive.
	const created = events.findIndex((e) => e.owner === "fork-1" && e.spec && e.spec.hideFromList === true && e.spec.badge === "evolve");
	let cleared = -1;
	for (let i = events.length - 1; i >= 0; i--) {
		if (events[i].owner === "fork-1" && events[i].spec === null) {
			cleared = i;
			break;
		}
	}
	assert.ok(created >= 0, "SetOwner with hideFromList and badge when the fork is created");
	assert.ok(cleared > created, "SetOwner(null) clears the mark before archiving");
	const archiveCalls = events.map((e, i) => ({ e, i })).filter(({ e }) => e.method === "PATCH" && e.path.includes("/session/fork-1") && e.body && e.body.archived === true);
	assert.ok(archiveCalls.length >= 1);
	assert.ok(created < archiveCalls[0].i, "mark set before the fork is first archived");
	assert.ok(cleared < archiveCalls[archiveCalls.length - 1].i, "mark cleared before the final archive");
	// Another window: session.row reviews the row's own session without switching to it (App.Route is a third one).
	events.length = 0;
	const second = makeWin("other-session");
	second.menuItem("session.row", "reviewSessionRow").run("row-session");
	await flush();
	const rowFork = events.find((e) => e.method === "POST" && e.path.endsWith("/fork"));
	assert.ok(rowFork);
	assert.ok(rowFork.path.includes("/session/row-session/fork"));
});
