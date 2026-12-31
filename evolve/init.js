// Evolve: the coding agent improves its own skills from what each session teaches, after Hermes Agent's background
// skill review. This is the window half: it passes the session events this window hears on to the app half (app.js),
// which counts them, reviews and curates; it draws the panel, the composer pill and the settings; and it says how a
// review it asked for went. The two share the `evolve` contract, and the state through the stores.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");
const core = require("./core");
const files = require("./files");
const createPanel = require("./panel");

const PANEL = "evolve";
const CURATOR = core.CURATOR;
const NOTHING = { active: undefined, learned: { until: 0, count: 0 }, library: { status: "idle", rows: [] }, working: {}, notices: [] };

module.exports = plugin.defineWindow((ctx) => {
	const i18n = ctx.GetService("I18n");
	const server = ctx.GetService("Server");
	const servers = ctx.GetService("Servers");
	const sessions = ctx.GetService("Sessions");
	const store = ctx.GetService("Store");
	const toast = ctx.GetService("Toast");
	const theme = ctx.GetService("Theme");
	const modelsService = ctx.GetService("Models");
	const layout = ctx.GetService("Layout");
	const processService = ctx.GetService("Process");
	files.setPlatform(ctx.GetService("App").Platform);

	const t = (key, args) => i18n.T(key, args);
	const log = (message) => console.warn("evolve: " + message);
	const isTable = core.isTable;
	// Names this window to the app half, which answers through notices.
	const me = core.newId("w");
	let disposed = false;
	ctx.Disposing.Connect(() => {
		disposed = true;
	});

	// --- The app half ----------------------------------------------------------------------------------------------

	const live = ctx.GetService("Contracts").Use(core.CONTRACT);

	// Runs one operation of the app half; "unavailable" while it starts or reloads.
	function ask(operation, ...args) {
		const owner = live.State() === "active" ? live.Get() : undefined;
		if (!isTable(owner) || typeof owner[operation] !== "function") return "unavailable";
		try {
			return owner[operation](...args);
		} catch (e) {
			log(operation + ": " + String(e));
			return "unavailable";
		}
	}

	// What the app half is doing (app.js, `shared`). Read in a render, it redraws that render when it changes.
	function shared() {
		const owner = live.Get();
		return isTable(owner) && isTable(owner.data) ? { ...NOTHING, ...owner.data } : NOTHING;
	}

	// --- State ----------------------------------------------------------------------------------------------------

	const recordValue = store.Value("record", "");
	const activityValue = store.Value("activity", "");
	const prefsValue = store.Value("prefs", {});

	// The ledger, reviewers and curator, without the counters, which change with every turn.
	let held = { version: undefined, value: core.emptyState() };
	function record() {
		const version = recordValue.Version();
		if (held.version !== version) held = { version, value: core.joinState(recordValue.Get(), "") };
		return held.value;
	}
	// Both halves joined, once per pair of versions: the panel reads them on every rebuild and parsing 600 KB each
	// time is wasted.
	let heldJoined = { record: undefined, activity: undefined, value: undefined };
	function joined() {
		const recordVersion = recordValue.Version();
		const activityVersion = activityValue.Version();
		if (heldJoined.record !== recordVersion || heldJoined.activity !== activityVersion) {
			heldJoined = { record: recordVersion, activity: activityVersion, value: core.joinState(recordValue.Get(), activityValue.Get()) };
		}
		return heldJoined.value;
	}

	const settings = () => core.prefs(prefsValue.Get());
	function setPref(key, value) {
		const current = prefsValue.Get();
		prefsValue.Set({ ...(isTable(current) ? current : {}), [key]: value });
		changed.Fire();
	}

	function toggleLocked(name) {
		const locked = settings().locked;
		setPref("locked", locked.includes(name) ? locked.filter((n) => n !== name) : locked.concat(name));
	}

	const serverKey = () => servers.Current() ?? "local";

	// What the app half needs to know of a session, which only a window can tell.
	function turnOf(sessionId) {
		const key = serverKey();
		const info = sessionId === undefined ? undefined : sessions.Get(sessionId);
		return {
			sessionId,
			server: key,
			title: info ? info.title : undefined,
			directory: info ? info.directory : undefined,
			skip: sessionId === undefined ? undefined : core.skipReason(record(), sessionId, info),
			writable: server.CanWrite(),
			shared: core.sharesFiles(servers, key),
		};
	}

	function routedSessionId() {
		const routed = sessions.Routed();
		return routed ? routed.id : undefined;
	}

	// --- Events (OpenCode v2) --------------------------------------------------------------------------------------

	// One subscription per type: a wider one would run this script for every piece of a streamed answer.
	function listen(type, handle) {
		server.OnEvent(type).Connect((event) => {
			if (disposed || event.type !== type || event.serverId !== serverKey()) return;
			const data = core.payload(event);
			if (isTable(data) && typeof data.sessionID === "string") handle(data);
		});
	}
	// The chat a subagent works for: what it opens counts as that chat's.
	function chatOf(sessionId) {
		let id = sessionId;
		for (let i = 0; i < 5; i++) {
			const info = sessions.Get(id);
			if (!isTable(info) || typeof info.parentId !== "string" || info.parentId === "") break;
			id = info.parentId;
		}
		return id === sessionId ? undefined : id;
	}
	for (const type of core.TRACKED) listen(type, (data) => ask("event", type, core.compact(type, data), chatOf(data.sessionID)));
	for (const type of ["session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"]) {
		listen(type, (data) => ask("ended", me, type, turnOf(data.sessionID)));
	}

	// Lets the app half finish a review that was cut off on this window's server.
	let greeted;
	function greet() {
		const key = serverKey();
		if (key === greeted || ask("hello", me, key) === "unavailable") return;
		greeted = key;
	}

	// --- What the user is told -------------------------------------------------------------------------------------

	let busy;
	function start(refused, title) {
		if (refused !== undefined && refused !== null) return toast.Info(t("toast." + refused));
		if (busy) busy.Dismiss();
		busy = toast.Show({ title, variant: "loading", persistent: true });
	}
	const reviewNow = (sessionId) => start(ask("review", me, turnOf(sessionId)), t("toast.reviewing"));
	const curateNow = () => start(ask("curate", me, turnOf(undefined)), t("toast.curating"));

	const see = () => [{ label: t("action.see"), run: () => openPanel() }];

	function reportProblem(notice) {
		if (notice.outcome === "agent") toast.Show({ title: t("toast.agentFailed"), description: t("toast.agentFailed.body"), variant: "error" });
		else if (notice.outcome === "model") toast.Show({ title: t("toast.modelFailed"), description: t("toast.modelFailed.body"), variant: "error" });
		else if (notice.outcome === "noConfig") toast.Show({ title: t("toast.noConfig"), variant: "error" });
		else if (notice.outcome === "unchecked") toast.Show({ title: t("toast.unchecked"), variant: "error", persistent: true });
		else if (!notice.manual) return;
		else if (notice.outcome === "timeout") toast.Show({ title: t("toast.timeout"), variant: "error" });
		else if (notice.outcome === "nothing") {
			const said = typeof notice.text === "string" && !/^nothing to save/i.test(notice.text) ? notice.text.slice(0, 300) : "";
			toast.Info(t(notice.type === "curator" ? "toast.curatedNothing" : "toast.nothing"), said === "" ? undefined : said);
		} else toast.Show({ title: t("toast.failed"), variant: "error" });
	}

	function reportRun(notice, run) {
		const kept = run.changes.filter((c) => c.status === "kept");
		const reverted = run.changes.filter((c) => c.status === "reverted");
		const unsafe = run.changes.filter((c) => c.status === "unsafe");
		if (unsafe.length > 0) {
			toast.Show({ title: t("toast.unsafe", { count: unsafe.length }), description: unsafe.map((c) => c.rel).join(", "), variant: "error", persistent: true, actions: see() });
			if (kept.length === 0) return;
		}
		if (notice.type === "curator") {
			const archived = kept.filter((c) => c.kind === "archived");
			const merged = archived.filter((c) => c.into).length;
			const edited = [...new Set(kept.filter((c) => c.kind !== "archived").map((c) => core.skillOf(c.rel)))];
			toast.Show({
				title: t("toast.curated", { merged, archived: archived.length - merged, edited: edited.length }),
				description: archived.map((c) => c.rel.replace(/\/$/, "") + (c.into ? " → " + c.into : "")).join(", ") || edited.join(", "),
				variant: "success",
				icon: "evolve-learned",
				duration: 8,
				actions: see(),
			});
		} else if (kept.length > 0) {
			const names = [...new Set(kept.map((c) => core.skillOf(c.rel)))];
			toast.Show({
				title: t("toast.improved", { count: names.length }),
				description: names.join(", ") + (reverted.length > 0 ? " · " + t("toast.reverted", { count: reverted.length }) : ""),
				variant: "success",
				icon: "evolve-learned",
				duration: 8,
				actions: see(),
			});
		} else {
			toast.Show({ title: t("toast.allReverted", { count: reverted.length }), variant: "default", actions: see() });
		}
	}

	function reportUndo(notice) {
		const { runId, rel } = notice;
		if (notice.outcome === "changed") {
			toast.Show({
				title: t("toast.undoChanged"),
				description: rel,
				variant: "default",
				persistent: true,
				actions: [
					{ label: t("action.undoAnyway"), run: () => ask("undo", me, runId, rel, true) },
					{ label: t("action.cancel"), variant: "secondary", run: () => {} },
				],
			});
		} else if (notice.outcome === "exists") toast.Show({ title: t("toast.restoreExists"), description: rel.replace(/\/$/, ""), variant: "error" });
		else if (notice.outcome === "noCopy") toast.Show({ title: t("toast.undoFailed"), description: t("toast.noCopy"), variant: "error" });
		else toast.Show({ title: t("toast.undoFailed"), description: notice.text, variant: "error" });
	}

	const newest = (notices) => (notices.length > 0 ? notices[notices.length - 1].n : 0);
	const noticesOf = (state) => (Array.isArray(state.notices) ? state.notices : []);
	let told = newest(noticesOf(shared()));
	function follow() {
		if (disposed) return;
		greet();
		const now = shared();
		const notices = noticesOf(now);
		if (busy && (now.active === undefined || now.active === null)) {
			busy.Dismiss();
			busy = undefined;
		}
		// The app half counts from one again after a reload.
		if (newest(notices) < told) told = 0;
		for (const notice of notices) {
			if (notice.n <= told) continue;
			told = notice.n;
			if (notice.window !== me) continue;
			const run = notice.runId ? record().ledger.find((r) => r.id === notice.runId) : undefined;
			if (notice.type === "undo") reportUndo(notice);
			else if (run) reportRun(notice, run);
			else reportProblem(notice);
		}
	}
	live.Changed.Connect(follow);
	servers.Changed.Connect(greet);
	greet();

	// --- Panel state ----------------------------------------------------------------------------------------------

	// What is opened in this window ("<run>" and "<run>|<path>"), and the diffs of the opened changes: undefined while
	// one loads, else { lines, now } or { error }. A card is built again only when its own revision or the ledger changes.
	const open = {};
	const diffs = {};
	const loads = {};
	const revisions = {};
	const changed = ctx.CreateSignal();
	const look = ctx.CreateSignal();
	i18n.Changed.Connect(() => look.Fire());
	theme.Changed.Connect(() => look.Fire());
	function touch(runId) {
		revisions[runId] = (revisions[runId] ?? 0) + 1;
		changed.Fire();
	}
	function toggleRun(runId) {
		open[runId] = open[runId] !== true;
		touch(runId);
	}
	function toggleDiff(runId, rel) {
		const key = runId + "|" + rel;
		open[key] = open[key] !== true;
		// Read again each time it opens, so an error is not for good.
		delete diffs[key];
		touch(runId);
		if (open[key]) task.spawn(() => loadDiff(runId, rel));
	}
	async function loadDiff(runId, rel) {
		const key = runId + "|" + rel;
		const load = (loads[key] ?? 0) + 1;
		loads[key] = load;
		const [err, texts] = await files.readMany(processService, runId, [rel], core.MAX_FILE_BYTES, true);
		if (disposed || loads[key] !== load || !open[key]) return;
		const file = err ? undefined : texts[rel];
		const before = file ? core.fromBase64(file.before ?? "") : undefined;
		const after = file && !file.large && file.after !== null ? core.fromBase64(file.after) : undefined;
		diffs[key] = before === undefined || after === undefined ? { error: true } : { lines: core.lineDiff(before, after, 2), now: !file.saved };
		touch(runId);
	}

	function openPanel() {
		ask("loadLibrary");
		const sessionId = routedSessionId();
		if (sessionId) layout.OpenPanel(PANEL, { sessionId });
		else layout.OpenPanel(PANEL);
	}

	// --- Composer pill ---------------------------------------------------------------------------------------------

	// Shown only while Evolve works (a review of this session, or the curator) and briefly after it learned
	// something; hidden at rest, so the composer stays quiet. Always with a label, so the host never draws an empty
	// capsule. No renderMenu: with one the host shows its own popover and run never fires.
	function pillView(props) {
		live.Generation();
		const { active, learned } = shared();
		const flashing = Date.now() < learned.until;
		const sessionId = props && typeof props.sessionId === "string" ? props.sessionId : undefined;
		if (!flashing && active !== CURATOR && (!active || active !== sessionId)) return undefined;
		if (sessionId !== undefined && core.isReviewer(record(), sessionId, sessions.Get(sessionId))) return undefined;
		if (flashing) {
			return { icon: "evolve-learned", label: t("pill.evolved", { count: learned.count }), title: t("pill.evolved.title", { count: learned.count }), tone: "success" };
		}
		return { icon: "evolve-working", label: t("pill.evolving"), title: t(active === CURATOR ? "pill.curating" : "pill.reviewing"), tone: "accent" };
	}

	// --- Panel -----------------------------------------------------------------------------------------------------

	const panel = createPanel({
		t,
		state: joined,
		settings,
		shared,
		isOpen: (key) => open[key] === true,
		diffOf: (key) => diffs[key],
		revision: (runId) => revisions[runId] ?? 0,
		redraw: () => changed.Fire(),
		// What the whole panel reads: the ledger, the counters, the settings, the app half's state, what is open here,
		// language and theme, and the minute for "5 min ago". A lesson's card reads only the first ones.
		versions: {
			all: () => [recordValue.Version(), activityValue.Version(), prefsValue.Version(), live.Generation(), changed.Version(), look.Version(), Math.floor(Date.now() / 60000)].join("|"),
			card: () => [recordValue.Version(), prefsValue.Version(), look.Version()].join("|"),
		},
		act: {
			review: reviewNow,
			curate: curateNow,
			undo: (runId, rel, force) => ask("undo", me, runId, rel, force),
			loadLibrary: () => ask("loadLibrary"),
			openSettings: () => layout.OpenSettings("evolve"),
			toggleRun,
			toggleDiff,
			toggleLocked,
		},
	});

	function renderPanel(view, props) {
		return panel.render(view, {
			sessionId: (props && props.sessionId) || routedSessionId(),
			width: (props && props.width) || 440,
			height: (props && props.height) || 0,
			filesHere: core.sharesFiles(servers, serverKey()),
		});
	}

	// --- Settings --------------------------------------------------------------------------------------------------

	let catalog;
	const catalogChanged = ctx.CreateSignal();
	modelsService.Changed.Connect(() => {
		catalog = undefined;
		catalogChanged.Fire();
	});
	function modelRows() {
		if (catalog === undefined) {
			catalog = Array.from(modelsService.List() ?? []).filter((e) => isTable(e) && typeof e.providerId === "string" && typeof e.modelId === "string");
		}
		return catalog;
	}

	// Built from the settings, the model catalog, and the language and theme.
	function renderSettings(view) {
		return view.Memo("settings", [prefsValue.Version(), catalogChanged.Version(), look.Version()].join("|"), buildSettings);
	}
	function buildSettings() {
		const p = settings();
		const modelValue = p.model ? p.model.providerId + "/" + p.model.modelId : "";
		const options = [{ value: "", label: t("settings.model.session") }];
		for (const entry of modelRows()) {
			options.push({ value: entry.providerId + "/" + entry.modelId, label: (entry.name || entry.modelId) + " · " + (entry.providerName || entry.providerId) });
		}
		if (modelValue !== "" && !options.some((o) => o.value === modelValue)) options.push({ value: modelValue, label: t("settings.model.missing", { model: modelValue }) });
		const main = ui.settingsList({ title: t("settings.title") }, [
			ui.settingsRow(
				{ id: "auto", title: t("settings.auto"), description: t("settings.auto.description") },
				ui.switch({ key: "auto", checked: p.auto, label: t("settings.auto"), onChange: (e) => setPref("auto", e.checked === true) }),
			),
			ui.settingsRow(
				{ id: "threshold", title: t("settings.threshold"), description: t("settings.threshold.description") },
				ui.select({
					key: "threshold",
					value: String(p.threshold),
					options: core.THRESHOLDS.map((n) => ({ value: String(n), label: n === 0 ? t("settings.threshold.option.zero") : t("settings.threshold.option", { count: n }) })),
					onChange: (e) => setPref("threshold", Number(e.value)),
				}),
			),
			ui.settingsRow(
				{ id: "model", title: t("settings.model"), description: t("settings.model.description") },
				ui.select({
					key: "model",
					value: modelValue,
					options,
					onChange: (e) => {
						const picked = String(e.value ?? "");
						if (picked === "") return setPref("model", null);
						const entry = modelRows().find((x) => x.providerId + "/" + x.modelId === picked);
						if (entry) setPref("model", { providerId: entry.providerId, modelId: entry.modelId });
					},
				}),
			),
		]);
		const curatorList = ui.settingsList({ title: t("settings.curatorTitle") }, [
			ui.settingsRow(
				{ id: "curator", title: t("settings.curator"), description: t("settings.curator.description", { stale: core.STALE_DAYS, archive: core.ARCHIVE_DAYS }) },
				ui.switch({ key: "curator", checked: p.curator, label: t("settings.curator"), onChange: (e) => setPref("curator", e.checked === true) }),
			),
			ui.settingsRow(
				{ id: "scope", title: t("settings.scope"), description: t("settings.scope.description") },
				ui.select({
					key: "scope",
					value: p.scope,
					options: core.SCOPES.map((v) => ({ value: v, label: t("settings.scope." + v) })),
					onChange: (e) => setPref("scope", String(e.value)),
				}),
			),
		]);
		const lockedRows = p.locked.length === 0
			? [ui.settingsRow({ id: "locked-none", title: t("settings.locked.none"), description: t("settings.locked.description") }, ui.spacer({ key: "none" }))]
			: p.locked.map((name) =>
					ui.settingsRow(
						{ id: "locked-" + name, title: name, description: t("settings.locked.description") },
						ui.button({ key: "unlock-" + name, text: t("action.unlockShort"), variant: "ghost-muted", size: "small", onPress: () => toggleLocked(name) }),
					),
				);
		return ui.col({ w: "full", gap: 16 }, [main, curatorList, ui.settingsList({ title: t("settings.locked") }, lockedRows)]);
	}

	// --- Contributions ---------------------------------------------------------------------------------------------

	try {
		ctx.AddPanel({
			id: PANEL,
			title: t("panel.title"),
			description: t("panel.description"),
			icon: "graduation-cap",
			launcher: false,
			order: 20,
			width: 440,
			mobile: { title: t("panel.title"), order: 20, kind: "tab" },
			render: renderPanel,
			onFocus: () => ask("loadLibrary"),
		});
	} catch (e) {
		log("panel unavailable: " + String(e));
	}

	try {
		if (typeof ctx.AddComposerPill === "function") ctx.AddComposerPill({ id: "evolve", order: -30, show: pillView, run: () => openPanel() });
	} catch (e) {
		log("composer pill unavailable: " + String(e));
	}

	ctx.AddCommand({
		id: "review",
		title: t("command.review"),
		description: t("command.review.description"),
		keywords: "evolve learn skill improve review aprender mejorar skills revisar",
		section: "session",
		requiresSession: true,
		run: async () => {
			const sessionId = routedSessionId();
			if (!sessionId) return toast.Info(t("toast.noSession"));
			reviewNow(sessionId);
		},
	});

	ctx.AddCommand({
		id: "curate",
		title: t("command.curate"),
		description: t("command.curate.description"),
		keywords: "evolve curator curate merge archive skills library curar fusionar archivar biblioteca",
		section: "session",
		run: async () => curateNow(),
	});

	ctx.AddCommand({
		id: "openPanel",
		title: t("command.openPanel"),
		description: t("command.openPanel.description"),
		keywords: "evolve panel skills changes undo cambios deshacer",
		bind: "mod+alt+e",
		section: "session",
		run: async () => openPanel(),
	});

	try {
		ctx.AddMenuItem({
			menu: "session.panel",
			id: "open",
			order: 42,
			title: t("panel.title"),
			icon: "graduation-cap",
			keybind: ctx.id + ".openPanel",
			opened: (sessionId) => layout.PanelState(PANEL, sessionId) !== "closed",
			run: () => openPanel(),
		});
	} catch (e) {
		log("side menu unavailable: " + String(e));
	}

	try {
		ctx.AddSettingsPage({
			id: "evolve",
			title: t("settings.nav"),
			description: t("settings.description"),
			icon: "graduation-cap",
			entries: ["auto", "threshold", "model", "curator", "scope", "locked"].map((id) => ({ id, title: t("settings." + id) })),
			render: renderSettings,
		});
	} catch (e) {
		log("settings page unavailable: " + String(e));
	}
});
