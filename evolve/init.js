// Evolve: the coding agent improves its own skills from what each session teaches, after Hermes Agent's background
// skill review. This is the window half: it passes the session events this window hears on to the app half (app.js),
// which counts them, reviews and curates; it draws the panel, the composer pill and the settings; and it says how a
// review it asked for went. The two share the `evolve` contract, and the state through the stores.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");
const core = require("./core");
const files = require("./files");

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
	// The activity half parsed once per store version, and both halves joined once per pair of versions:
	// the panel reads them on every rebuild (a minute tick, a turn end) and parsing 600 KB each time is wasted.
	let heldActivity = { version: undefined, value: undefined };
	function activity() {
		const version = activityValue.Version();
		if (heldActivity.version !== version) heldActivity = { version, value: core.joinState("", activityValue.Get()) };
		return heldActivity.value;
	}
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
	for (const type of core.TRACKED) listen(type, (data) => ask("event", type, core.compact(type, data)));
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

	function ago(at) {
		const minutes = Math.max(0, Math.round((Date.now() - at) / 60000));
		if (minutes < 1) return t("time.now");
		if (minutes < 60) return t("time.minutes", { count: minutes });
		const hours = Math.round(minutes / 60);
		if (hours < 48) return t("time.hours", { count: hours });
		return t("time.days", { count: Math.round(hours / 24) });
	}

	function card(key, children, muted) {
		return ui.col({ key, fill: muted ? "surface-2" : "surface-1", border: "border-weak", borderWidth: 1, radius: 10, pad: 12, gap: 8 }, children);
	}

	function diffView(key) {
		const d = diffs[key];
		if (d === undefined) return ui.text(t("panel.loading"), { key: key + "-loading", size: 12, color: "text-weak" });
		if (d.error) return ui.text(t("panel.diffUnavailable"), { key: key + "-error", size: 12, color: "text-weak", wrap: true });
		const rows = d.lines.slice(0, 120).map((line, i) =>
			ui.text(line.op === "…" ? "⋯" : line.op + " " + line.text, {
				key: key + "-l" + i,
				size: 11,
				mono: true,
				wrap: true,
				color: line.op === "+" ? "status-success" : line.op === "-" ? "status-danger" : "text-weak",
			}),
		);
		if (d.lines.length > 120) rows.push(ui.text(t("panel.diffMore", { count: d.lines.length - 120 }), { key: key + "-more", size: 11, color: "text-weak" }));
		if (d.now) rows.unshift(ui.text(t("panel.diffNow"), { key: key + "-now", size: 11, color: "text-weak", wrap: true }));
		return ui.col({ key: key + "-diff", gap: 0, fill: "surface-2", radius: 6, pad: 8 }, rows);
	}

	// The skill a ledger change belongs to: "name/" for an archived skill, else its path's first folder.
	const skillName = (change) => (change.kind === "archived" ? change.rel.replace(/\/$/, "") : core.skillOf(change.rel));

	function smallButton(key, icon, label, disabled, onPress) {
		return ui.iconButton({ key, icon, variant: "ghost-muted", size: "small", shrink: false, disabled, label, help: label, onPress });
	}

	const reasonsOf = (change) => (change.reasons ? ": " + change.reasons.map((r) => t("reason." + r)).join(", ") : "");

	// One file or archived skill of an opened run: what happened, its diff and its undo.
	function changeRow(state, runId, change, working) {
		const rel = change.rel;
		const key = runId + "|" + rel;
		const kept = change.status === "kept";
		const unsafe = change.status === "unsafe";
		const archived = change.kind === "archived";
		const isOpen = open[key] === true;
		let what;
		if (archived) what = !kept ? t("change.restored") : change.into ? t("change.archivedInto", { into: change.into }) : t("change.archivedUnused", { days: core.ARCHIVE_DAYS });
		else if (kept) what = (change.kind === "added" ? t("change.added") : t("change.changed")) + (typeof change.added === "number" ? " +" + change.added + " −" + change.removed : "");
		else if (change.status === "undone") what = t("change.undone");
		else what = t(unsafe ? "change.unsafe" : "change.reverted") + reasonsOf(change);
		const row = [
			ui.icon(archived ? "archive" : unsafe ? "warning" : kept ? "check-small" : change.status === "undone" ? "outline-undo" : "shield", {
				key: key + "-icon",
				color: unsafe ? "status-danger" : kept && !archived ? "status-success" : "icon-weak",
				shrink: false,
			}),
			ui.col({ key: key + "-text", grow: 1, shrink: true, minW: 0, gap: 2 }, [
				ui.text(archived ? skillName(change) : rel, { size: 12, mono: true, color: kept || unsafe ? "text-base" : "text-weak", wrap: true }),
				ui.text(what, { size: 11, color: unsafe ? "status-danger" : "text-weak", wrap: true }),
			]),
		];
		if (kept && !archived) {
			row.push(smallButton(key + "-diff-btn", isOpen ? "outline-eye-slash" : "outline-eye", t("action.diff"), false, () => toggleDiff(runId, rel)));
		}
		if (kept || unsafe) {
			const can = core.canUndo(state, runId, rel);
			const label = archived ? t("action.restore") : !can ? t("action.undoLater") : unsafe ? t("action.putBack") : t("action.undo");
			row.push(smallButton(key + "-undo", "outline-undo", label, working[key] === true || !can, () => ask("undo", me, runId, rel, archived)));
		}
		const children = [ui.row({ key: key + "-row", gap: 8, align: "start" }, row)];
		if (isOpen && kept && !archived) children.push(diffView(key));
		return ui.col({ key: key + "-change", gap: 6 }, children);
	}

	// An edit the reviewer tried and was refused: shown so a summary cannot pass it off as done.
	function refusedRow(run, item, i) {
		return ui.row({ key: run.id + "-refused-" + i, gap: 8, align: "start" }, [
			ui.icon("circle-ban-sign", { color: "icon-weak", shrink: false }),
			ui.col({ grow: 1, shrink: true, minW: 0, gap: 2 }, [
				ui.text(t("change.refused", { target: item.target || item.tool }), { size: 12, mono: true, color: "text-weak", wrap: true }),
				ui.text(item.error || t("change.refusedBody"), { size: 11, color: "text-weaker", wrap: true }),
			]),
		]);
	}

	// Locks or unlocks one skill of an opened run.
	function lockRow(run, name) {
		const locked = settings().locked.includes(name);
		return ui.row({ key: run.id + "-lock-" + name, gap: 8, align: "center" }, [
			ui.button({
				key: run.id + "-lock-" + name + "-button",
				icon: "lock",
				text: t(locked ? "action.unlock" : "action.lock", { name }),
				variant: "ghost-muted",
				size: "small",
				shrink: false,
				onPress: () => toggleLocked(name),
			}),
		]);
	}

	// A run, closed by default: which skills, one line on what the agent learned, and when. Opened: the full summary,
	// each file with its diff and undo, what the reviewer was not allowed to do, and the locks of its skills.
	function runCard(state, run, working) {
		const runId = run.id;
		const key = "run-" + runId;
		const isOpen = open[runId] === true;
		const kept = run.changes.filter((c) => c.status === "kept");
		const unsafe = run.changes.filter((c) => c.status === "unsafe");
		const muted = kept.length === 0 && unsafe.length === 0;
		// A curator pass is named by the skills that received content; what it absorbed shows under Details.
		const named = kept.filter((c) => c.kind !== "archived");
		const skills = [...new Set((named.length > 0 ? named : kept.length > 0 ? kept : run.changes).map(skillName).filter(Boolean))];
		const curator = run.reason === "curator";
		const merged = kept.filter((c) => c.kind === "archived" && c.into);
		let line = core.headline(run);
		if (curator && merged.length > 0 && line === "") line = merged.map((c) => skillName(c) + " → " + c.into).join(", ");
		if (unsafe.length > 0) line = t("panel.runUnsafe");
		else if (muted) line = run.changes.every((c) => c.status === "undone") ? t("panel.runUndone") : t("panel.runBlocked");
		else if (line === "") line = t("panel.runChanged", { count: kept.length });
		const refused = Array.isArray(run.refused) ? run.refused : [];
		const meta = t("reasonLabel." + run.reason) + (run.sessionTitle ? " · " + run.sessionTitle : "") + (refused.length > 0 ? " · " + t("panel.notApplied", { count: refused.length }) : "");
		const children = [
			ui.row({ key: key + "-head", gap: 8, align: "center" }, [
				ui.icon(unsafe.length > 0 ? "warning" : curator ? "archive" : muted ? "shield" : "graduation-cap", { color: unsafe.length > 0 ? "status-danger" : muted ? "icon-weak" : "icon-base", shrink: false }),
				ui.text(skills.join(" · ") || t("reasonLabel." + run.reason), { size: 13, weight: "medium", color: muted ? "text-weak" : "text-strong", grow: 1, shrink: true, minW: 0, wrap: true }),
				ui.text(ago(run.at), { size: 11, color: "text-weak", shrink: false }),
			]),
			ui.text(line, { key: key + "-line", size: 12, color: unsafe.length > 0 ? "status-danger" : muted ? "text-weak" : "text-base", wrap: true }),
			ui.row({ key: key + "-foot", gap: 8, align: "center" }, [
				ui.text(meta, { size: 11, color: refused.length > 0 ? "text-base" : "text-weak", grow: 1, shrink: true, minW: 0, wrap: true }),
				ui.button({
					key: key + "-toggle",
					icon: isOpen ? "outline-chevron-down" : "outline-chevron-right",
					text: isOpen ? t("panel.hide") : t("panel.details"),
					variant: "ghost-muted",
					size: "small",
					shrink: false,
					onPress: () => toggleRun(runId),
				}),
			]),
		];
		if (isOpen) {
			if (run.summary && run.summary.trim() !== line) children.push(ui.text(run.summary, { key: key + "-summary", size: 12, color: "text-weak", wrap: true }));
			for (const change of run.changes) children.push(changeRow(state, runId, change, working));
			refused.forEach((item, i) => children.push(refusedRow(run, item, i)));
			const lockable = [...new Set(run.changes.filter((c) => c.kind !== "archived").map(skillName).filter(core.validSkillName))];
			for (const name of lockable) children.push(lockRow(run, name));
		}
		return card(key, children, muted);
	}

	function statusLine(sessionId, active, filesHere) {
		const p = settings();
		if (active === CURATOR) return t("panel.curating");
		if (active) return t(active === sessionId ? "panel.reviewingThis" : "panel.reviewingOther");
		if (!filesHere) return t("panel.remote");
		if (!p.auto) return t("panel.autoOff");
		if (!sessionId) return t("panel.noSession");
		if (p.threshold === 0) return t("panel.autoOnEvidence");
		const entry = activity().sessions[sessionId];
		return t("panel.autoOn", { count: isTable(entry) ? entry.tools : 0, threshold: p.threshold });
	}

	// One quiet line at the bottom: how big the library is, when it was last tidied, what nobody uses, and Curate.
	function libraryRow(library, active) {
		const p = settings();
		const state = joined();
		const rows = Array.isArray(library.rows) ? library.rows : [];
		const known = library.status === "ready" || rows.length > 0;
		const stale = known ? core.staleness(state, p, rows, Date.now()).stale : [];
		const last = state.curator.last ?? 0;
		const parts = [];
		if (known) parts.push(t("panel.skills", { count: rows.length }));
		else if (library.status === "loading") parts.push(t("panel.loading"));
		else if (library.status === "error") parts.push(t("panel.libraryFailed"));
		parts.push(!p.curator ? t("panel.curatorOff") : last > 0 ? t("panel.curatedAgo", { time: ago(last) }) : t("panel.neverCurated"));
		if (stale.length > 0) parts.push(t("panel.unused", { count: stale.length, names: stale.slice(0, 3).join(", ") + (stale.length > 3 ? "…" : "") }));
		const row = [
			ui.icon("archive", { color: "icon-weak", shrink: false }),
			ui.text(parts.join(" · "), { size: 11, color: "text-weak", grow: 1, shrink: true, minW: 0, wrap: true }),
		];
		if (!known && library.status !== "loading") row.push(smallButton("library-load", "refresh", t("panel.libraryLoad"), false, () => ask("loadLibrary")));
		row.push(ui.button({
			key: "curate-now",
			text: t("panel.curateNow"),
			variant: "ghost-muted",
			size: "small",
			shrink: false,
			disabled: Boolean(active),
			onPress: () => curateNow(),
		}));
		return ui.row({ key: "library", gap: 8, align: "center" }, row);
	}

	// The version is everything the build reads: the ledger, the counters, the settings, the app half's state, what is
	// open here, language and theme, whether the server's files are here, and the minute for "5 min ago". A card's
	// leaves out what the card does not draw, so a turn that ends or another card that opens rebuilds none of them.
	function renderPanel(view, props) {
		const sessionId = (props && props.sessionId) || routedSessionId();
		const filesHere = core.sharesFiles(servers, serverKey());
		const minute = Math.floor(Date.now() / 60000);
		const version = [recordValue.Version(), activityValue.Version(), prefsValue.Version(), live.Generation(), changed.Version(), look.Version(), filesHere, minute].join("|");
		return view.Memo("panel-" + (sessionId ?? ""), version, () => {
			const state = record();
			const { active, library, working } = shared();
			const children = [
				ui.row({ key: "header", gap: 8, align: "center" }, [
					ui.icon(active ? "evolve-working" : "graduation-cap", { color: "icon-weak", shrink: false }),
					ui.text(t("panel.title"), { size: 15, weight: "semibold", color: "text-strong", grow: 1, shrink: true, minW: 0 }),
					smallButton("review-now", "refresh", t("panel.review"), Boolean(active) || !sessionId, () => {
						if (sessionId) reviewNow(sessionId);
					}),
					smallButton("open-settings", "settings-gear", t("panel.settings"), false, () => layout.OpenSettings("evolve")),
				]),
				ui.text(statusLine(sessionId, active, filesHere), { key: "status", size: 12, color: "text-weak", wrap: true }),
			];
			if (state.ledger.length === 0) {
				children.push(card("empty", [
					ui.text(t("panel.emptyTitle"), { size: 13, weight: "medium", color: "text-strong", wrap: true }),
					ui.text(t("panel.emptyBody"), { size: 12, color: "text-weak", wrap: true }),
				]));
			} else {
				children.push(ui.text(t("panel.learned"), { key: "learned", size: 12, weight: "medium", color: "text-strong" }));
				const common = [recordValue.Version(), prefsValue.Version(), look.Version()].join("|");
				for (const run of state.ledger) {
					const undoing = Object.keys(working).filter((key) => key.startsWith(run.id + "|")).join(",");
					const own = [common, revisions[run.id] ?? 0, undoing, ago(run.at)].join("|");
					children.push(view.Memo("card-" + run.id, own, () => runCard(state, run, working)));
				}
			}
			children.push(libraryRow(library, active));
			return ui.col({ key: "evolve-panel", w: "full", gap: 10, pad: 12 }, children);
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
