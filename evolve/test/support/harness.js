"use strict";
// Loads app.js (the single owner) and one or more window halves against a fake host, with a virtual clock.
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const core = require("../../core");

const SKILLS = "C:\\u\\.config\\opencode\\skills";
const AGENTS = "C:\\u\\.config\\opencode\\agents";
const DATA = "C:\\u\\data";
const skill = (name, body) => "---\nname: " + name + "\ndescription: \"Use when " + name + "\"\n---\n\n" + body + "\n";

function hash(text) {
	let h = 0;
	for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
	return String(h);
}

function makeScriptSignal(errors) {
	const cbs = [];
	let version = 0;
	return {
		Connect(cb) { cbs.push(cb); return { Connected: true, Disconnect() { const i = cbs.indexOf(cb); if (i >= 0) cbs.splice(i, 1); } }; },
		Once(cb) { const c = cb; let done = false; const conn = this.Connect((...a) => { if (!done) { done = true; c(...a); conn.Disconnect(); } }); return conn; },
		Wait() { return new Promise((resolve) => this.Once(resolve)); },
		Fire(...args) { version++; for (const cb of cbs.slice()) { try { cb(...args); } catch (e) { errors.push(e); } } },
		Version() { return version; },
	};
}

function makeSimpleSignal(errors) {
	const cbs = [];
	return {
		Connect(cb) { cbs.push(cb); return { Connected: true, Disconnect() { const i = cbs.indexOf(cb); if (i >= 0) cbs.splice(i, 1); } }; },
		Once(cb) { const conn = this.Connect((...a) => { conn.Disconnect(); cb(...a); }); return conn; },
		Wait() { return new Promise((resolve) => this.Once(resolve)); },
		Fire(...args) { for (const cb of cbs.slice()) { try { cb(...args); } catch (e) { errors.push(e); } } },
	};
}

function flatten(root, out) {
	out = out || [];
	if (root === null || root === undefined) return out;
	if (Array.isArray(root)) { for (const x of root) flatten(x, out); return out; }
	if (typeof root === "object") {
		if (typeof root.name === "string" && Array.isArray(root.args)) out.push(root);
		for (const key of Object.keys(root)) if (key !== "props") flatten(root[key], out);
	}
	return out;
}

