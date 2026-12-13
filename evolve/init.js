// Evolve: a self-improvement loop in the style of Hermes Agent (Nous Research) for OpenCode Rune agents. A review
// forks a session, asks the fork (a self-contained prompt, no tools) for at most a few user-stated facts and one
// reusable procedure, validates the answer and queues it. Nothing is written until the user approves it in the chip's
// popover: then a skill becomes <config>/skills/evo-*/SKILL.md and facts go into a managed block of the global
// AGENTS.md, or of the project's own AGENTS.md when they only hold there. Works without gptui; it only uses host
// services.
//
// Patterns: sidechat/init.js (fork, prompt, session events), bots (memory facts from the user's own words, SKILL.md
// over Process, Store normalization), go-usage (session.header chip and a hand-drawn popover card).

const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");
const model = require("./model");
const files = require("./files");

// How long a reviewer fork may run before it is interrupted and its answer dropped.
const REVIEW_TIMEOUT = 180;
// How often the fork is read while waiting, in case the event stream does not carry it.
const POLL_SECONDS = 2;

const isTable = (x) => typeof x === "object" && x !== null;

const DONE = {
	"session.execution.succeeded": true,
	"session.execution.failed": true,
	"session.execution.interrupted": true,
	"session.idle": true,
};

module.exports = plugin.defineWindow((ctx) => {
	const i18n = ctx.GetService("I18n");
	const server = ctx.GetService("Server");
	const servers = ctx.GetService("Servers");
	const sessions = ctx.GetService("Sessions");
	const store = ctx.GetService("Store");
	const toast = ctx.GetService("Toast");
	const popover = ctx.GetService("Popover");
	const processService = ctx.GetService("Process");
	// The model catalog (Models:List never yields, docs/api.md). Optional: without it a review runs on the session's
	// model as before.
	let modelsService;
	try {
		modelsService = ctx.GetService("Models");
	} catch (e) {
		modelsService = undefined;
	}

	try {
		const app = ctx.GetService("App");
		files.setPlatform(app != null ? app.Platform : undefined);
	} catch (e) {
		// No App service: the PowerShell probe decides.
	}

	function t(key, args) {
		return i18n.T(key, args);
	}

	function log(message) {
		try {
			const con = ctx.GetService("Console");
			if (con != null && typeof con.Warn === "function") {
				con.Warn("evolve: " + message);
			}
		} catch (e) {
			// No Console service.
		}
	}

	// The whole state is one JSON string: Store lists come back as data objects (see getBots in Bots).
	const stateValue = store.Value("evolve", "");
	const prefs = store.Value("prefs", { ...model.DEFAULT_PREFS });
	const changed = ctx.CreateSignal();
	let disposed = false;
	ctx.Disposing.Connect(() => {
		disposed = true;
	});

	let cache = { raw: undefined, value: model.emptyState() };
	// A stored value loadState could not read: it is copied to its own Store key before the first save replaces it,
	// since that save would otherwise wipe every memory and skill for good.
	let unreadable;
	const BACKUP_KEY = "evolve.corrupt-backup";
	function getState() {
		const raw = stateValue.Get();
		if (cache.raw !== raw) {
			cache = { raw, value: model.loadState(raw) };
			unreadable = model.isUnreadableState(raw) ? raw : undefined;
		}
		return cache.value;
	}
	// Returns the Store key holding the copy, or undefined when it could not be written. An older backup is never
	// replaced: a later one goes to a key with the time in it.
	function backupUnreadable(raw) {
		try {
			const text = typeof raw === "string" ? raw : JSON.stringify(raw);
			const first = store.Value(BACKUP_KEY, "");
			const old = first.Get();
			if (old === "" || old === undefined || old === null || old === text) {
				first.Set(text);
				return BACKUP_KEY;
			}
			const key = BACKUP_KEY + "." + Date.now();
			store.Value(key, "").Set(text);
			return key;
		} catch (e) {
			log("backup of the unreadable state failed: " + String(e));
			return undefined;
		}
	}
	function setState(next) {
		let value = next;
		if (unreadable !== undefined && stateValue.Get() === unreadable) {
			const key = backupUnreadable(unreadable);
			if (key === undefined) {
				// Without a copy the old value is not replaced: Evolve keeps working in memory for this window.
				cache = { raw: cache.raw, value: next };
				changed.Fire();
				return;
			}
			log("the stored state could not be read; it was copied to the Store key " + key + " and Evolve starts empty");
			unreadable = undefined;
			value = model.addNotice(next, { key: "notice.stateCorrupt", args: { key }, at: Date.now() });
		}
		const raw = model.saveState(value);
		cache = { raw, value };
		stateValue.Set(raw);
		changed.Fire();
	}
	// Back up and say so at once, instead of waiting for the first change.
	if (model.isUnreadableState(stateValue.Get())) {
		setState(getState());
	}

	// Every value from Settings › Evolve, normalized (unknown or missing values fall back to the defaults).
	function settings() {
		return model.prefs(prefs.Get());
	}

	function autoReview() {
		return settings().autoReview;
	}

	function approvalMode() {
		return settings().approval;
	}

	function setPref(key, value) {
		const current = prefs.Get();
		prefs.Set({ ...(isTable(current) ? current : {}), [key]: value });
	}

	function serverKey() {
		return servers.Current() ?? "local";
	}

	// Every model of the host's catalog, or [] when there is no catalog.
	function catalog() {
		try {
			return modelsService != null && typeof modelsService.List === "function" ? model.toList(modelsService.List()) : [];
		} catch (e) {
			log("model catalog: " + String(e));
			return [];
		}
	}

	function enc(text) {
		return server.EncodeUri(text);
	}

	// Returns [payload, undefined] or [undefined, reason].
	async function request(method, path, body) {
		const response = await server.RequestAsync(method, path, body);
		if (!response.ok) {
			let reason = response.error;
			if (!reason) {
				reason = `${response.status} ${String(response.text ?? "").slice(0, 200)}`;
			}
			return [undefined, reason];
		}
		return [model.object(response.json), undefined];
	}

	// Reviewer forks: in memory for this window, and in the state so a reload still ignores their events.
	const reviewers = {};
	function isReviewer(id) {
		if (reviewers[id] === true || getState().reviewers.includes(id)) {
			return true;
		}
		// The fork's own metadata outlives the remembered id list.
		const info = sessions.Get(id);
		const meta = info && isTable(info.metadata) ? info.metadata : undefined;
		return meta !== undefined && isTable(meta.evolve) && meta.evolve.reviewer === true;
	}

	// Sessions whose review is running (one at a time per session).
	const running = {};

	// Reviewer forks left behind on a server the user switched away from mid-review: requests only reach the active
	// server, so they are stopped and archived the next time that server is active and a review starts.
	const orphans = {};
	async function cleanOrphans(key) {
		const list = orphans[key];
		if (!list || list.length === 0) return;
		delete orphans[key];
		const failed = [];
		for (const forkId of list) {
			await request("POST", `/api/session/${enc(forkId)}/interrupt`);
			const [, err] = await request("PATCH", `/api/session/${enc(forkId)}`, { archived: true });
			if (err) {
				log("archive orphan: " + err);
				failed.push(forkId); // tried again at the next review on this server
			}
		}
		if (failed.length > 0) orphans[key] = (orphans[key] ?? []).concat(failed);
	}

	// Reviews --------------------------------------------------------------------------------------------------------

	// The newest message id of a session ("" when it has none): replies must be newer than it.
	async function newestId(sessionId) {
		const [list, err] = await request("GET", `/api/session/${enc(sessionId)}/message?limit=1&order=desc`);
		if (err) {
			return [undefined, err];
		}
		const newest = model.items(list)[0];
		return [isTable(newest) && typeof newest.id === "string" ? newest.id : "", undefined];
	}

	// Polls the fork until the reviewer's own turn is over. Returns [text, undefined] or [undefined, reason].
	async function waitForTurn(forkId, key, after) {
		const deadline = Date.now() + REVIEW_TIMEOUT * 1000;
		while (!disposed && Date.now() < deadline) {
			await task.wait(POLL_SECONDS);
			if (disposed || serverKey() !== key) {
				return [undefined, "cancelled"];
			}
			const [list, err] = await request("GET", `/api/session/${enc(forkId)}/message?limit=10&order=desc`);
			if (err) {
				continue;
			}
			const reply = model.reviewerReply(model.items(list), after);
			if (reply.state === "done") {
				return [reply.text, undefined];
			}
			if (reply.state === "failed") {
				log("reviewer turn failed: " + reply.error);
				return [undefined, "failed"];
			}
		}
		if (!disposed && serverKey() === key) {
			await request("POST", `/api/session/${enc(forkId)}/interrupt`);
		}
		return [undefined, "timeout"];
	}

	// Puts the fork on the first candidate model that the server accepts and sends it the prompt. A candidate whose
	// /model call or prompt fails is skipped for the next; { session: true } (always last) keeps the parent's model, so
	// the review is never skipped for want of a model. Returns the candidate used, or undefined when even that failed.
	async function promptOnModel(forkId, parent, text, candidates) {
		let switched = false;
		for (const candidate of candidates) {
			if (!candidate.session) {
				const [, modelErr] = await request("POST", `/api/session/${enc(forkId)}/model`, {
					model: { id: candidate.modelId, providerID: candidate.providerId },
				});
				if (modelErr) {
					log("model " + candidate.providerId + "/" + candidate.modelId + ": " + modelErr);
					continue;
				}
				switched = true;
			} else if (switched) {
				// An earlier candidate took the /model call but its prompt failed: put the parent's model back.
				if (!parent || !parent.providerId || !parent.modelId) {
					log("review stopped: original session model unavailable");
					return undefined;
				}
				const [, restoreErr] = await request("POST", `/api/session/${enc(forkId)}/model`, { model: { id: parent.modelId, providerID: parent.providerId } });
				if (restoreErr) {
					log("review stopped: could not restore original session model");
					return undefined;
				}
			}
			const [, promptErr] = await request("POST", `/api/session/${enc(forkId)}/prompt`, { text });
			if (!promptErr) return candidate;
			log("prompt" + (candidate.session ? "" : " on " + candidate.providerId + "/" + candidate.modelId) + ": " + promptErr);
		}
		return undefined;
	}

	// Logs the model a review used and tells the user when it is not the one they chose: a fallback replaced the
	// configured review model, or the review ran on the session's own model (which may spend a paid plan).
	function reportModel(used, chosen) {
		if (used.session) {
			log("review model: the session's model");
			if (chosen.reviewModel !== "session") noticeOnce("notice.reviewModelSession");
			return;
		}
		log("review model: " + used.providerId + "/" + used.modelId + " (" + used.source + ")");
		if (chosen.reviewModel !== null && chosen.reviewModel !== "session" && used.source !== "reviewModel") {
			noticeOnce("notice.reviewModelFallback", { model: used.name });
		}
	}

	// origin: "manual" (the palette command) or "auto" (Phase 1, after enough tool calls).
	async function review(sessionId, origin, tools) {
		const manual = origin === "manual";
		if (running[sessionId] || isReviewer(sessionId) || disposed) {
			if (manual && running[sessionId]) {
				toast.Info(t("toast.already"));
			}
			return;
		}
		if (typeof server.CanWrite === "function" && !server.CanWrite()) {
			if (manual) toast.Info(t("toast.readOnly"));
			return;
		}
		running[sessionId] = true;
		changed.Fire();
		const key = serverKey();
		const busy = manual ? toast.Show({ title: t("toast.reviewing"), variant: "loading", persistent: true }) : undefined;
		let outcome = "none";
		let learnedCount = 0;
		let reinforcedCount = 0;
		let progress;
		let forkId;
		try {
			await cleanOrphans(key);
			const [history, historyErr] = await request("GET", `/api/session/${enc(sessionId)}/message?limit=100&order=desc`);
			if (historyErr) {
				outcome = "failed";
				log("history: " + historyErr);
				return;
			}
			const userTexts = model.userTexts(model.items(history));
			const trace = model.toolTrace(model.items(history));
			// Evolve skills this session loaded (the same list the prompt marks [loaded]): date their last use, in case the
			// live skill event was missed (another window, a reload). Their use count is left alone.
			const loaded = trace.map((call) => call.skill).filter(Boolean);
			if (loaded.length > 0) setState(model.touchSkills(getState(), loaded, Date.now()));
			if (userTexts.length === 0) {
				outcome = "empty";
				return;
			}
			const info = sessions.Get(sessionId);
			// A project's memories go into its own AGENTS.md, which only exists on this machine for the local server.
			const prefsNow = settings();
			const project = prefsNow.projectMemories && key === "local" && info && typeof info.directory === "string"
				? await files.projectRoot(processService, info.directory)
				: "";
			const visible = model.visibleMemories(getState().memories, project);
			// What the user discarded or undid lately, in this project or everywhere: told to the reviewer and checked again
			// on its answer. With the guard off the list is still kept (so turning it back on works), just not used.
			const rejected = prefsNow.rejectedGuard ? model.activeRejected(getState().rejected, Date.now(), project) : [];
			const [fork, forkErr] = await request("POST", `/api/session/${enc(sessionId)}/fork`, {});
			if (forkErr || !isTable(fork) || typeof fork.id !== "string") {
				outcome = "failed";
				log("fork: " + String(forkErr));
				return;
			}
			forkId = fork.id;
			reviewers[forkId] = true;
			setState(model.addReviewer(getState(), forkId));
			const parentTitle = info && typeof info.title === "string" && info.title !== "" ? info.title : t("session.untitled");
			// The fork inherits the parent's metadata (a side chat's `sidechat` key would make it show up as a side
			// chat): clear every inherited key and keep only Evolve's.
			const metadata = {};
			if (isTable(fork.metadata)) {
				for (const k of Object.keys(fork.metadata)) metadata[k] = null;
			}
			metadata.evolve = { reviewer: true, parent: sessionId, created: Date.now() };
			const title = t("session.reviewTitle", { title: model.preview(parentTitle, 60) });
			const [, patchErr] = await request("PATCH", `/api/session/${enc(forkId)}`, { title, metadata, archived: true });
			if (patchErr) {
				// A server that refuses null metadata values still gets the reviewer mark.
				log("patch: " + patchErr);
				await request("PATCH", `/api/session/${enc(forkId)}`, { title, metadata: { evolve: metadata.evolve }, archived: true });
			}
			// The read-only agent is required: a reviewer left on the parent's agent could edit files or run commands.
			const [, agentErr] = await request("POST", `/api/session/${enc(forkId)}/agent`, { agent: "plan" });
			if (agentErr) {
				outcome = "failed";
				log("agent switch: " + agentErr);
				return;
			}
			const [after, anchorErr] = await newestId(forkId);
			if (anchorErr) {
				outcome = "failed";
				log("anchor: " + anchorErr);
				return;
			}
			const promptText = model.reviewPrompt(getState().skills, visible, getState().patterns, project ? model.projectName(project) : undefined, {
				lessons: prefsNow.lessons,
				skills: prefsNow.skills,
				memories: prefsNow.memories,
				reinforce: prefsNow.reinforce,
				loaded,
				rejected,
			});
			const used = await promptOnModel(forkId, info, promptText, model.pickReviewModel(prefsNow, catalog()));
			if (!used) {
				outcome = "failed";
				return;
			}
			reportModel(used, prefsNow);
			const [replyText, waitErr] = await waitForTurn(forkId, key, after);
			if (waitErr) {
				// Cancelled: the plugin was unloaded or the user switched servers. Not a failure, so no error toast.
				outcome = waitErr === "timeout" ? "timeout" : waitErr === "cancelled" ? "cancelled" : "failed";
				return;
			}
			const raw = model.parseProposal(replyText);
			const checked = model.validateProposal(raw, { skills: getState().skills, memories: visible, userTexts, trace, project, rejected });
			if (!checked.ok) {
				if (!raw) outcome = "failed";
				if (checked.errors.length > 0) log("discarded: " + checked.errors.join("; "));
				return;
			}
			if (checked.errors.length > 0) log("dropped: " + checked.errors.join("; "));
			const allowed = model.applyPrefsToProposal(checked.proposal, prefsNow);
			if (!allowed) {
				return;
			}
			// A new skill waits until its kind of task shows up in enough sessions.
			const gated = model.gateSkill(getState(), allowed.skill, sessionId, Date.now(), prefsNow.skillRepeat);
			setState(gated.state);
			const proposal = { ...allowed, skill: gated.skill };
			if (allowed.skill && !gated.skill) {
				const pattern = gated.state.patterns[allowed.skill.pattern];
				if (pattern) progress = { count: pattern.sessions.length, total: prefsNow.skillRepeat };
			}
			const sessionTitle = model.preview(parentTitle, 80);
			const split = model.splitByMode(proposal, approvalMode());
			if (split.auto.memories.length > 0 || split.auto.lessons.length > 0 || split.auto.skill) {
				const saved = await saveItems(split.auto, { sessionTitle, origin: "auto", project });
				learnedCount = saved.count;
				reinforcedCount = saved.reinforced;
				if (saved.conflict) split.pending = { memories: [], lessons: [], skill: split.auto.skill };
			}
			if (split.pending) {
				// A full queue pushes out its oldest proposals: say which, instead of losing them silently.
				const dropped = model.droppedOnEnqueue(getState());
				if (dropped.length > 0) {
					log("queue full, dropped: " + dropped.map((entry) => entry.id).join(", "));
					if (prefsNow.lossWarnings) notice("notice.queueDropped", { count: dropped.length });
				}
				setState(
					model.enqueue(getState(), {
						id: model.newId("p-"),
						origin,
						tools: typeof tools === "number" ? tools : undefined,
						sessionId,
						sessionTitle,
						project: project || undefined,
						created: Date.now(),
						proposal: split.pending,
					}),
				);
				outcome = "queued";
			} else if (learnedCount > 0) {
				outcome = "learned";
			}
		} finally {
			delete running[sessionId];
			if (busy) busy.Dismiss();
			// The server unarchives a session on a prompt: put the reviewer back out of the list, on its own server.
			if (forkId && !disposed && serverKey() === key) {
				const [, archiveErr] = await request("PATCH", `/api/session/${enc(forkId)}`, { archived: true });
				if (archiveErr) log("archive: " + archiveErr);
			} else if (forkId && !disposed) {
				(orphans[key] = orphans[key] ?? []).push(forkId);
			}
			changed.Fire();
			if (!disposed) {
				if (outcome === "queued") {
					const body = learnedCount > 0 ? t("toast.learnedAndQueued.body", { count: learnedCount }) : t("toast.queued.body");
					toast.Show({ title: t("toast.queued"), description: body, variant: "success" });
				} else if (outcome === "learned") {
					// Only repeats of rules already saved: say so, instead of announcing them as something new.
					const title = reinforcedCount === learnedCount ? t("toast.reinforced", { count: learnedCount }) : t("toast.learned", { count: learnedCount });
					toast.Show({ title, description: t("toast.learned.body"), variant: "success" });
				} else if (manual && outcome === "timeout") {
					toast.Show({ title: t("toast.timeout"), variant: "error" });
				} else if (manual && outcome === "failed") {
					toast.Show({ title: t("toast.failed"), variant: "error" });
				} else if (outcome === "cancelled") {
					// The user switched servers or the plugin unloaded: nothing to say.
				} else if (manual && outcome === "empty") {
					toast.Info(t("toast.empty"));
				} else if (manual) {
					toast.Info(progress ? t("toast.pattern", progress) : t("toast.nothing"));
				}
			}
		}
	}

	// Approval ------------------------------------------------------------------------------------------------------

	const approving = {};

	function notice(key, args) {
		setState(model.addNotice(getState(), { key, args: args ?? {}, at: Date.now() }));
	}

	// A notice that repeats on every review (the review model fell back) is added once while it is still listed.
	function noticeOnce(key, args) {
		const same = JSON.stringify(args ?? {});
		if (getState().notices.some((n) => n.key === key && JSON.stringify(n.args ?? {}) === same)) return;
		notice(key, args);
	}

	function agentsNotice(kind, project) {
		if (project) {
			const args = { name: model.projectName(project) };
			if (kind === "claude") return notice("notice.projectClaude", args);
			if (kind === "noProject") return notice("notice.projectMissing", args);
			if (kind === "changed") return notice("notice.projectChanged", args);
			if (kind === "unreadable") return notice("notice.projectUnreadable", args);
			if (kind === "markers") return notice("notice.projectMarkers", args);
			return notice("notice.projectFailed", args);
		}
		if (kind === "unreadable") return notice("notice.agentsUnreadable");
		if (kind === "markers") return notice("notice.agentsMarkers");
		notice(kind === "noConfig" ? "notice.agentsUnresolved" : kind === "changed" ? "notice.agentsChanged" : "notice.agentsFailed");
	}

	// Rewrites the managed block of one AGENTS.md from the memories in the state: the global file, or the file at a
	// project root for that project's memories.
	async function syncAgents(project) {
		const merged = model.memoriesFor(getState().memories, project);
		const [readErr, current] = await files.readAgents(processService, project);
		if (readErr) {
			log("AGENTS.md read: " + readErr);
			agentsNotice(files.classify(readErr), project);
			return false;
		}
		const existing = model.fromBase64(current);
		if (existing === undefined) {
			agentsNotice("unreadable", project);
			return false;
		}
		if (project && merged.length === 0 && !existing.includes(model.MARK_START)) {
			return true; // nothing for this project and no block to empty: leave its AGENTS.md alone
		}
		const next = model.mergeMemoryBlock(existing, model.renderMemoryBlock(merged, Boolean(project), settings().blockCap));
		if (next === undefined) {
			agentsNotice("markers", project);
			return false;
		}
		const writeErr = await files.writeAgents(processService, current, model.base64(next), project);
		if (writeErr) {
			log("AGENTS.md write: " + writeErr);
			agentsNotice(files.classify(writeErr), project);
			return false;
		}
		return true;
	}

	function expectedSkill(id) {
		const skill = getState().skills[id];
		return skill ? model.base64(model.renderSkillMarkdown({ ...skill, id })) : undefined;
	}

	async function writeSkill(skill) {
		const current = getState().skills[skill.id];
		if (skill.action === "patch" && (!current || current.disabled || current.at !== skill.baseAt)) {
			notice("notice.skillChanged", { id: skill.id });
			return "exists";
		}
		const content = model.base64(model.renderSkillMarkdown(skill));
		const err = await files.writeSkill(processService, skill.id, content, skill.action, expectedSkill(skill.id));
		if (!err) {
			return "written";
		}
		log("SKILL.md: " + err);
		const kind = files.classify(err);
		if (kind === "conflict" || skill.action === "patch") {
			notice("notice.skillChanged", { id: skill.id });
			return "exists";
		}
		if (kind === "exists") {
			notice("notice.skillExists", { id: skill.id });
			return "exists";
		}
		notice(kind === "noConfig" ? "notice.skillUnresolved" : "notice.skillFailed", { id: skill.id });
		return "stored";
	}

	// Saves memories and a skill (approved, or automatic by the approval mode) and records each in the "Learned"
	// list with what it replaced, so Undo can put it back. Returns { complete, count, reinforced, conflict }; `reinforced`
	// counts the entries that only refreshed a stored rule.
	async function saveItems(items, meta) {
		const now = Date.now();
		let complete = true;
		let conflict = false;
		const learned = [];
		let reinforced = 0;
		const skill = items.skill;
		if (skill && model.SKILL_ID.test(skill.id ?? "")) {
			const existed = Object.prototype.hasOwnProperty.call(getState().skills, skill.id);
			const result = await writeSkill(skill);
			conflict = result === "exists";
			if (!conflict) {
				setState(model.applySkill(getState(), skill, now));
				learned.push({
					id: model.newId("l-"),
					kind: "skill",
					skillId: skill.id,
					created: !existed,
					written: result === "written",
					at: now,
					origin: meta.origin,
					sessionTitle: meta.sessionTitle,
				});
			}
			complete = complete && result === "written";
		}
		const lessons = model.toList(items.lessons).map((l) => ({ topic: l.topic, text: l.text, evidence: l.error, fix: l.fix, kind: "lesson", scope: l.scope }));
		const memories = model.placeItems(model.toList(items.memories).concat(lessons), meta.project);
		if (memories.length > 0) {
			const before = getState().memories;
			const targets = [];
			for (const memory of memories) {
				const project = model.projectOf(memory);
				if (!targets.includes(project)) targets.push(project);
				// A repeat of a stored rule is saved under the stored topic and text (mergeMemories does the same), so the
				// Learned entry, its Undo and its label must point there too.
				const match = model.reinforcedMemory(before, memory);
				const topic = match ? match.topic : memory.topic;
				if (match && learned.some((item) => item.kind === "memory" && item.topic === topic && item.project === project)) continue;
				const previous = model.memoriesFor(before, project).find((m) => m.topic === topic);
				if (match) reinforced += 1;
				learned.push({
					id: model.newId("l-"),
					kind: "memory",
					topic,
					text: match ? match.text : memory.text,
					project,
					lesson: memory.kind === "lesson" ? true : undefined,
					reinforce: match ? true : undefined,
					previous: previous
						? { text: previous.text, evidence: previous.evidence, at: previous.at, kind: previous.kind, fix: previous.fix, reinforced: previous.reinforced }
						: undefined,
					at: now,
					origin: meta.origin,
					sessionTitle: meta.sessionTitle,
				});
			}
			setState({ ...getState(), memories: model.mergeMemories(before, memories, now) });
			for (const project of targets) {
				complete = (await syncAgents(project)) && complete;
			}
		}
		if (learned.length > 0) {
			setState(model.addLearned(getState(), learned));
		}
		return { complete, count: learned.length, reinforced, conflict };
	}

	const undoing = {};

	async function undo(learnedId) {
		const item = model.toList(getState().learned).find((entry) => entry.id === learnedId);
		if (!model.canUndo(getState(), item) || undoing[learnedId]) {
			return;
		}
		undoing[learnedId] = true;
		changed.Fire();
		let ok = true;
		try {
			if (item.kind === "memory") {
				setState({ ...getState(), memories: model.undoMemory(getState().memories, item.topic, item.previous, item.project) });
				ok = await syncAgents(item.project);
			} else if (item.kind === "skill") {
				const id = item.skillId;
				const current = getState().skills[id];
				if (item.created) {
					const err = await files.removeSkill(processService, id, expectedSkill(id), current.disabled);
					if (!err) setState(model.forgetSkill(getState(), id));
					else ok = false;
				} else {
					const back = model.rollbackSkill(getState(), id, Date.now());
					const previous = back.skills[id];
					ok = (await writeSkill({ action: "patch", id, baseAt: current.at, description: previous.description, body: previous.body })) === "written";
					if (ok) setState(model.rollbackSkill(getState(), id, Date.now()));
				}
				if (!ok) {
					toast.Show({ title: t("notice.skillChanged", { id }), variant: "error" });
					return;
				}
			}
			// Undoing a new memory or lesson also tells the reviewer not to propose it again (a reinforcement is not
			// recorded: the rule itself stays wanted).
			const now = Date.now();
			setState(model.addRejected(model.updateLearned(getState(), learnedId, { undone: true }), model.rejectionsFromLearned(item, now), now));
			toast.Show(ok ? { title: t("toast.undone"), variant: "success" } : { title: t("toast.undoneStored"), description: t("toast.approvedStored.body") });
		} finally {
			delete undoing[learnedId];
			changed.Fire();
		}
	}

	const toggling = {};

	// Disable renames the SKILL.md so OpenCode stops loading it; enable puts it back (or rewrites it from the Store).
	async function setSkillEnabled(id, on) {
		if (toggling[id] || !isTable(getState().skills[id])) {
			return;
		}
		toggling[id] = true;
		changed.Fire();
		try {
			let err = await files.toggleSkill(processService, id, on, expectedSkill(id));
			if (err && on && files.classify(err) === "missing") {
				const stored = getState().skills[id];
				err = (await writeSkill({ action: "create", id, description: stored.description, body: stored.body })) === "written" ? undefined : err;
			}
			if (err && !on && files.classify(err) === "missing") {
				err = undefined; // already gone from disk: only the Store needs to know
			}
			if (err) {
				log("toggle skill: " + err);
				toast.Show({ title: t("toast.toggleFailed", { id }), variant: "error" });
				return;
			}
			setState(model.updateSkill(getState(), id, on ? { disabled: false, kept: Date.now() } : { disabled: true, off: Date.now() }));
			toast.Show({ title: t(on ? "toast.enabled" : "toast.disabled", { id }), variant: "success" });
		} finally {
			delete toggling[id];
			changed.Fire();
		}
	}

	function keepSkill(id) {
		setState(model.updateSkill(getState(), id, { kept: Date.now() }));
	}

	async function approve(entryId) {
		const entry = getState().queue.find((item) => item.id === entryId);
		if (!entry || approving[entryId]) {
			return;
		}
		approving[entryId] = true;
		changed.Fire();
		try {
			// Settings may have changed since the proposal was queued: what was turned off meanwhile is not saved.
			const proposal = model.applyPrefsToProposal({
				memories: model.toList(entry.proposal && entry.proposal.memories),
				lessons: model.toList(entry.proposal && entry.proposal.lessons),
				skill: entry.proposal ? entry.proposal.skill : undefined,
			}, settings());
			if (!proposal) {
				setState(model.removeProposal(getState(), entryId));
				return;
			}
			const { complete, conflict } = await saveItems(
				{ memories: model.toList(proposal.memories), lessons: model.toList(proposal.lessons), skill: proposal.skill },
				{ origin: "approved", sessionTitle: entry.sessionTitle, project: entry.project },
			);
			if (conflict) {
				const state = getState();
				const queue = state.queue.map((item) => item.id === entryId
					? { ...item, proposal: { memories: [], lessons: [], skill: proposal.skill } } : item);
				setState({ ...state, queue });
				toast.Show({ title: t("notice.skillChanged", { id: proposal.skill.id }), variant: "error" });
				return;
			}
			setState(model.markLearnedSeen(model.removeProposal(getState(), entryId)));
			if (complete) {
				toast.Show({ title: t("toast.approved"), variant: "success" });
			} else {
				toast.Show({ title: t("toast.approvedStored"), description: t("toast.approvedStored.body") });
			}
		} finally {
			delete approving[entryId];
			changed.Fire();
		}
	}

	// A discarded proposal is remembered as rejected (without its quotes or skill body), so the reviewer does not offer
	// the same thing again; one save for both changes.
	function discard(entryId) {
		const entry = getState().queue.find((item) => item.id === entryId);
		const now = Date.now();
		setState(model.addRejected(model.removeProposal(getState(), entryId), model.rejectionsFromEntry(entry, now, "discard"), now));
	}

	// Phase 1: automatic review ---------------------------------------------------------------------------------------

	// Tool calls seen per session in this window: { parts: {partId: true}, base: persisted count }.
	const live = {};
	function toolCount(sessionId) {
		const entry = live[sessionId];
		if (entry) return entry.base + Object.keys(entry.parts).length;
		const saved = getState().counts[sessionId];
		return saved ? saved.tools : 0;
	}

	// Skill usage, for maintenance: every load of an Evolve skill (OpenCode's "skill" tool) dates its last use.
	const usedParts = {};
	server.OnEvent("message.part.updated").Connect((event) => {
		if (disposed || event.serverId !== serverKey()) {
			return;
		}
		const part = isTable(event.data) ? event.data.part : undefined;
		const id = model.skillOfPart(part);
		if (!id || usedParts[part.id] || !isTable(getState().skills[id])) {
			return;
		}
		const sessionId = typeof part.sessionID === "string" ? part.sessionID : event.data.sessionID;
		if (typeof sessionId === "string" && isReviewer(sessionId)) {
			return;
		}
		if (Object.keys(usedParts).length > 500) for (const key of Object.keys(usedParts)) delete usedParts[key];
		usedParts[part.id] = true;
		setState(model.recordSkillUse(getState(), id, Date.now()));
	});

	server.OnEvent("message.part.updated").Connect((event) => {
		if (disposed || !autoReview() || event.serverId !== serverKey()) {
			return;
		}
		const data = event.data;
		const part = isTable(data) ? data.part : undefined;
		if (!isTable(part) || part.type !== "tool" || typeof part.id !== "string") {
			return;
		}
		const sessionId = typeof part.sessionID === "string" ? part.sessionID : isTable(data) ? data.sessionID : undefined;
		if (typeof sessionId !== "string" || isReviewer(sessionId)) {
			return;
		}
		let entry = live[sessionId];
		if (!entry) {
			const saved = getState().counts[sessionId];
			entry = { parts: {}, base: saved ? saved.tools : 0 };
			live[sessionId] = entry;
		}
		entry.parts[part.id] = true;
	});

	function eventSession(data) {
		if (!isTable(data)) return undefined;
		if (typeof data.sessionID === "string") return data.sessionID;
		for (const key of ["info", "session"]) {
			const value = data[key];
			if (isTable(value)) {
				if (typeof value.sessionID === "string") return value.sessionID;
				if (typeof value.id === "string" && value.id.startsWith("ses_")) return value.id;
			}
		}
		return undefined;
	}

	// `reviews` (default: as stored) counts the session's automatic reviews, for the brake on the next one; an entry
	// is kept while it has calls or reviews to remember.
	function persistCount(sessionId, tools, reviews) {
		const state = getState();
		const counts = { ...state.counts };
		const saved = counts[sessionId];
		const count = typeof reviews === "number" ? reviews : saved ? saved.reviews ?? 0 : 0;
		if (tools > 0 || count > 0) {
			counts[sessionId] = { tools, at: Date.now(), reviews: count };
		} else {
			delete counts[sessionId];
		}
		// Keep the newest 100 sessions.
		const ids = Object.keys(counts).sort((a, b) => counts[b].at - counts[a].at);
		for (const id of ids.slice(100)) delete counts[id];
		setState({ ...state, counts });
	}

	server.OnEvent("session.").Connect((event) => {
		if (disposed || event.serverId !== serverKey() || !DONE[event.type]) {
			return;
		}
		const sessionId = eventSession(event.data);
		if (!sessionId || isReviewer(sessionId)) return;
		if (event.type !== "session.idle" || !live[sessionId]) {
			return;
		}
		const tools = toolCount(sessionId);
		const info = sessions.Get(sessionId);
		const saved = getState().counts[sessionId];
		const reviews = saved ? saved.reviews ?? 0 : 0;
		if (!autoReview() || !model.autoReviewDue(tools, reviews, settings().autoThreshold) || (info && info.busy)) {
			// The persisted count becomes the base again on the next tool part; the part ids are not needed.
			persistCount(sessionId, tools);
			delete live[sessionId];
			return;
		}
		// Reset first: a failed review must not fire again on the next idle.
		delete live[sessionId];
		persistCount(sessionId, 0, reviews + 1);
		task.spawn(async () => {
			await review(sessionId, "auto", tools);
		});
	});

	// UI ---------------------------------------------------------------------------------------------------------------

	// Official Rune draws no popover card: the plugin draws the app's (AGENTS.md, Popovers).
	function card(content) {
		return ui.frame({ key: "evolve-card", w: 400, maxH: 560, radius: 12, border: "border-weak", fill: "surface-1", shadow: "floating", clip: true }, [content]);
	}

	// Popover: one proposal at a time, short lines first; evidence and the skill text behind "Show details".
	let cursor = 0;
	const expanded = {};

	function section(label, rows) {
		return ui.col({ gap: 4 }, [ui.text(label, { size: 11, color: "text-weak" })].concat(rows));
	}

	// Where a memory or lesson will be written; pressing it moves it between this project and every project.
	function scopeTag(entry, list, item) {
		if (!entry.project) {
			return undefined;
		}
		const isProject = item.scope === "project";
		return ui.button({
			key: "scope-" + list + "-" + item.topic,
			text: isProject ? t("scope.project", { name: model.projectName(entry.project) }) : t("scope.global"),
			help: t("scope.help"),
			variant: "ghost-muted",
			size: "small",
			onPress: () => setState(model.setItemScope(getState(), entry.id, list, item.topic, isProject ? "global" : "project")),
		});
	}

	function itemLine(text, tag) {
		const line = ui.text("• " + text, { size: 13, color: "text-base", wrap: true, grow: 1, shrink: true, minW: 0 });
		return tag ? ui.row({ gap: 6, align: "start" }, [line, tag]) : line;
	}

	function entryView(entry) {
		const proposal = entry.proposal ?? {};
		const open = expanded[entry.id] === true;
		const rows = [ui.text(t("entry.from", { title: entry.sessionTitle ?? "" }), { size: 12, color: "text-weak", wrap: true })];
		const memories = model.toList(proposal.memories);
		if (memories.length > 0) {
			rows.push(
				section(
					t("entry.remembers"),
					memories.map((memory) =>
						ui.col({ key: "m-" + memory.topic, gap: 1 }, [
							itemLine(memory.text, scopeTag(entry, "memories", memory)),
							open
								? ui.text(t("entry.evidence", { quote: memory.evidence }), { size: 11, color: "text-weaker", wrap: true })
								: undefined,
						].filter(Boolean)),
					),
				),
			);
		}
		const lessons = model.toList(proposal.lessons);
		if (lessons.length > 0) {
			rows.push(
				section(
					t("entry.lessons"),
					lessons.map((lesson) =>
						ui.col({ key: "l-" + lesson.topic, gap: 1 }, [
							itemLine(lesson.text, scopeTag(entry, "lessons", lesson)),
							ui.text(t("entry.fix", { fix: lesson.fix }), { size: 12, color: "text-weak", wrap: true }),
							open ? ui.text(t("entry.error", { quote: lesson.error }) + (lesson.result ? "\n" + t("entry.result", { quote: lesson.result }) : ""), { size: 11, color: "text-weaker", wrap: true }) : undefined,
						].filter(Boolean)),
					),
				),
			);
		}
		const skill = proposal.skill;
		if (skill) {
			const skillRows = [
				ui.text(skill.id, { size: 13, weight: "medium", color: "text-strong", wrap: true }),
				ui.text(skill.description + (open && skill.result ? "\n" + t("entry.result", { quote: skill.result }) : ""), { size: 12, color: "text-weak", wrap: true }),
			];
			if (open) {
				skillRows.push(
					ui.box({ w: "full", radius: 8, fill: "surface-2", pad: 8 }, [
						ui.text(skill.body, { size: 11, mono: true, color: "text-base", wrap: true }),
					]),
				);
			}
			rows.push(section(t(skill.action === "patch" ? "entry.patch" : "entry.create"), skillRows));
		}
		const details = ui.button({
			key: "details-" + entry.id,
			text: t(open ? "action.hideDetails" : "action.details"),
			variant: "ghost-muted",
			size: "small",
			onPress: () => {
				expanded[entry.id] = !open;
				changed.Fire();
			},
		});
		const actions = approving[entry.id]
			? [ui.text(t("entry.saving"), { size: 12, color: "text-weak" })]
			: [
					ui.button({
						key: "discard-" + entry.id,
						text: t("action.discard"),
						variant: "ghost-muted",
						size: "small",
						onPress: () => discard(entry.id),
					}),
					ui.button({
						key: "approve-" + entry.id,
						text: t("action.approve"),
						variant: "primary",
						size: "small",
						onPress: () => {
							task.spawn(async () => {
								await approve(entry.id);
							});
						},
					}),
				];
		rows.push(ui.row({ gap: 6, align: "center" }, [ui.box({ grow: 1 }, [details])].concat(actions)));
		return ui.col({ key: entry.id, gap: 10 }, rows);
	}

	function renderPopover(view) {
		// Host state read in the render registers the dependency.
		const state = getState();
		const version = stateValue.Version() + changed.Version() + prefs.Version();
		return view.Memo("queue", version, () => {
			const total = state.queue.length;
			if (cursor >= total) cursor = Math.max(0, total - 1);
			const header = [
				ui.icon("graduation-cap", { color: "icon-weak" }),
				ui.text(t("popover.title"), { size: 14, weight: "semibold", color: "text-strong", grow: 1 }),
			];
			if (total > 1) {
				header.push(
					ui.iconButton({ key: "prev", variant: "ghost", icon: "chevron-left", label: t("action.previous"), size: "small", onPress: () => { cursor = (cursor + total - 1) % total; changed.Fire(); } }),
					ui.text(t("popover.position", { index: cursor + 1, count: total }), { size: 12, color: "text-weak" }),
					ui.iconButton({ key: "next", variant: "ghost", icon: "chevron-right", label: t("action.next"), size: "small", onPress: () => { cursor = (cursor + 1) % total; changed.Fire(); } }),
				);
			}
			const children = [ui.row({ gap: 6, align: "center" }, header)];
			if (state.notices.length > 0) {
				const lines = state.notices.map((n, index) =>
					ui.text(t(n.key, n.args), { key: "n" + index, size: 12, color: "status-warning", wrap: true }),
				);
				lines.push(
					ui.row({ justify: "end" }, [
						ui.button({
							key: "clear-notices",
							text: t("action.clear"),
							variant: "ghost-muted",
							size: "small",
							onPress: () => setState({ ...getState(), notices: [] }),
						}),
					]),
				);
				children.push(ui.col({ gap: 4 }, lines));
			}
			const recent = model.toList(state.learned).filter((item) => model.canUndo(state, item)).slice(-5).reverse();
			if (total === 0 && recent.length === 0) {
				children.push(ui.text(t("popover.empty"), { size: 13, color: "text-weak", wrap: true }));
			} else if (total > 0) {
				children.push(ui.divider());
				children.push(entryView(state.queue[cursor]));
			}
			if (recent.length > 0) {
				children.push(ui.divider());
				children.push(
					section(
						t("popover.learned"),
						recent.map((item) =>
							ui.row({ key: item.id, gap: 6, align: "center" }, [
								ui.text(item.kind === "memory" ? "• " + item.text + (item.reinforce ? " · " + t("learned.reinforced") : "") + (item.project ? " · " + model.projectName(item.project) : "") : t(item.created ? "learned.skillNew" : "learned.skillUpdated", { id: item.skillId }), {
									size: 13,
									color: item.seen === true ? "text-weak" : "text-base",
									wrap: true,
									grow: 1,
									shrink: true,
									minW: 0,
								}),
								undoing[item.id]
									? ui.text(t("entry.saving"), { size: 12, color: "text-weak" })
									: ui.button({
											key: "undo-" + item.id,
											text: t("action.undo"),
											variant: "ghost-muted",
											size: "small",
											onPress: () => {
												task.spawn(async () => {
													await undo(item.id);
												});
											},
										}),
							]),
						),
					),
				);
			}
			const stale = settings().maintenance ? model.staleSkills(state, Date.now(), settings().staleDays) : [];
			if (stale.length > 0) {
				children.push(ui.text(t("popover.stale", { count: stale.length, days: settings().staleDays }), { size: 12, color: "status-warning", wrap: true }));
			}
			// Same blocks syncAgents writes (global plus one per project, same size), so the count matches the files.
			const warn = settings().lossWarnings;
			const omitted = warn ? model.omittedByScope(state.memories, settings().blockCap).total : 0;
			if (omitted > 0) {
				children.push(ui.text(t("popover.omitted", { count: omitted }), { size: 12, color: "status-warning", wrap: true }));
			}
			if (warn && total >= model.QUEUE_LIMIT) {
				children.push(ui.text(t("popover.queueFull", { count: total }), { size: 12, color: "status-warning", wrap: true }));
			}
			const footer = { ask: "popover.footer", memories: "popover.footer.memories", all: "popover.footer.all" }[approvalMode()];
			children.push(ui.text(t(footer), { size: 11, color: "text-weaker", wrap: true }));
			return card(ui.col({ w: "full", pad: 14, gap: 12, maxH: 560, scrollY: true }, children));
		});
	}

	function renderChip(view, props) {
		const state = getState();
		const _ = stateValue.Version() + changed.Version();
		const unseen = model.toList(state.learned).filter((item) => !item.undone && item.seen !== true).length;
		const count = state.queue.length + unseen;
		// Only a review of this header's session counts as busy; another session's review says nothing about this one.
		const busy = props.sessionId !== undefined && running[props.sessionId] === true;
		if (count === 0 && state.notices.length === 0 && !busy) {
			return undefined;
		}
		const key = "evolve-chip-" + (props.sessionId ?? "");
		const label = busy ? t("chip.reviewing") : t("chip.label", { count });
		return ui.row({ align: "center" }, [
			ui.button({
				key,
				icon: "graduation-cap",
				text: props.compact || count === 0 ? undefined : String(count),
				variant: "ghost-muted",
				size: "small",
				label,
				help: label,
				onPress: () => {
					popover.Toggle({ id: "queue", anchorKey: key, triggerKey: key, side: "bottom", align: "end" });
					// What was learned on its own counts as news until the popover has been opened once.
					task.spawn(async () => {
						await task.wait(1);
						if (!disposed) setState(model.markLearnedSeen(getState()));
					});
				},
			}),
		]);
	}

	// The feature switches at the top of Settings › Evolve, in this order, FEATURE_COLUMNS to a row.
	const FEATURES = ["autoReview", "memories", "lessons", "skills", "projectMemories", "reinforce", "rejectedGuard", "lossWarnings", "maintenance"];
	const FEATURE_COLUMNS = 4;

	// A settings row with a switch for a boolean pref.
	// compact: title only, the description as a hover tooltip (the feature grid's cells are too narrow for it).
	function switchRow(key, args, compact) {
		const title = t("settings." + key);
		const description = t("settings." + key + ".description", args);
		return ui.settingsRow(
			compact ? { id: key, title, help: description } : { id: key, title, description },
			ui.switch({ key, checked: settings()[key] === true, label: title, onChange: (event) => setPref(key, event.checked === true) }),
		);
	}

	// A settings row with a select over one of model.PREF_CHOICES.
	function choiceRow(key, args) {
		const current = settings()[key];
		return ui.settingsRow(
			{ id: key, title: t("settings." + key), description: t("settings." + key + ".description", { ...args, count: current }) },
			ui.select({
				key,
				value: String(current),
				options: model.PREF_CHOICES[key].map((n) => ({ value: String(n), label: t("settings." + key + ".option", { count: n }) })),
				onChange: (event) => setPref(key, model.prefs({ [key]: Number(event.value) })[key]),
			}),
		);
	}

	// The catalog for the model selects, free models first (otherwise in catalog order). Models:List is synchronous,
	// but it is copied once and rebuilt only when the catalog changes (Models.Changed), as Bots does.
	let catalogRows;
	if (modelsService != null && modelsService.Changed != null && typeof modelsService.Changed.Connect === "function") {
		modelsService.Changed.Connect(() => {
			catalogRows = undefined;
			changed.Fire();
		});
	}
	function modelRows() {
		if (catalogRows === undefined) {
			const rows = catalog().filter((entry) => model.modelRef(entry) !== null);
			catalogRows = rows.filter((entry) => entry.free === true).concat(rows.filter((entry) => entry.free !== true));
		}
		return catalogRows;
	}

	// A select's value for a model pref: "" not set, "session", or "provider/model" (looked up, never split).
	function modelValue(ref) {
		if (ref === "session") return "session";
		return ref ? ref.providerId + "/" + ref.modelId : "";
	}

	// A settings row with a select over the catalog for one of model.MODEL_SLOTS.
	function modelRow(key) {
		const current = settings()[key];
		const rows = modelRows();
		const options = [{ value: "", label: t("settings.model.unset") }];
		if (key === "reviewModel") options.push({ value: "session", label: t("settings.model.session") });
		for (const entry of rows) {
			const args = {
				model: typeof entry.name === "string" && entry.name !== "" ? entry.name : entry.modelId,
				provider: typeof entry.providerName === "string" && entry.providerName !== "" ? entry.providerName : entry.providerId,
			};
			options.push({ value: modelValue(entry), label: t(entry.free === true ? "settings.model.optionFree" : "settings.model.option", args) });
		}
		// A chosen model the catalog no longer lists stays visible, marked, so the select does not look unset.
		const value = modelValue(current);
		if (value !== "" && !options.some((option) => option.value === value)) {
			options.push({ value, label: t("settings.model.missing", { model: current.modelId, provider: current.providerId }) });
		}
		return ui.settingsRow(
			{ id: key, title: t("settings." + key), description: t("settings." + key + ".description") },
			ui.select({
				key,
				value,
				options,
				onChange: (event) => {
					const picked = String(event.value ?? "");
					if (picked === "" || (picked === "session" && key === "reviewModel")) {
						setPref(key, picked === "" ? null : "session");
						return;
					}
					const entry = modelRows().find((e) => modelValue(e) === picked);
					if (entry) setPref(key, { providerId: entry.providerId, modelId: entry.modelId });
				},
			}),
		);
	}

	// The feature switches as a grid: equal cells (each a settings row, so search still finds it), the last row padded
	// with empty cells of the same share so every column keeps its width.
	// ui.settingsList takes a title only (the host refuses a `description` prop), so a section with a description
	// puts it as a line between the title and the card.
	function listSection(title, description, rows) {
		return ui.col({ w: "full", gap: 6 }, [
			ui.text(title, { size: 14, weight: "medium", color: "text-strong" }),
			ui.text(description, { size: 12, color: "text-weak", wrap: true }),
			ui.settingsList({}, rows),
		]);
	}

	function renderFeatures() {
		const rows = [];
		for (let i = 0; i < FEATURES.length; i += FEATURE_COLUMNS) {
			const cells = FEATURES.slice(i, i + FEATURE_COLUMNS).map((key) =>
				ui.box({ key: "feature-" + key, grow: 1, minW: 0, shrink: true, px: 12, fill: "surface-1", border: "border-weak", radius: 8 }, [
					switchRow(key, key === "autoReview" ? { count: settings().autoThreshold } : undefined, true),
				]),
			);
			while (cells.length < FEATURE_COLUMNS) cells.push(ui.box({ key: "feature-pad-" + cells.length, grow: 1, minW: 0, shrink: true, px: 12 }));
			rows.push(ui.row({ key: "features-" + i, w: "full", gap: 8 }, cells));
		}
		return ui.col({ w: "full", gap: 8 }, [ui.text(t("settings.features"), { size: 14, weight: "medium", color: "text-strong" }), ...rows]);
	}

	function renderSettings(view) {
		const state = getState();
		const _ = prefs.Version() + stateValue.Version() + changed.Version();
		const current = settings();
		// A select only shows while the feature it tunes is on.
		const main = ui.settingsList({ title: t("settings.title") }, [
			...(current.autoReview ? [choiceRow("autoThreshold", { repeat: model.AUTO_REVIEW_REPEAT })] : []),
			...model.MODEL_SLOTS.map(modelRow),
			ui.settingsRow(
				{ id: "approval", title: t("settings.approval"), description: t("settings.approval.description." + approvalMode()) },
				ui.select({
					key: "approval",
					value: approvalMode(),
					options: model.APPROVAL_MODES.map((mode) => ({ value: mode, label: t("settings.approval." + mode) })),
					onChange: (event) => setPref("approval", model.approvalMode(event.value)),
				}),
			),
			ui.settingsRow(
				{ id: "learned", title: t("settings.learned"), description: t("settings.learned.description") },
				ui.text(
					t("settings.learned.value", {
						skills: Object.keys(state.skills).length,
						memories: state.memories.filter((m) => m.kind !== "lesson").length,
						lessons: state.memories.filter((m) => m.kind === "lesson").length,
					}),
					{ size: 12, color: "text-weak" },
				),
			),
			renderRejected(state),
		]);
		const learning = listSection(t("settings.learning.title"), t("settings.learning.description"), [
			choiceRow("blockCap"),
			...(current.skills ? [choiceRow("skillRepeat")] : []),
			ui.settingsRow(
				{ id: "reset", title: t("settings.reset"), description: t("settings.reset.description") },
				ui.button({ key: "reset", text: t("action.reset"), variant: "ghost-muted", size: "small", onPress: () => prefs.Set({ ...model.DEFAULT_PREFS }) }),
			),
		]);
		const sections = [renderFeatures(), main, learning, renderScopes(state)];
		// Maintenance off hides the section; skill use is still recorded, so turning it back on shows true dates.
		if (current.maintenance) sections.push(renderMaintenance(state));
		return ui.col({ w: "full", gap: 24 }, sections);
	}

	// The do-not-propose-again list: how many rejections are active, and a way to forget them. Clearing it removes no
	// memory or skill; the reviewer may simply offer those items again.
	function renderRejected(state) {
		// Every project counts here, not only the current one: the button clears them all.
		const now = Date.now();
		const count = model.toList(state.rejected).filter((entry) => now - entry.at < model.REJECTED_TTL).length;
		const value = ui.text(t("settings.rejected.count", { count }), { size: 12, color: "text-weak" });
		return ui.settingsRow(
			{ id: "rejected", title: t("settings.rejected"), description: t("settings.rejected.description") },
			count > 0
				? ui.row({ gap: 6, align: "center" }, [
						value,
						ui.button({ key: "forget-rejected", text: t("action.forgetRejections"), variant: "ghost-muted", size: "small", onPress: () => setState({ ...getState(), rejected: [] }) }),
					])
				: value,
		);
	}

	// Where the memories live: the global AGENTS.md and each project's.
	function renderScopes(state) {
		const omitted = model.omittedByScope(state.memories, settings().blockCap);
		// "1 lesson · 2 memories": each count picks its own singular or plural form.
		const count = (list, left) => t("scopes.lessons", { count: list.filter((m) => m.kind === "lesson").length })
			+ " · " + t("scopes.memories", { count: list.filter((m) => m.kind !== "lesson").length })
			+ (left > 0 && settings().lossWarnings ? " · " + t("scopes.omitted", { count: left }) : "");
		const rows = [
			ui.settingsRow(
				{ id: "scope-global", title: t("scopes.global"), description: t("scopes.global.description") },
				ui.text(count(model.memoriesFor(state.memories), omitted.global), { size: 12, color: "text-weak" }),
			),
		];
		for (const root of model.projects(state.memories)) {
			rows.push(
				ui.settingsRow(
					{ id: "scope-" + root, title: model.projectName(root), description: root },
					ui.text(count(model.memoriesFor(state.memories, root), omitted.projects[root] ?? 0), { size: 12, color: "text-weak" }),
				),
			);
		}
		return listSection(t("scopes.title"), t("scopes.description"), rows);
	}

	function ago(time) {
		if (typeof time !== "number" || time <= 0) return t("maintenance.never");
		const days = Math.floor((Date.now() - time) / model.DAY);
		return days <= 0 ? t("maintenance.today") : t("maintenance.daysAgo", { count: days });
	}

	// Skill maintenance: Evolve's skills with their last use; unused ones are offered for disabling, never removed.
	function renderMaintenance(state) {
		const now = Date.now();
		const stale = {};
		for (const item of model.staleSkills(state, now, settings().staleDays)) stale[item.id] = true;
		const ids = Object.keys(state.skills).sort((a, b) => Number(Boolean(stale[b])) - Number(Boolean(stale[a])) || a.localeCompare(b));
		const rows = ids.map((id) => {
			const skill = state.skills[id];
			const off = skill.disabled === true;
			const detail = off
				? t("maintenance.disabled")
				: t("maintenance.used", { when: ago(skill.used), count: skill.uses ?? 0 })
					+ ((skill.corrections ?? 0) > 0 ? " · " + t("maintenance.corrections", { count: skill.corrections }) : "")
					+ (stale[id] ? " · " + t("maintenance.stale", { days: settings().staleDays }) : "");
			const buttons = toggling[id]
				? [ui.text(t("entry.saving"), { size: 12, color: "text-weak" })]
				: off
					? [ui.button({ key: "enable-" + id, text: t("action.enable"), variant: "ghost-muted", size: "small", onPress: () => task.spawn(async () => { await setSkillEnabled(id, true); }) })]
					: stale[id]
						? [
								ui.button({ key: "keep-" + id, text: t("action.keep"), variant: "ghost-muted", size: "small", onPress: () => keepSkill(id) }),
								ui.button({ key: "disable-" + id, text: t("action.disable"), variant: "primary", size: "small", onPress: () => task.spawn(async () => { await setSkillEnabled(id, false); }) }),
							]
						: [ui.button({ key: "disable-" + id, text: t("action.disable"), variant: "ghost-muted", size: "small", onPress: () => task.spawn(async () => { await setSkillEnabled(id, false); }) })];
			return ui.settingsRow({ id: "skill-" + id, title: id, description: detail }, ui.row({ gap: 6, align: "center" }, buttons));
		});
		if (rows.length === 0) {
			rows.push(ui.settingsRow({ id: "skills-none", title: t("maintenance.none"), description: t("maintenance.none.description") }));
		}
		rows.unshift(choiceRow("staleDays"));
		return listSection(t("maintenance.title"), t("maintenance.description", { days: settings().staleDays }), rows);
	}

	// Contributions ---------------------------------------------------------------------------------------------------

	ctx.AddSlot({ id: "chip", at: "session.header", order: -30, render: renderChip });
	ctx.AddPopover({ id: "queue", title: t("popover.title"), width: 400, render: renderPopover });

	ctx.AddCommand({
		id: "review",
		title: t("command.review"),
		description: t("command.review.description"),
		keywords: "evolve learn skill memory review improve aprender revisar mejorar memoria",
		section: "session",
		requiresSession: true,
		run: async () => {
			const routed = sessions.Routed();
			if (!routed) {
				toast.Info(t("toast.noSession"));
				return;
			}
			if (isReviewer(routed.id)) {
				toast.Info(t("toast.isReviewer"));
				return;
			}
			await review(routed.id, "manual");
		},
	});

	try {
		ctx.AddSettingsPage({
			id: "evolve",
			title: t("settings.nav"),
			description: t("settings.description"),
			icon: "graduation-cap",
			entries: [
				...[...FEATURES, "autoThreshold", ...model.MODEL_SLOTS, "approval", "rejected", "blockCap", "skillRepeat", "staleDays"].map(
					(id) => ({ id, title: t("settings." + id) }),
				),
			],
			render: renderSettings,
		});
	} catch (e) {
		log("settings page unavailable: " + String(e));
	}

	i18n.Changed.Connect(() => {
		changed.Fire();
	});
});
