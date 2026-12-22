// Evolve: the coding agent improves its own skills from what each session teaches, after Hermes Agent's background
// skill review. Evolve counts what happens in a session from OpenCode's v2 events (core.js). When a turn ends and
// enough has happened (or on the palette command) it forks the session onto its own agent, which can read and edit
// only the skills folder (core.agentFile), and asks it to update the skill library. Before the reviewer starts, the
// folder is copied; afterwards every changed file is checked and anything that breaks a rule is put back. What stays
// is listed in the Evolve panel with its diff and an Undo.

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");
const core = require("./core");
const files = require("./files");

const POLL_SECONDS = 3;
const PANEL = "evolve";
const AGENT = "evolve";
const DONE = { "session.execution.succeeded": true, "session.execution.failed": true, "session.execution.interrupted": true };

module.exports = plugin.defineWindow((ctx) => {
	const i18n = ctx.GetService("I18n");
	const server = ctx.GetService("Server");
	const servers = ctx.GetService("Servers");
	const sessions = ctx.GetService("Sessions");
	const store = ctx.GetService("Store");
	const toast = ctx.GetService("Toast");
	const processService = ctx.GetService("Process");
	const optional = (name) => {
		try {
			return ctx.GetService(name);
		} catch (e) {
			return undefined;
		}
	};
	const modelsService = optional("Models");
	const layout = optional("Layout");
	const app = optional("App");
	if (app != null) files.setPlatform(app.Platform);

	const t = (key, args) => i18n.T(key, args);
	function log(message) {
		try {
			const con = ctx.GetService("Console");
			if (con != null && typeof con.Warn === "function") con.Warn("evolve: " + message);
		} catch (e) {
			// No Console service.
		}
	}

	// --- State ----------------------------------------------------------------------------------------------------

	const stateValue = store.Value("state", "");
	const prefsValue = store.Value("prefs", {});
	const changed = ctx.CreateSignal();
	let disposed = false;
	ctx.Disposing.Connect(() => {
		disposed = true;
	});

	let cache = { raw: undefined, value: core.emptyState() };
	let dirty = false;
	function getState() {
		const raw = stateValue.Get();
		if (cache.raw !== raw) {
			cache = { raw, value: core.loadState(raw) };
			dirty = false;
		}
		return cache.value;
	}
	function setState(next) {
		const raw = core.saveState(next);
		cache = { raw, value: next };
		dirty = false;
		stateValue.Set(raw);
		changed.Fire();
	}
	// Event counting changes the state on every tool call: kept in memory and written when a turn ends.
	function track(next) {
		if (next === cache.value) return;
		cache = { raw: cache.raw, value: next };
		dirty = true;
	}
	function flush() {
		if (dirty) setState(cache.value);
	}

	const settings = () => core.prefs(prefsValue.Get());
	function setPref(key, value) {
		const current = prefsValue.Get();
		prefsValue.Set({ ...(core.isTable(current) ? current : {}), [key]: value });
		changed.Fire();
	}

	const serverKey = () => servers.Current() ?? "local";
	const enc = (text) => server.EncodeUri(text);

	// Returns [payload, undefined] or [undefined, reason].
	async function request(method, path, body) {
		const response = await server.RequestAsync(method, path, body);
		if (!response.ok) return [undefined, response.error || `${response.status} ${String(response.text ?? "").slice(0, 200)}`];
		return [core.object(response.json), undefined];
	}

	// --- Skills folder and the reviewer agent ----------------------------------------------------------------------

	let paths;
	let agentText;
	// Writes <config>/agents/evolve.md for the current locked list. Returns undefined or a reason.
	async function ensureAgent() {
		if (!paths) {
			const [err, value] = await files.paths(processService);
			if (err) return err;
			paths = value;
		}
		const windows = (await files.platform(processService)) === "windows";
		const text = core.agentFile(paths.skills, settings().locked, windows);
		if (text === agentText) return undefined;
		const [err] = await files.writeAgent(processService, core.base64(text));
		if (err) return err;
		agentText = text;
		return undefined;
	}
	task.spawn(async () => {
		const err = await ensureAgent();
		if (err) log("agent file: " + err);
	});
	prefsValue.Changed.Connect(() => {
		task.spawn(async () => {
			const err = await ensureAgent();
			if (err) log("agent file: " + err);
		});
	});

	// --- Which sessions take part ----------------------------------------------------------------------------------

	const reviewers = {};
	function isReviewer(id) {
		if (reviewers[id] === true || getState().reviewers.includes(id)) return true;
		const info = sessions.Get(id);
		const meta = info && core.isTable(info.metadata) ? info.metadata : undefined;
		return meta !== undefined && core.isTable(meta.evolve) && meta.evolve.reviewer === true;
	}

	// Subagent sessions, bots (Bots keeps its own memory) and OpenCode's memory maintenance are not reviewed.
	function skipReason(sessionId) {
		if (isReviewer(sessionId)) return "reviewer";
		const info = sessions.Get(sessionId);
		if (!info) return undefined;
		if (typeof info.parentId === "string" && info.parentId !== "") return "child";
		if (typeof info.agent === "string" && info.agent.startsWith("bot-")) return "bot";
		if (core.isTable(info.metadata) && info.metadata.homeMemoryMaintenance === true) return "maintenance";
		return undefined;
	}

	// --- Events (OpenCode v2) --------------------------------------------------------------------------------------

	// The reviewer forks whose turn ended, so the poll below can stop waiting at once.
	const forkDone = {};
	// What each reviewer session tried and was refused (core.trackReviewer), read when its run is recorded.
	const reviewerRecs = {};
	server.OnEvent("session.").Connect((event) => {
		if (disposed || event.serverId !== serverKey()) return;
		const data = core.payload(event);
		if (!core.isTable(data) || typeof data.sessionID !== "string") return;
		const sessionId = data.sessionID;
		if (reviewers[sessionId] === true) {
			if (DONE[event.type]) forkDone[sessionId] = event.type;
			else if (event.type.startsWith("session.tool.")) reviewerRecs[sessionId] = core.trackReviewer(reviewerRecs[sessionId], event.type, data);
			return;
		}
		if (core.TRACKED.includes(event.type)) {
			track(core.track(getState(), event.type, data, Date.now()));
			return;
		}
		if (event.type === "session.execution.succeeded") {
			flush();
			if (active !== undefined || skipReason(sessionId) !== undefined) return;
			const reason = core.due(getState(), sessionId, settings(), Date.now());
			if (reason) {
				task.spawn(async () => {
					await review(sessionId, reason);
				});
			} else if (core.curatorDue(getState(), settings(), Date.now())) {
				task.spawn(async () => {
					await curate(false);
				});
			}
		}
	});
	// The curator's weekly clock starts the first time this version runs.
	{
		const seeded = core.seedCurator(getState(), Date.now());
		if (seeded !== getState()) setState(seeded);
	}

	// --- The review ------------------------------------------------------------------------------------------------

	// The session under review (one at a time across the window), or undefined.
	let active;

	async function newestId(sessionId) {
		const [list, err] = await request("GET", `/api/session/${enc(sessionId)}/message?limit=1&order=desc`);
		if (err) return [undefined, err];
		const newest = core.items(list)[0];
		return [core.isTable(newest) && typeof newest.id === "string" ? newest.id : "", undefined];
	}

	// [text, undefined] or [undefined, "timeout" | "failed" | "cancelled"]
	async function waitForTurn(forkId, key, after) {
		const deadline = Date.now() + core.REVIEW_TIMEOUT * 1000;
		while (!disposed && Date.now() < deadline) {
			await task.wait(POLL_SECONDS);
			if (disposed || serverKey() !== key) return [undefined, "cancelled"];
			const [list, err] = await request("GET", `/api/session/${enc(forkId)}/message?limit=8&order=desc`);
			if (err) continue;
			const turn = core.reviewerTurn(core.items(list), after);
			if (turn.state === "done") return [turn.text, undefined];
			if (turn.state === "failed") {
				log("reviewer turn failed: " + turn.error);
				return [undefined, "failed"];
			}
		}
		if (!disposed && serverKey() === key) await request("POST", `/api/session/${enc(forkId)}/interrupt`);
		return [undefined, "timeout"];
	}

	// Checks every file the reviewer changed against its copy; puts back what breaks a rule.
	async function settle(runId, before, after) {
		const locked = settings().locked;
		const out = [];
		for (const change of core.diffSnapshots(before, after)) {
			const [err, pair] = await files.read(processService, runId, change.rel);
			const oldText = pair ? core.fromBase64(pair.before ?? "") : undefined;
			const newText = pair ? core.fromBase64(pair.after ?? "") : undefined;
			let reasons;
			if (err || oldText === undefined || newText === undefined) {
				reasons = ["unreadable"];
			} else {
				reasons = core.checkChange(change, oldText, newText);
				if (locked.includes(core.skillOf(change.rel))) reasons.push("locked");
			}
			if (reasons.length > 0) {
				const restoreErr = await files.restore(processService, runId, change.rel);
				if (restoreErr) log("restore " + change.rel + ": " + restoreErr);
				out.push({ rel: change.rel, kind: change.kind, status: restoreErr ? "kept" : "reverted", reasons });
				continue;
			}
			const stats = core.diffStats(core.lineDiff(oldText, newText, 0));
			// The file's hash after the review: Undo asks first if something else changed it since.
			out.push({ rel: change.rel, kind: change.kind, status: "kept", added: stats.added, removed: stats.removed, hash: after[change.rel] });
		}
		return out;
	}

	// Puts back what breaks a review's budget (core.overBudget): a reviewer that writes a lot is writing notes.
	async function enforceBudget(runId, changes) {
		const over = core.overBudget(changes);
		const out = [];
		for (const change of changes) {
			const reason = over[change.rel];
			if (!reason) {
				out.push(change);
				continue;
			}
			const restoreErr = await files.restore(processService, runId, change.rel);
			if (restoreErr) {
				log("restore " + change.rel + ": " + restoreErr);
				out.push(change);
				continue;
			}
			out.push({ rel: change.rel, kind: change.kind, status: "reverted", reasons: [reason] });
		}
		return out;
	}

	// Starts Evolve's agent in a new archived session and waits for its turn. source: { forkOf: id } forks a session,
	// { fresh: true } creates an empty one (the curator). holder.id gets the session's id as soon as it exists, so the
	// caller can archive it whatever happens. Returns { outcome: "done" | "timeout" | "cancelled" | "agent" | "model" |
	// "failed", text }.
	async function runOnAgent(source, title, marker, prompt, key, holder) {
		const [created, createErr] = source.forkOf
			? await request("POST", `/api/session/${enc(source.forkOf)}/fork`, {})
			: await request("POST", "/api/session", {});
		if (createErr || !core.isTable(created) || typeof created.id !== "string") {
			log("session: " + String(createErr));
			return { outcome: "failed", text: "" };
		}
		const id = created.id;
		holder.id = id;
		reviewers[id] = true;
		setState(core.addReviewer(getState(), id));
		// A fork inherits the parent's metadata (a side chat's key would make it look like one): clear it.
		const metadata = {};
		if (core.isTable(created.metadata)) for (const k of Object.keys(created.metadata)) metadata[k] = null;
		metadata.evolve = { reviewer: true, ...marker, created: Date.now() };
		const [, patchErr] = await request("PATCH", `/api/session/${enc(id)}`, { title, metadata, archived: true });
		if (patchErr) {
			log("patch: " + patchErr);
			await request("PATCH", `/api/session/${enc(id)}`, { title, metadata: { evolve: metadata.evolve }, archived: true });
		}
		// Required: on any other agent the reviewer could touch the project, run commands or reach MCP servers.
		const [, switchErr] = await request("POST", `/api/session/${enc(id)}/agent`, { agent: AGENT });
		if (switchErr) {
			log("agent switch: " + switchErr);
			return { outcome: "agent", text: "" };
		}
		const chosen = settings().model;
		if (chosen) {
			const [, modelErr] = await request("POST", `/api/session/${enc(id)}/model`, { model: { id: chosen.modelId, providerID: chosen.providerId } });
			// Never fall back to another (possibly paid) model behind the user's back.
			if (modelErr) {
				log("model " + chosen.providerId + "/" + chosen.modelId + ": " + modelErr);
				return { outcome: "model", text: "" };
			}
		}
		const [after, anchorErr] = await newestId(id);
		if (anchorErr) {
			log("anchor: " + anchorErr);
			return { outcome: "failed", text: "" };
		}
		const [, promptErr] = await request("POST", `/api/session/${enc(id)}/prompt`, { text: prompt });
		if (promptErr) {
			log("prompt: " + promptErr);
			return { outcome: "failed", text: "" };
		}
		const [text, waitErr] = await waitForTurn(id, key, after);
		return waitErr ? { outcome: waitErr, text: "" } : { outcome: "done", text: String(text ?? "").trim() };
	}

	// The edits a reviewer session tried and could not make (permission refused or the tool failed).
	function refusedOf(holder) {
		const rec = holder.id ? reviewerRecs[holder.id] : undefined;
		if (holder.id) delete reviewerRecs[holder.id];
		return rec && Array.isArray(rec.refused) ? rec.refused : [];
	}

	async function archiveSession(holder, key) {
		if (!holder.id || disposed || serverKey() !== key) return;
		// The server unarchives a session on a prompt: put it back out of the list.
		const [, archiveErr] = await request("PATCH", `/api/session/${enc(holder.id)}`, { archived: true });
		if (archiveErr) log("archive: " + archiveErr);
	}

	// reason: "manual" or a core.due reason.
	async function review(sessionId, reason) {
		const manual = reason === "manual";
		if (disposed) return;
		if (active !== undefined) {
			if (manual) toast.Info(t("toast.busy"));
			return;
		}
		const skip = skipReason(sessionId);
		if (skip !== undefined && (skip !== "bot" || !manual)) {
			if (manual) toast.Info(t("toast.skip." + skip));
			return;
		}
		if (typeof server.CanWrite === "function" && !server.CanWrite()) {
			if (manual) toast.Info(t("toast.readOnly"));
			return;
		}
		active = sessionId;
		changed.Fire();
		const key = serverKey();
		const busy = manual ? toast.Show({ title: t("toast.reviewing"), variant: "loading", persistent: true }) : undefined;
		const runId = core.newId("r");
		const holder = {};
		let outcome = "failed";
		let summary = "";
		let run;
		try {
			const agentErr = await ensureAgent();
			if (agentErr) {
				outcome = files.classify(agentErr) === "noConfig" ? "noConfig" : "failed";
				log("agent file: " + agentErr);
				return;
			}
			const info = sessions.Get(sessionId);
			const entry = getState().sessions[sessionId];
			const loaded = core.isTable(entry) && Array.isArray(entry.skills) ? entry.skills : [];
			const [snapErr, before] = await files.snapshot(processService, runId);
			if (snapErr) {
				log("snapshot: " + snapErr);
				return;
			}
			const parentTitle = info && typeof info.title === "string" && info.title !== "" ? info.title : t("session.untitled");
			const project = info && typeof info.directory === "string" ? info.directory.split(/[\\/]/).filter(Boolean).pop() : "";
			const prompt = core.reviewPrompt({
				reason,
				loaded,
				skillsDir: paths.skills,
				locked: settings().locked,
				project,
				failures: core.failureLines(entry),
				undone: core.undoneLines(getState()),
				language: t("review.language"),
			});
			const title = t("session.reviewTitle", { title: parentTitle.slice(0, 60) });
			const result = await runOnAgent({ forkOf: sessionId }, title, { parent: sessionId }, prompt, key, holder);
			// Whatever the reviewer managed to write before a timeout is still checked below.
			outcome = result.outcome;
			if (outcome === "agent" || outcome === "model" || outcome === "failed" && !holder.id) return;
			summary = result.text.slice(0, 1200);
			const [hashErr, afterHashes] = await files.hashes(processService);
			if (hashErr) {
				log("hashes: " + hashErr);
				return;
			}
			const changes = await enforceBudget(runId, await settle(runId, before, afterHashes));
			if (changes.length === 0) {
				setState(core.countReview(getState()));
				await files.drop(processService, [runId]);
				if (outcome === "done") outcome = "nothing";
				return;
			}
			setState(core.noteReview(getState(), changes));
			run = {
				id: runId,
				at: Date.now(),
				sessionId,
				sessionTitle: parentTitle.slice(0, 80),
				reason,
				summary: /^nothing to save\.?$/i.test(summary) ? "" : summary,
				changes,
			};
			const refused = refusedOf(holder);
			if (refused.length > 0) run.refused = refused;
			const added = core.addRun(getState(), run);
			setState(added.state);
			if (added.dropped.length > 0) await files.drop(processService, added.dropped);
			if (outcome === "done") outcome = "changed";
		} catch (e) {
			log("review: " + String(e));
			outcome = "failed";
		} finally {
			setState(core.markReviewed(getState(), sessionId, Date.now()));
			active = undefined;
			if (busy) busy.Dismiss();
			// A review that stopped early or kept nothing has no use for its copy.
			if (!run) await files.drop(processService, [runId]);
			await archiveSession(holder, key);
			changed.Fire();
			if (!disposed && run) flashLearned(run);
			if (!disposed) report(outcome, run, manual, summary);
		}
	}

	// --- The curator -----------------------------------------------------------------------------------------------

	const CURATOR = "curator";
	// The last inventory of the skills folder, for the panel: [{ name, description, files, bytes }] or undefined.
	let library;
	let libraryLoading = false;
	function loadLibrary() {
		if (libraryLoading) return;
		libraryLoading = true;
		task.spawn(async () => {
			const [err, rows] = await files.inventory(processService);
			libraryLoading = false;
			if (err) log("inventory: " + err);
			else library = rows;
			changed.Fire();
		});
	}

	// manual: from the panel or the palette (runs the model pass even if nothing changed since the last one).
	async function curate(manual) {
		if (disposed) return;
		if (active !== undefined) {
			if (manual) toast.Info(t("toast.busy"));
			return;
		}
		if (typeof server.CanWrite === "function" && !server.CanWrite()) {
			if (manual) toast.Info(t("toast.readOnly"));
			return;
		}
		active = CURATOR;
		changed.Fire();
		const key = serverKey();
		const busy = manual ? toast.Show({ title: t("toast.curating"), variant: "loading", persistent: true }) : undefined;
		const runId = core.newId("c");
		const holder = {};
		let outcome = "failed";
		let summary = "";
		let run;
		let modelPassFailed = false;
		try {
			const agentErr = await ensureAgent();
			if (agentErr) {
				outcome = files.classify(agentErr) === "noConfig" ? "noConfig" : "failed";
				log("agent file: " + agentErr);
				return;
			}
			const [invErr, inventory] = await files.inventory(processService);
			if (invErr) {
				log("inventory: " + invErr);
				return;
			}
			library = inventory;
			const now = Date.now();
			const stale = core.staleness(getState(), settings(), inventory, now);
			setState(stale.state);
			const changes = [];
			const stamp = () => String(Date.now()).slice(-12);
			// The model pass: only when Evolve changed the library since the last one, or on demand.
			const modelPass = inventory.length >= 2 && (manual || getState().curator.dirty);
			outcome = "nothing";
			if (modelPass) {
				const [snapErr, before] = await files.snapshot(processService, runId);
				if (snapErr) {
					log("snapshot: " + snapErr);
					modelPassFailed = true;
				} else {
					const prompt = core.curatorPrompt({
						skillsDir: paths.skills,
						inventory: core.inventoryLines(getState(), settings(), inventory, now),
						undone: core.undoneLines(getState()),
						language: t("review.language"),
					});
					const result = await runOnAgent({ fresh: true }, t("session.curatorTitle"), { curator: true }, prompt, key, holder);
					summary = result.text.replace(/```(?:json)?[\s\S]*?```/g, "").trim().slice(0, 1200);
					if (result.outcome === "done" || result.outcome === "timeout") {
						const [hashErr, afterHashes] = await files.hashes(processService);
						if (hashErr) {
							log("hashes: " + hashErr);
							modelPassFailed = true;
						} else {
							changes.push(...(await settle(runId, before, afterHashes)));
							const names = [...new Set(Object.keys(afterHashes).map((rel) => core.skillOf(rel)).filter(Boolean))];
							const touched = [...new Set(changes.filter((c) => c.status === "kept").map((c) => core.skillOf(c.rel)))];
							for (const c of core.parseConsolidations(result.text)) {
								const why = core.checkConsolidation(getState(), settings(), c, names, touched);
								if (why !== "") {
									log("consolidation " + c.from + " -> " + c.into + " not applied: " + why);
									continue;
								}
								const [archErr, archive] = await files.archive(processService, c.from, stamp());
								if (archErr) log("archive " + c.from + ": " + archErr);
								else changes.push({ rel: c.from + "/", kind: "archived", status: "kept", archive, into: c.into, why: c.reason });
							}
						}
						if (result.outcome === "timeout") outcome = "timeout";
					} else {
						outcome = result.outcome;
						modelPassFailed = true;
					}
				}
			}
			// Unused skills the curator may archive (never one just absorbed above).
			for (const name of stale.archive) {
				if (changes.some((c) => c.kind === "archived" && c.rel === name + "/")) continue;
				const [archErr, archive] = await files.archive(processService, name, stamp());
				if (archErr) log("archive " + name + ": " + archErr);
				else changes.push({ rel: name + "/", kind: "archived", status: "kept", archive, unused: true });
			}
			let next = core.markCurated(getState(), Date.now());
			if (modelPassFailed) next = { ...next, curator: { ...next.curator, dirty: true } };
			setState(next);
			if (changes.length === 0) {
				await files.drop(processService, [runId]);
				return;
			}
			run = { id: runId, at: Date.now(), sessionId: "", sessionTitle: "", reason: "curator", summary, changes };
			const refused = refusedOf(holder);
			if (refused.length > 0) run.refused = refused;
			const added = core.addRun(getState(), run);
			setState(added.state);
			if (added.dropped.length > 0) await files.drop(processService, added.dropped);
			if (outcome === "nothing") outcome = "changed";
			const [, rows] = await files.inventory(processService);
			if (rows) library = rows;
		} catch (e) {
			log("curator: " + String(e));
			outcome = "failed";
		} finally {
			active = undefined;
			if (busy) busy.Dismiss();
			if (!run) await files.drop(processService, [runId]);
			await archiveSession(holder, key);
			changed.Fire();
			if (!disposed && run) flashLearned(run);
			if (!disposed) reportCurator(outcome, run, manual, summary);
		}
	}

	function reportCurator(outcome, run, manual, summary) {
		if (run) {
			const archived = run.changes.filter((c) => c.kind === "archived" && c.status === "kept");
			const merged = archived.filter((c) => c.into).length;
			const edited = [...new Set(run.changes.filter((c) => c.kind !== "archived" && c.status === "kept").map((c) => core.skillOf(c.rel)))];
			toast.Show({
				title: t("toast.curated", { merged, archived: archived.length - merged, edited: edited.length }),
				description: archived.map((c) => c.rel.replace(/\/$/, "") + (c.into ? " → " + c.into : "")).join(", ") || edited.join(", "),
				variant: "success",
				icon: "evolve-learned",
				duration: 8,
				actions: [{ label: t("action.see"), run: () => openPanel() }],
			});
			return;
		}
		if (outcome === "agent") toast.Show({ title: t("toast.agentFailed"), description: t("toast.agentFailed.body"), variant: "error" });
		else if (outcome === "model") toast.Show({ title: t("toast.modelFailed"), description: t("toast.modelFailed.body"), variant: "error" });
		else if (outcome === "noConfig") toast.Show({ title: t("toast.noConfig"), variant: "error" });
		else if (!manual) return;
		else if (outcome === "nothing") toast.Info(t("toast.curatedNothing"), summary ? summary.slice(0, 300) : undefined);
		else if (outcome === "timeout") toast.Show({ title: t("toast.timeout"), variant: "error" });
		else toast.Show({ title: t("toast.failed"), variant: "error" });
	}

	function report(outcome, run, manual, summary) {
		if (run) {
			const kept = run.changes.filter((c) => c.status === "kept");
			const reverted = run.changes.filter((c) => c.status === "reverted");
			const names = [...new Set(kept.map((c) => core.skillOf(c.rel)))];
			if (kept.length > 0) {
				toast.Show({
					title: t("toast.improved", { count: names.length }),
					description: names.join(", ") + (reverted.length > 0 ? " · " + t("toast.reverted", { count: reverted.length }) : ""),
					variant: "success",
					icon: "evolve-learned",
					duration: 8,
					actions: [{ label: t("action.see"), run: () => openPanel() }],
				});
			} else {
				toast.Show({ title: t("toast.allReverted", { count: reverted.length }), variant: "default", actions: [{ label: t("action.see"), run: () => openPanel() }] });
			}
			return;
		}
		if (outcome === "agent") toast.Show({ title: t("toast.agentFailed"), description: t("toast.agentFailed.body"), variant: "error" });
		else if (outcome === "model") toast.Show({ title: t("toast.modelFailed"), description: t("toast.modelFailed.body"), variant: "error" });
		else if (outcome === "noConfig") toast.Show({ title: t("toast.noConfig"), variant: "error" });
		else if (!manual) return;
		else if (outcome === "nothing") toast.Info(t("toast.nothing"), summary && !/^nothing to save/i.test(summary) ? summary.slice(0, 300) : undefined);
		else if (outcome === "timeout") toast.Show({ title: t("toast.timeout"), variant: "error" });
		else if (outcome === "failed") toast.Show({ title: t("toast.failed"), variant: "error" });
	}

	// --- Undo and lock ---------------------------------------------------------------------------------------------

	const working = {};
	async function undo(runId, rel, force) {
		const key = runId + "|" + rel;
		if (working[key] || !core.canUndo(getState(), runId, rel)) return;
		working[key] = true;
		changed.Fire();
		try {
			if (!force) {
				const run = getState().ledger.find((r) => r.id === runId);
				const change = run ? run.changes.find((c) => c.rel === rel) : undefined;
				const [, now] = await files.hashes(processService);
				if (change && typeof change.hash === "string" && now && now[rel] !== change.hash) {
					toast.Show({
						title: t("toast.undoChanged"),
						description: rel,
						variant: "default",
						persistent: true,
						actions: [
							{ label: t("action.undoAnyway"), run: () => task.spawn(async () => { await undo(runId, rel, true); }) },
							{ label: t("action.cancel"), variant: "secondary", run: () => {} },
						],
					});
					return;
				}
			}
			const target = (getState().ledger.find((r) => r.id === runId) ?? { changes: [] }).changes.find((c) => c.rel === rel);
			const err = target && target.kind === "archived" ? await files.unarchive(processService, target.archive) : await files.restore(processService, runId, rel);
			if (err && files.classify(err) === "exists") {
				toast.Show({ title: t("toast.restoreExists"), description: rel.replace(/\/$/, ""), variant: "error" });
				return;
			}
			if (target && target.kind === "archived" && !err) library = undefined;
			if (err) {
				toast.Show({ title: t("toast.undoFailed"), description: String(err).slice(0, 200), variant: "error" });
				return;
			}
			setState(core.setChangeStatus(getState(), runId, rel, "undone"));
			delete diffs[key];
		} finally {
			delete working[key];
			changed.Fire();
		}
	}

	function setLocked(name, on) {
		const locked = settings().locked.filter((n) => n !== name);
		if (on) locked.push(name);
		setPref("locked", locked);
	}

	// --- Panel -----------------------------------------------------------------------------------------------------

	// Diffs loaded on demand: key "<run>|<rel>" -> { lines, error } (undefined while loading).
	const diffs = {};
	const open = {};
	function loadDiff(runId, rel) {
		const key = runId + "|" + rel;
		if (key in diffs) return;
		diffs[key] = undefined;
		task.spawn(async () => {
			const [err, pair] = await files.read(processService, runId, rel);
			const before = pair ? core.fromBase64(pair.before ?? "") : undefined;
			const after = pair ? core.fromBase64(pair.after ?? "") : undefined;
			diffs[key] = err || before === undefined || after === undefined ? { error: true } : { lines: core.lineDiff(before, after, 2) };
			changed.Fire();
		});
	}

	function routedSessionId() {
		const routed = sessions.Routed();
		return routed ? routed.id : undefined;
	}

	// --- Composer pill ---------------------------------------------------------------------------------------------

	// For 12 seconds after a run keeps something, the pill says "Evolved +N" (N skills improved).
	const FLASH_SECONDS = 12;
	let learnedFlash = { until: 0, count: 0 };
	function flashLearned(run) {
		const count = new Set(run.changes.filter((c) => c.status === "kept" && c.kind !== "archived").map((c) => core.skillOf(c.rel))).size
			+ run.changes.filter((c) => c.status === "kept" && c.kind === "archived").length;
		if (count === 0) return;
		const now = Date.now();
		learnedFlash = { until: now + FLASH_SECONDS * 1000, count: (now < learnedFlash.until ? learnedFlash.count : 0) + count };
		changed.Fire();
		task.spawn(async () => {
			await task.wait(FLASH_SECONDS + 0.2);
			if (!disposed && Date.now() >= learnedFlash.until) changed.Fire();
		});
	}

	// Shown only while Evolve works (a review of this session, or the curator) and briefly after it learned
	// something; hidden at rest, so the composer stays quiet. Always with a label, so the host never draws an empty
	// capsule. No renderMenu: with one the host shows its own popover and run never fires.
	function pillView(props) {
		const _ = stateValue.Version() + changed.Version();
		const sessionId = props && typeof props.sessionId === "string" ? props.sessionId : undefined;
		if (sessionId !== undefined && isReviewer(sessionId)) return undefined;
		if (Date.now() < learnedFlash.until) {
			return { icon: "evolve-learned", label: t("pill.evolved", { count: learnedFlash.count }), title: t("pill.evolved.title", { count: learnedFlash.count }), tone: "success" };
		}
		if (active === CURATOR) return { icon: "evolve-working", label: t("pill.evolving"), title: t("pill.curating"), tone: "accent" };
		if (active !== undefined && active === sessionId) return { icon: "evolve-working", label: t("pill.evolving"), title: t("pill.reviewing"), tone: "accent" };
		return undefined;
	}

	function openPanel() {
		const sessionId = routedSessionId();
		if (layout && typeof layout.OpenPanel === "function") {
			if (sessionId) layout.OpenPanel(PANEL, { sessionId });
			else layout.OpenPanel(PANEL);
		}
	}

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
		return ui.col({ key: key + "-diff", gap: 0, fill: "surface-2", radius: 6, pad: 8 }, rows);
	}

	// The skill a ledger change belongs to: "name/" for an archived skill, else its path's first folder.
	const skillName = (change) => (change.kind === "archived" ? change.rel.replace(/\/$/, "") : core.skillOf(change.rel));

	function smallButton(key, icon, label, disabled, onPress) {
		return ui.iconButton({ key, icon, variant: "ghost-muted", size: "small", shrink: false, disabled, label, help: label, onPress });
	}

	// One file or archived skill of an opened run: what happened, its diff and its undo.
	function changeRow(state, run, change) {
		const key = run.id + "|" + change.rel;
		const kept = change.status === "kept";
		const archived = change.kind === "archived";
		const isOpen = open[key] === true;
		let what;
		if (archived) what = !kept ? t("change.restored") : change.into ? t("change.archivedInto", { into: change.into }) : t("change.archivedUnused", { days: core.ARCHIVE_DAYS });
		else if (kept) what = (change.kind === "added" ? t("change.added") : t("change.changed")) + (typeof change.added === "number" ? " +" + change.added + " −" + change.removed : "");
		else if (change.status === "undone") what = t("change.undone");
		else what = t("change.reverted") + (change.reasons ? ": " + change.reasons.map((r) => t("reason." + r)).join(", ") : "");
		const row = [
			ui.icon(archived ? "archive" : kept ? "check-small" : change.status === "undone" ? "outline-undo" : "shield", {
				key: key + "-icon",
				color: kept && !archived ? "status-success" : "icon-weak",
				shrink: false,
			}),
			ui.col({ key: key + "-text", grow: 1, shrink: true, minW: 0, gap: 2 }, [
				ui.text(archived ? skillName(change) : change.rel, { size: 12, mono: true, color: kept ? "text-base" : "text-weak", wrap: true }),
				ui.text(what, { size: 11, color: "text-weak", wrap: true }),
			]),
		];
		if (kept && !archived) {
			row.push(smallButton(key + "-diff-btn", isOpen ? "outline-eye-slash" : "outline-eye", t("action.diff"), false, () => {
				open[key] = !isOpen;
				if (!isOpen) loadDiff(run.id, change.rel);
				changed.Fire();
			}));
		}
		if (kept) {
			const can = core.canUndo(state, run.id, change.rel);
			row.push(smallButton(key + "-undo", "outline-undo", archived ? t("action.restore") : can ? t("action.undo") : t("action.undoLater"), working[key] === true || !can, () => {
				task.spawn(async () => {
					await undo(run.id, change.rel, archived);
				});
			}));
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

	// A run, closed by default: which skills, one line on what the agent learned, and when. Opened: the full summary,
	// each file with its diff and undo, and what the reviewer was not allowed to do.
	function runCard(state, run) {
		const key = "run-" + run.id;
		const isOpen = open[key] === true;
		const kept = run.changes.filter((c) => c.status === "kept");
		const muted = kept.length === 0;
		// A curator pass is named by the skills that received content; what it absorbed shows under Details.
		const named = kept.filter((c) => c.kind !== "archived");
		const skills = [...new Set((named.length > 0 ? named : kept.length > 0 ? kept : run.changes).map(skillName).filter(Boolean))];
		const curator = run.reason === "curator";
		const merged = kept.filter((c) => c.kind === "archived" && c.into);
		let line = core.headline(run);
		if (curator && merged.length > 0 && line === "") line = merged.map((c) => skillName(c) + " → " + c.into).join(", ");
		if (muted) line = run.changes.every((c) => c.status === "undone") ? t("panel.runUndone") : t("panel.runBlocked");
		else if (line === "") line = t("panel.runChanged", { count: kept.length });
		const refused = Array.isArray(run.refused) ? run.refused : [];
		const meta = t("reasonLabel." + run.reason) + (run.sessionTitle ? " · " + run.sessionTitle : "") + (refused.length > 0 ? " · " + t("panel.notApplied", { count: refused.length }) : "");
		const children = [
			ui.row({ key: key + "-head", gap: 8, align: "center" }, [
				ui.icon(curator ? "archive" : muted ? "shield" : "graduation-cap", { color: muted ? "icon-weak" : "icon-base", shrink: false }),
				ui.text(skills.join(" · ") || t("reasonLabel." + run.reason), { size: 13, weight: "medium", color: muted ? "text-weak" : "text-strong", grow: 1, shrink: true, minW: 0, wrap: true }),
				ui.text(ago(run.at), { size: 11, color: "text-weak", shrink: false }),
			]),
			ui.text(line, { key: key + "-line", size: 12, color: muted ? "text-weak" : "text-base", wrap: true }),
			ui.row({ key: key + "-foot", gap: 8, align: "center" }, [
				ui.text(meta, { size: 11, color: refused.length > 0 ? "text-base" : "text-weak", grow: 1, shrink: true, minW: 0, wrap: true }),
				ui.button({
					key: key + "-toggle",
					icon: isOpen ? "outline-chevron-down" : "outline-chevron-right",
					text: isOpen ? t("panel.hide") : t("panel.details"),
					variant: "ghost-muted",
					size: "small",
					shrink: false,
					onPress: () => {
						open[key] = !isOpen;
						changed.Fire();
					},
				}),
			]),
		];
		if (isOpen) {
			if (run.summary && run.summary.trim() !== line) children.push(ui.text(run.summary, { key: key + "-summary", size: 12, color: "text-weak", wrap: true }));
			for (const change of run.changes) children.push(changeRow(state, run, change));
			refused.forEach((item, i) => children.push(refusedRow(run, item, i)));
		}
		return card(key, children, muted);
	}

	function statusLine(state, sessionId) {
		const p = settings();
		if (active === CURATOR) return t("panel.curating");
		if (active !== undefined) return t(active === sessionId ? "panel.reviewingThis" : "panel.reviewingOther");
		if (!p.auto) return t("panel.autoOff");
		if (!sessionId) return t("panel.noSession");
		const entry = state.sessions[sessionId];
		const tools = core.isTable(entry) ? entry.tools ?? 0 : 0;
		return p.threshold > 0 ? t("panel.autoOn", { count: tools, threshold: p.threshold }) : t("panel.autoOnEvidence");
	}

	// One quiet line at the bottom: how big the library is, when it was last tidied, what nobody uses, and Curate.
	function libraryRow(state) {
		if (library === undefined) loadLibrary();
		const p = settings();
		const rows = library ?? [];
		const stale = library ? core.staleness(state, p, rows, Date.now()).stale : [];
		const last = state.curator.last ?? 0;
		let text = library ? t("panel.skills", { count: rows.length }) : t("panel.loading");
		text += " · " + (!p.curator ? t("panel.curatorOff") : last > 0 ? t("panel.curatedAgo", { time: ago(last) }) : t("panel.neverCurated"));
		if (stale.length > 0) text += " · " + t("panel.unused", { count: stale.length, names: stale.slice(0, 3).join(", ") + (stale.length > 3 ? "…" : "") });
		return ui.row({ key: "library", gap: 8, align: "center" }, [
			ui.icon("archive", { color: "icon-weak", shrink: false }),
			ui.text(text, { size: 11, color: "text-weak", grow: 1, shrink: true, minW: 0, wrap: true }),
			ui.button({
				key: "curate-now",
				text: t("panel.curateNow"),
				variant: "ghost-muted",
				size: "small",
				shrink: false,
				disabled: active !== undefined,
				onPress: () => {
					task.spawn(async () => {
						await curate(true);
					});
				},
			}),
		]);
	}

	function renderPanel(view, props) {
		const state = getState();
		const version = stateValue.Version() + prefsValue.Version() + changed.Version();
		const sessionId = (props && props.sessionId) || routedSessionId();
		return view.Memo("panel-" + (sessionId ?? ""), version, () => {
			const header = [
				ui.icon(active !== undefined ? "evolve-working" : "graduation-cap", { color: "icon-weak", shrink: false }),
				ui.text(t("panel.title"), { size: 15, weight: "semibold", color: "text-strong", grow: 1, shrink: true, minW: 0 }),
				smallButton("review-now", "refresh", t("panel.review"), active !== undefined || !sessionId, () => {
					if (sessionId) task.spawn(async () => {
						await review(sessionId, "manual");
					});
				}),
			];
			if (layout && typeof layout.OpenSettings === "function") {
				header.push(smallButton("open-settings", "settings-gear", t("panel.settings"), false, () => layout.OpenSettings("evolve")));
			}
			const children = [
				ui.row({ key: "header", gap: 8, align: "center" }, header),
				ui.text(statusLine(state, sessionId), { key: "status", size: 12, color: "text-weak", wrap: true }),
			];
			if (state.ledger.length === 0) {
				children.push(card("empty", [
					ui.text(t("panel.emptyTitle"), { size: 13, weight: "medium", color: "text-strong", wrap: true }),
					ui.text(t("panel.emptyBody"), { size: 12, color: "text-weak", wrap: true }),
				]));
			} else {
				children.push(ui.text(t("panel.learned"), { key: "learned", size: 12, weight: "medium", color: "text-strong" }));
				for (const run of state.ledger) children.push(runCard(state, run));
			}
			children.push(libraryRow(state));
			return ui.col({ key: "evolve-panel", w: "full", gap: 10, pad: 12 }, children);
		});
	}

	// --- Settings --------------------------------------------------------------------------------------------------

	let catalogRows;
	if (modelsService != null && modelsService.Changed != null && typeof modelsService.Changed.Connect === "function") {
		modelsService.Changed.Connect(() => {
			catalogRows = undefined;
			changed.Fire();
		});
	}
	function modelRows() {
		if (catalogRows === undefined) {
			let list = [];
			try {
				list = modelsService != null && typeof modelsService.List === "function" ? Array.from(modelsService.List() ?? []) : [];
			} catch (e) {
				log("model catalog: " + String(e));
			}
			catalogRows = list.filter((e) => core.isTable(e) && typeof e.providerId === "string" && typeof e.modelId === "string");
		}
		return catalogRows;
	}

	function renderSettings(view) {
		const _ = prefsValue.Version() + changed.Version();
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
						ui.button({ key: "unlock-" + name, text: t("action.unlockShort"), variant: "ghost-muted", size: "small", onPress: () => setLocked(name, false) }),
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
			await review(sessionId, "manual");
		},
	});

	ctx.AddCommand({
		id: "curate",
		title: t("command.curate"),
		description: t("command.curate.description"),
		keywords: "evolve curator curate merge archive skills library curar fusionar archivar biblioteca",
		section: "session",
		run: async () => {
			await curate(true);
		},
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
			opened: (sessionId) => layout != null && typeof layout.PanelState === "function" && layout.PanelState(PANEL, sessionId) !== "closed",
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

	i18n.Changed.Connect(() => changed.Fire());
});