function load(options = {}) {
	const errors = [];
	const values = {};
	const cells = {};
	const storeChanged = {};
	function storeValue(name, fallback) {
		if (!(name in cells)) {
			if (!(name in values)) values[name] = fallback;
			cells[name] = { version: 0, listeners: [] };
		}
		storeChanged[name] = storeChanged[name] || 0;
		const cell = cells[name];
		return {
			Get: () => (name in values ? values[name] : fallback),
			Set: (v) => {
				const before = JSON.stringify(values[name]);
				const after = JSON.stringify(v);
				values[name] = v;
				if (before !== after) {
					cell.version++;
					storeChanged[name]++;
					for (const cb of cell.listeners.slice()) { try { cb(v); } catch (e) { errors.push(e); } }
				}
			},
			Version: () => cell.version,
			Changed: {
				Connect(cb) { cell.listeners.push(cb); return { Connected: true, Disconnect() { const i = cell.listeners.indexOf(cb); if (i >= 0) cell.listeners.splice(i, 1); } }; },
				Once(cb) { return this.Connect(cb); },
				Wait() { return Promise.resolve(); },
			},
		};
	}

	// Virtual clock and timers.
	let clock = options.now ?? Date.now();
	let nextTimer = 1;
	const timers = new Set();
	const DateStub = { now: () => clock };
	const task = {
		signal: { aborted: false, addEventListener() {}, removeEventListener() {} },
		spawn(fn, ...args) {
			let p;
			try { p = Promise.resolve(fn(...args)); } catch (e) { errors.push(e); return { promise: Promise.resolve() }; }
			p.catch((e) => errors.push(e));
			return { promise: p };
		},
		defer(fn, ...args) { return task.spawn(fn, ...args); },
		delay(seconds, cb, ...args) {
			const handle = { id: nextTimer++, at: clock + Math.round(seconds * 1000), run: () => cb(...args), cancelled: false };
			timers.add(handle);
			return handle;
		},
		wait(seconds = 0) {
			return new Promise((resolve) => {
				const handle = { id: nextTimer++, at: clock + Math.round(seconds * 1000), run: () => resolve(seconds), cancelled: false };
				timers.add(handle);
			});
		},
		cancel(handle) { if (handle) handle.cancelled = true; },
	};
	async function flush(rounds = 12) {
		for (let i = 0; i < rounds; i++) await new Promise((r) => setImmediate(r));
	}
	async function advance(ms) {
		const target = clock + ms;
		for (;;) {
			await flush(3);
			let next = null;
			for (const h of timers) if (!h.cancelled && h.at <= target && (!next || h.at < next.at || (h.at === next.at && h.id < next.id))) next = h;
			if (!next) break;
			timers.delete(next);
			clock = Math.max(clock, next.at);
			try { next.run(); } catch (e) { errors.push(e); }
		}
		clock = target;
		await flush();
	}

	// Fake files over an in-memory skills folder and run copies.
	const skills = {};
	for (const [k, v] of Object.entries(options.skills || { "rune-ui/SKILL.md": skill("rune-ui", "1. Build the plugin.") })) skills[k] = v;
	const archives = {};
	const runs = {};
	const fileCalls = { snapshot: 0, hashes: 0, baseline: 0, readMany: 0, apply: 0, restore: 0, inventory: 0, writeAgent: 0, archive: 0, unarchive: 0, drop: 0, paths: 0 };
	let inventoryFailures = options.inventoryFailures || 0;
	const files = {
		agentText: undefined,
		skills, archives, runs, calls: fileCalls,
		failHashes: false, failApply: {}, readManyFailures: 0, pathsError: undefined,
		setPlatform() {},
		platform: async () => "windows",
		paths: async () => { fileCalls.paths++; if (files.pathsError) return [files.pathsError, undefined]; return [undefined, { skills: SKILLS, agents: AGENTS, data: DATA }]; },
		writeAgent: async (_, b64) => { fileCalls.writeAgent++; const text = core.fromBase64(b64); const same = files.agentText === text; files.agentText = text; return [undefined, same ? "same" : "written"]; },
		snapshot: async (_, runId) => {
			fileCalls.snapshot++;
			const before = { ...skills };
			runs[runId] = { before, after: {}, replaced: [] };
			return [undefined, Object.fromEntries(Object.entries(before).map(([k, v]) => [k, hash(v)]))];
		},
		hashes: async () => {
			fileCalls.hashes++;
			if (files.failHashes) return ["hashes failed", undefined];
			return [undefined, Object.fromEntries(Object.entries(skills).map(([k, v]) => [k, hash(v)]))];
		},
		baseline: async (_, runId) => {
			fileCalls.baseline++;
			const run = runs[runId];
			if (!run || !run.before) return ["copy missing", undefined];
			return [undefined, Object.fromEntries(Object.entries(run.before).map(([k, v]) => [k, hash(v)]))];
		},
		readMany: async (_, runId, rels, limit, saved) => {
			fileCalls.readMany++;
			if (files.readManyFailures > 0) { files.readManyFailures--; return ["read failed", undefined]; }
			if (typeof runId !== "string" || !/^[a-z0-9-]{1,64}$/.test(runId) || !rels.every((r) => typeof r === "string" && r.length > 0 && !r.includes("..") && !r.includes("\\") && !r.includes(":"))) return ["invalid path", undefined];
			if (rels.length === 0) return [undefined, {}];
			const run = runs[runId];
			const out = {};
			for (const rel of rels) {
				const before = run && rel in run.before ? core.base64(run.before[rel]) : null;
				let afterText = null;
				let savedFlag = false;
				if (saved && run && rel in run.after) { afterText = run.after[rel]; savedFlag = true; }
				else if (rel in skills) afterText = skills[rel];
				let large = false;
				let after = null;
				if (afterText !== null) {
					if (limit > 0 && Buffer.byteLength(afterText, "utf8") > limit) large = true;
					else after = core.base64(afterText);
				}
				out[rel] = { before, after, large, saved: savedFlag };
			}
			return [undefined, out];
		},
		apply: async (_, runId, ops) => {
			fileCalls.apply++;
			const run = runs[runId];
			const failed = {};
			for (const op of ops) {
				if (files.failApply[op.rel]) { failed[op.rel] = "write failed"; continue; }
				if (op.op === "keep") {
					if (run && op.rel in skills) run.after[op.rel] = skills[op.rel];
					continue;
				}
				if (!run) { failed[op.rel] = "copy missing"; continue; }
				const copy = op.rel in run.before;
				if (!copy && (op.op !== "added" || !run.before)) { failed[op.rel] = "copy missing"; continue; }
				if (op.rel in skills) { run.replaced.push({ rel: op.rel, text: skills[op.rel] }); }
				if (copy) skills[op.rel] = run.before[op.rel];
				else delete skills[op.rel];
			}
			return [undefined, failed];
		},
		restore: async (process, runId, rel, kind) => {
			fileCalls.restore++;
			const [err, failed] = await files.apply(process, runId, [{ op: kind ?? "changed", rel }]);
			return err ?? failed[rel];
		},
		drop: async (_, ids) => { fileCalls.drop++; for (const id of ids) delete runs[id]; return undefined; },
		inventory: async () => {
			fileCalls.inventory++;
			if (inventoryFailures > 0) { inventoryFailures--; return ["inventory failed", undefined]; }
			const names = [...new Set(Object.keys(skills).filter((k) => /^[^/]+\/SKILL\.md$/.test(k)).map((k) => k.split("/")[0]))].sort();
			return [undefined, names.map((name) => {
				const own = Object.keys(skills).filter((k) => k.startsWith(name + "/"));
				const fm = core.frontmatter(skills[name + "/SKILL.md"]);
				return { name, description: fm ? fm.description : "", files: own.length, bytes: own.reduce((n, k) => n + Buffer.byteLength(skills[k], "utf8"), 0) };
			})];
		},
		archive: async (_, name, stamp) => {
			fileCalls.archive++;
			const own = Object.keys(skills).filter((k) => k.startsWith(name + "/"));
			if (own.length === 0) return ["skill missing", undefined];
			const id = name + "-" + stamp;
			archives[id] = {};
			for (const k of own) { archives[id][k] = skills[k]; delete skills[k]; }
			return [undefined, id];
		},
		unarchive: async (_, id) => {
			fileCalls.unarchive++;
			const name = id.replace(/-[0-9]+$/, "");
			if (Object.keys(skills).some((k) => k.startsWith(name + "/"))) return "skill exists";
			if (!archives[id]) return "archive missing";
			Object.assign(skills, archives[id]);
			delete archives[id];
			return undefined;
		},
		classify: (r) => {
			const text = String(r ?? "");
			if (text.includes("no config folder")) return "noConfig";
			if (text.includes("skill exists")) return "exists";
			if (text.includes("copy missing")) return "noCopy";
			return "failed";
		},
	};

	// Shared stores and contracts.
	const contracts = { value: null, active: false, generation: 0, listeners: [] };
	function provide(id, value) {
		contracts.value = value;
		contracts.active = true;
		contracts.generation++;
		for (const cb of contracts.listeners.slice()) { try { cb("active"); } catch (e) { errors.push(e); } }
		return { Withdraw() { contracts.active = false; }, Refresh() {} };
	}
	function live(_, id) {
		return {
			State: () => (contracts.active && contracts.value ? "active" : "inactive"),
			Get: () => (contracts.active && contracts.value ? contracts.value : null),
			Generation: () => contracts.generation,
			Changed: { Connect(cb) { contracts.listeners.push(cb); return { Connected: true, Disconnect() { const i = contracts.listeners.indexOf(cb); if (i >= 0) contracts.listeners.splice(i, 1); } }; } },
		};
	}

	// Server and fake OpenCode API.
	const calls = [];
	const sessionInfo = options.sessionInfo || {};
	const forks = [];
	const serverListeners = [];
	const messages = {};
	let forkCount = 0;
	const directories = {};
	const server = {
		OnEvent(prefix) {
			return { Connect(fn) { serverListeners.push({ prefix, fn }); return { Connected: true, Disconnect() {} }; }, Once() { return { Connected: false, Disconnect() {} }; } };
		},
		EncodeUri: (s) => encodeURIComponent(s),
		CanWrite: () => options.canWrite !== false,
		async RequestAsync(method, path, body, reqOptions) {
			calls.push({ method, path, body, options: reqOptions, server: reqOptions && reqOptions.server, from: currentHalf });
			return handle(method, path, body, reqOptions);
		},
	};
	let currentHalf = "app";
	function emitRaw(type, data, serverId = "local") {
		for (const l of serverListeners.slice()) {
			if (!type.startsWith(l.prefix)) continue;
			l.fn({ type, serverId, data });
		}
	}
	function winPath(rel) { return SKILLS + "\\" + rel.replace(/\//g, "\\"); }
	function toolPart(rel, kind) {
		return { type: "tool", name: kind === "added" ? "write" : "edit", state: { status: "completed", input: { filePath: winPath(rel) } } };
	}
	function buildMessages(sessionId, promptText, withIdle, extraParts) {
		const list = [];
		// 099 idle, 098 assistant final, 020.. tool parts, 011 assistant thinking.
		let toolIndex = 20;
		const tools = (extraParts || []).slice().sort((a, b) => (a.rel < b.rel ? -1 : 1));
		for (const part of tools) list.push({ id: "msg_" + String(toolIndex++).padStart(3, "0"), type: "tool", role: "tool", content: [part.part || toolPart(part.rel, part.kind)] });
		const text = typeof options.reviewerText === "function" ? options.reviewerText(promptText) : options.reviewerText ?? "Updated rune-ui with the reload step.";
		list.push({ id: "msg_011", type: "assistant", role: "assistant", content: [{ type: "text", text: "Reading the skill…" }] });
		list.push({ id: "msg_098", type: "assistant", role: "assistant", content: [{ type: "text", text }] });
		if (withIdle) {
			const idle = { id: "msg_099", type: "idle", outcome: options.idleOutcome || "succeeded" };
			if (idle.outcome === "failed") idle.error = { message: options.idleError || "rate limit" };
			list.unshift(idle);
		}
		list.sort((a, b) => (String(b.id) > String(a.id) ? 1 : -1));
		return list;
	}
	async function handle(method, path, body) {
		if (method === "POST" && path.endsWith("/fork")) {
			const parent = decodeURIComponent(path.split("/")[3]);
			const id = forkCount === 0 ? "ses_fork" : "ses_fork" + (forkCount + 1);
			forkCount++;
			forks.push({ id, parent });
			directories[id] = options.directory || "D:\\code\\proj";
			return { ok: true, json: { id, metadata: { bots: { id: "x" } } } };
		}
		if (method === "POST" && path === "/api/session") {
			return { ok: true, json: { id: "ses_cur", metadata: {}, location: { directory: options.directory || "D:\\code\\proj" } } };
		}
		let m;
		if ((m = /^\/api\/session\/([^/]+)$/.exec(path)) && method === "PATCH") return { ok: true, json: {} };
		if ((m = /^\/api\/session\/([^/]+)\/agent$/.exec(path)) && method === "POST") {
			if (options.agentFails) return { ok: false, status: 400, text: "unknown agent" };
			return { ok: true, json: {} };
		}
		if ((m = /^\/api\/session\/([^/]+)\/model$/.exec(path)) && method === "POST") {
			if (options.modelFails) return { ok: false, status: 400, text: "unknown model" };
			return { ok: true, json: {} };
		}
		if ((m = /^\/api\/session\/([^/]+)\/message\?limit=1&/.exec(path)) && method === "GET") return { ok: true, json: [{ id: "msg_010", type: "user" }] };
		if ((m = /^\/api\/session\/([^/]+)\/message\?limit=8&/.exec(path)) && method === "GET") {
			const id = decodeURIComponent(m[1]);
			return { ok: true, json: messages[id] || [] };
		}
		if ((m = /^\/api\/session\/([^/]+)\/message\?limit=100/.exec(path)) && method === "GET") {
			const id = decodeURIComponent(m[1]);
			return { ok: true, json: { data: messages[id] || [], cursor: {} } };
		}
		if ((m = /^\/api\/session\/([^/]+)\/prompt$/.exec(path)) && method === "POST") {
			const id = decodeURIComponent(m[1]);
			if (options.promptFails) return { ok: false, status: 400, text: "prompt failed" };
			const promptText = body && typeof body.text === "string" ? body.text : "";
			const before = { ...skills };
			if (options.reviewerWrites) options.reviewerWrites(skills, promptText, h);
			const changed = [];
			for (const rel of new Set([...Object.keys(before), ...Object.keys(skills)])) {
				if (before[rel] !== skills[rel]) changed.push({ rel, kind: rel in before ? "changed" : "added" });
			}
			const extraParts = [];
			if (options.extraToolParts) extraParts.push(...options.extraToolParts(promptText));
			if (options.duringPrompt) options.duringPrompt(skills, promptText, h);
			const hold = typeof options.holdIdle === "function" ? options.holdIdle(promptText) : options.holdIdle === true;
			const withIdle = !hold;
			messages[id] = buildMessages(id, promptText, withIdle, changed.map((c) => ({ rel: c.rel, kind: c.kind, part: undefined })).concat(extraParts.map((p) => ({ rel: p.rel, kind: p.kind, part: p.part }))));
			if (withIdle && !options.skipIdleEvent) emitRaw(options.idleOutcome === "failed" ? "session.execution.failed" : "session.execution.succeeded", { sessionID: id });
			return { ok: true, json: {} };
		}
		if ((m = /^\/api\/session\/([^/]+)\/interrupt$/.exec(path)) && method === "POST") {
			const id = decodeURIComponent(m[1]);
			if (options.onInterrupt) options.onInterrupt(id, messages, skills);
			return { ok: true, json: {} };
		}
		return { ok: true, json: {} };
	}

	// Realms: app first, then windows.
	function runModule(file, deps, extras) {
		const sandbox = Object.assign({
			require: (name) => { if (name in deps) return deps[name]; throw new Error("no module " + name); },
			module: { exports: {} },
			exports: {},
			task, console: { log() {}, warn(...a) { console.warn(...a); }, error(...a) { errors.push(a.join(" ")); }, debug() {} },
			Date: DateStub,
		}, extras || {});
		vm.createContext(sandbox);
		vm.runInContext(fs.readFileSync(file, "utf8"), sandbox, { filename: file });
		return sandbox.module.exports;
	}
	function makeContext(half, services) {
		return {
			id: "evolve", half, contract: "1.22", options: {},
			GetService: (name) => { if (!(name in services)) throw new Error("no service " + name); return services[name]; },
			CreateSignal: () => makeScriptSignal(errors),
			BindHotState() {},
			services,
		};
	}

	const i18n = { T: (key, args) => key + (args ? JSON.stringify(args) : ""), Changed: makeSimpleSignal(errors) };
	const themeSignal = makeSimpleSignal(errors);
	const modelsSignal = makeSimpleSignal(errors);
	const serversSignal = makeSimpleSignal(errors);
	let modelsListCalls = 0;
	const modelsService = { List: () => { modelsListCalls++; return options.models || []; }, Changed: modelsSignal };
	const serversService = {
		Current: () => options.currentServer || "local",
		List: () => [{ key: "local", isLocal: true }].concat(options.remoteServers || []),
		Endpoint: options.endpoint || ((key) => ({ sameMachine: key === "local", baseUrl: "http://localhost:1234" })),
		Changed: serversSignal,
	};
	const layout = { OpenPanel() { layout.openPanel = true; }, OpenSettings() {}, PanelState: () => "closed" };
	const sessions = { Get: (id) => (sessionInfo && sessionInfo[id]) || { title: "Fix the build", directory: "D:\\code\\proj", metadata: {} }, Routed: () => ({ id: options.routed || "ses_main" }) };

	// Seed stores before the app half starts (legacy state, or the new stores directly).
	if (options.initialState) values.state = core.saveState(options.initialState);
	if (options.record !== undefined) values.record = typeof options.record === "string" ? options.record : core.saveRecord(options.record);
	if (options.activity !== undefined) values.activity = typeof options.activity === "string" ? options.activity : core.saveActivity(options.activity, clock);
	if (options.pending !== undefined) values.pending = options.pending;
	if (options.prefs !== undefined) values.prefs = options.prefs;

	const appServices = {
		I18n: i18n, Server: server, Store: { Value: storeValue }, Contracts: { Provide: provide, Use: live }, Process: {}, App: { Platform: "windows" },
	};
	const appDispose = makeSimpleSignal(errors);
	const appCtx = makeContext("app", appServices);
	appCtx.Disposing = appDispose;
	const appExports = runModule(path.join(__dirname, "..", "..", "app.js"), { "@opencode/plugin": { defineApp: (fn) => fn }, "./core": core, "./files": files });
	appExports(appCtx);

	const windows = [];
	function addWindow() {
		const windowErrors = [];
		const toasts = [];
		const handlers = {};
		const commands = {};
		let panelSpec;
		let settingsSpec;
		let pillSpec;
		const capturedSignals = [];
		const winDispose = makeSimpleSignal(errors);
		const toast = {
			Show: (spec) => { toasts.push(spec); return { Dismiss() { spec.dismissed = true; } }; },
			Info: (title) => { toasts.push({ title }); },
		};
		const winServer = server;
		const services = {
			I18n: i18n, Server: winServer, Servers: serversService, Sessions: sessions, Store: { Value: storeValue }, Toast: toast,
			Theme: { Changed: themeSignal }, Models: modelsService, Layout: layout, Process: {}, App: { Platform: "windows" },
			Contracts: { Provide: provide, Use: live },
		};
		const capturedNodes = [];
		const nodesProxy = new Proxy({}, { get: (_, name) => {
			if (typeof name === "symbol") return undefined;
			return (...args) => ({ name, args });
		} });
		// UI calls happen inside the VM; wrap ui so nodes are plain objects created here.
		const ui = new Proxy({}, { get: (_, name) => {
			if (typeof name === "symbol") return undefined;
			return (...args) => ({ name, args });
		} });
		const deps = { "@opencode/plugin": { defineWindow: (fn) => fn }, "@opencode/ui": ui, "./core": core, "./files": files };
		const winExports = runModule(path.join(__dirname, "..", "..", "init.js"), deps);
		const winCtx = makeContext("window", services);
		winCtx.Disposing = winDispose;
		winCtx.CreateSignal = () => { const s = makeScriptSignal(errors); capturedSignals.push(s); return s; };
		winCtx.AddPanel = (spec) => { panelSpec = spec; };
		winCtx.AddComposerPill = (spec) => { pillSpec = spec; };
		winCtx.AddCommand = (spec) => { commands[spec.id] = spec; };
		winCtx.AddMenuItem = () => ({});
		winCtx.AddSettingsPage = (spec) => { settingsSpec = spec; };
		winExports(winCtx);
		const panelView = makeView();
		const settingsView = makeView();
		const w = {
			toasts, handlers, commands, panelSpec: () => panelSpec, settingsSpec: () => settingsSpec, pillSpec: () => pillSpec,
			renderPanel: (props) => {
				const win = { props: props || { sessionId: options.routed || "ses_main" } };
				const root = panelSpec.render(panelView.view, win);
				return flatten(root, []);
			},
			renderSettings: () => flatten(settingsSpec.render(settingsView.view), []),
			panelView, settingsView,
			dispose: () => winDispose.Fire("reload"),
		};
		windows.push(w);
		return w;
	}

	function makeView() {
		const cache = new Map();
		const rebuilds = {};
		const view = {
			dark: false, reducedMotion: false,
			Memo(key, version, build) {
				const v = Array.isArray(version) ? version.join("|") : String(version);
				const hit = cache.get(key);
				if (hit && hit.v === v) return hit.node;
				rebuilds[key] = (rebuilds[key] || 0) + 1;
				const node = build();
				cache.set(key, { v, node });
				return node;
			},
		};
		return { view, rebuilds };
	}

	// Seed stores before windows open (app has already started and migrated legacy state above, so seed
	// before app instead when needed: handled below by reload order? See initialState options.)
	const winCount = options.windows || 1;
	for (let i = 0; i < winCount; i++) addWindow();
	const w0 = windows[0];

	async function emit(type, data, serverId = "local") {
		currentHalf = "window";
		emitRaw(type, data, serverId);
		currentHalf = "app";
		await flush();
	}
	const h = {
		values, options, skills: () => skills, archives: () => archives, runs: () => runs, files, server, calls, forks, messages,
		toasts: w0.toasts, commands: w0.commands, windows, eventPrefixes: () => serverListeners.map((l) => l.prefix),
		filesCalls: fileCalls, storeChanged, errors, get modelsListCalls() { return modelsListCalls; },
		emit, flush, advance, clock: () => clock,
		state: () => core.joinState(values.record ?? "", values.activity ?? ""),
		prefs: () => core.prefs(values.prefs),
		renderPanel: () => w0.renderPanel({ sessionId: options.routed || "ses_main" }),
		renderSettings: () => w0.renderSettings(),
		focusPanel: async () => { w0.panelSpec().onFocus && w0.panelSpec().onFocus({ sessionId: options.routed || "ses_main" }); await flush(); },
		openPanel: () => layout.openPanel,
		pill: (sessionId) => w0.pillSpec().show({ sessionId }),
		openRun: (runId) => {
			w0.renderPanel({ sessionId: options.routed || "ses_main" });
			const toggle = w0.panelSpec().render && h.findNode(w0.renderPanel({ sessionId: options.routed || "ses_main" }), "button", (n) => n.args[0] && n.args[0].key === "run-" + runId + "-toggle");
			if (!toggle) throw new Error("no details button for " + runId);
			toggle.args[0].onPress();
			return w0.renderPanel({ sessionId: options.routed || "ses_main" });
		},
		findNode: (nodes, name, pred) => nodes.find((n) => n.name === name && (!pred || pred(n))),
		dispose: () => { for (const w of windows) w.dispose(); appDispose.Fire("quit"); },
	};
	// Wrap commands so awaiting run() lets the app half finish its purely-microtask work.
	for (const w of windows) {
		for (const id of Object.keys(w.commands)) {
			const original = w.commands[id];
			w.commands[id] = Object.assign({}, original, { run: async (...args) => { await original.run(...args); await flush(); } });
		}
	}
	// Seed new stores / legacy state before app? app already ran; expose a reset helper for tests that need initial state:
	return h;
}

module.exports = { load, skill, hash, SKILLS, AGENTS, DATA, core };
