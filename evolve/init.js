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

	// Layout opens the side panel from the composer pill; optional, like Models above.
	let layout;
	try {
		layout = ctx.GetService("Layout");
	} catch (e) {
		layout = undefined;
	}

	let app;
	try {
		app = ctx.GetService("App");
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

	// Composer pill flash after learning: while Date.now() < learnedFlash.until the pill shows the animated
	// "evolve-learned" icon for 12 seconds. A flash started while another is still active adds its count.
	let learnedFlash = { until: 0, count: 0 };
	function flashLearned(count) {
		if (!(count > 0)) return;
		const now = Date.now();
		const active = now < learnedFlash.until;
		learnedFlash = { until: now + 12000, count: (active ? learnedFlash.count : 0) + count };
		changed.Fire();
		if (typeof task !== "undefined" && task && typeof task.spawn === "function" && typeof task.wait === "function") {
			task.spawn(async () => {
				await task.wait(12);
				if (!disposed) changed.Fire();
			});
		}
	}

	// Marks a reviewer fork as owned by Evolve (hidden from the sidebar list with an "evolve" badge) or clears the
	// mark with null. Guarded: an older host without Sessions.SetOwner still runs reviews.
	function setOwner(sessionId, spec) {
		try {
			if (sessions != null && typeof sessions.SetOwner === "function") {
				sessions.SetOwner(sessionId, spec);
			}
		} catch (e) {
			log("set owner: " + String(e));
		}
	}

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
			setOwner(forkId, null);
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
			// A bot's session runs with a "bot-..." agent (Session.agent; without one, or an empty value, the session
			// is not a bot's). Its hidden <!-- remember ... --> comments are its private memory: they are collected
			// here (from this session's assistant messages only, never from Bots' files), stored on the queue entry
			// and shown on a proposal that repeats one, and the reviewer prompt is told to leave personal facts to
			// the bot. A bot-memory repeat is never blocked: Evolve's rule is for every agent, the bot's is not.
			const agent = info && typeof info.agent === "string" && info.agent !== "" ? info.agent : undefined;
			const botSession = agent !== undefined && agent.startsWith("bot-");
			const botName = botSession ? model.botNameFromAgent(agent) : undefined;
			const botFacts = botSession ? model.botFactsFromMessages(model.items(history), botName ?? agent) : [];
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
			// Own the fork so it stays out of the sidebar list with an "evolve" badge until it is archived below.
			setOwner(forkId, { hideFromList: true, badge: "evolve" });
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
				botAgent: agent,
				botName,
				isBot: botSession,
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
				if (saved.conflict) split.pending = { memories: split.pending ? split.pending.memories : [], lessons: split.pending ? split.pending.lessons : [], skill: split.auto.skill };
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
						// The bot facts this session's bot wrote (capped in botFactsFromMessages), so the card can
						// badge a proposal that repeats one without ever reading Bots' files.
						botFacts: botFacts.length > 0 ? botFacts : undefined,
					}),
				);
				outcome = "queued";
			} else if (learnedCount > 0) {
				outcome = "learned";
			}
		} finally {
			delete running[sessionId];
			// Fire at once, before the archive below: the host re-asks show, so the pill stops saying
			// "Evolving…" (or switches to the learned flash) without waiting for that request.
			changed.Fire();
			if (busy) busy.Dismiss();
			// The server unarchives a session on a prompt: put the reviewer back out of the list, on its own server.
			if (forkId && !disposed && serverKey() === key) {
				// Clear the ownership mark before archiving so the archived fork is not left owned by Evolve.
				setOwner(forkId, null);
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
					correction: memory.correction === true ? true : undefined,
					previous: previous
						? { text: previous.text, evidence: previous.evidence, at: previous.at, kind: previous.kind, fix: previous.fix, reinforced: previous.reinforced, correction: previous.correction === true ? true : undefined }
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
			// Only the entries this call just learned count towards the pill flash, not the whole Learned list.
			flashLearned(learned.length);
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

	// Deleting memories and skills (irreversible, so the rows ask twice; see deleteControls below). `deleting` holds the
	// rows being deleted ("m:<project>:<topic>" or "s:<id>"); `confirming` is the one row waiting for its second press.
	const deleting = {};
	let confirming = null;

	// The right-hand controls of a deletable row: a trash icon button, then (same row, only one at a time) a danger
	// "Delete" button and a cancel icon button, and a loader while the deletion runs. `onConfirm` does the deletion.
	function deleteControls(deleteKey, onConfirm) {
		if (deleting[deleteKey] === true) {
			return [ui.loader({ key: "deleting-" + deleteKey, size: 14, shrink: false })];
		}
		if (confirming === deleteKey) {
			return [
				ui.button({
					key: "confirm-delete-" + deleteKey,
					text: t("action.confirmDelete"),
					variant: "danger",
					size: "small",
					shrink: false,
					onPress: () => {
						confirming = null;
						task.spawn(async () => {
							await onConfirm();
						});
					},
				}),
				ui.iconButton({
					key: "cancel-delete-" + deleteKey,
					icon: "close-small",
					variant: "ghost-muted",
					size: "small",
					shrink: false,
					label: t("action.cancel"),
					help: t("action.cancel"),
					onPress: () => {
						confirming = null;
						changed.Fire();
					},
				}),
			];
		}
		return [ui.iconButton({
			key: "delete-" + deleteKey,
			icon: "outline-trash",
			variant: "ghost-muted",
			size: "small",
			shrink: false,
			label: t("action.delete"),
			help: t("action.delete"),
			onPress: () => {
				confirming = deleteKey;
				changed.Fire();
			},
		})];
	}

	// Deletes one stored memory or lesson (same topic, same scope) for good: it leaves the Store, the "Just learned"
	// rows for it can no longer be undone, a rejection keeps the reviewer from proposing it again for 30 days, and the
	// AGENTS.md block of its scope is rewritten without it. cleanRejected only keeps "undo" or "discard" as a source,
	// so the rejection is recorded as a discard (a "delete" source would be rewritten to that anyway).
	async function deleteMemory(topic, project) {
		const scopeProject = typeof project === "string" && project !== "" ? project : undefined;
		const deleteKey = "m:" + (scopeProject ?? "") + ":" + topic;
		if (deleting[deleteKey] === true) {
			return;
		}
		const current = getState();
		const target = model.memoriesFor(current.memories, scopeProject).find((m) => m.topic === topic);
		if (!target) {
			if (confirming === deleteKey) confirming = null;
			changed.Fire();
			return;
		}
		deleting[deleteKey] = true;
		changed.Fire();
		try {
			const now = Date.now();
			let next = {
				...current,
				memories: current.memories.filter((m) => !(isTable(m) && m.topic === topic && model.projectOf(m) === scopeProject)),
			};
			for (const item of model.toList(current.learned)) {
				if (isTable(item) && item.kind === "memory" && item.topic === topic && model.projectOf(item) === scopeProject) {
					next = model.updateLearned(next, item.id, { undone: true });
				}
			}
			next = model.addRejected(next, [{
				kind: target.kind === "lesson" ? "lesson" : "memory",
				topic,
				text: target.text,
				project: scopeProject,
				count: 1,
				at: now,
				source: "discard",
			}], now);
			setState(next);
			let ok = false;
			try {
				ok = await syncAgents(scopeProject);
			} catch (e) {
				log("AGENTS.md sync after delete: " + String(e));
			}
			toast.Show(ok
				? { title: t("toast.memoryDeleted"), variant: "success" }
				: { title: t("toast.undoneStored"), description: t("toast.approvedStored.body") });
		} finally {
			delete deleting[deleteKey];
			if (confirming === deleteKey) confirming = null;
			changed.Fire();
		}
	}

	// Deletes one skill: its folder goes only when its file is still the one Evolve wrote (files.removeSkill checks the
	// expected content, as Undo does). A file already gone counts as deleted; any other failure leaves the Store alone.
	async function deleteSkill(id) {
		const deleteKey = "s:" + id;
		if (deleting[deleteKey] === true) {
			return;
		}
		const skill = getState().skills[id];
		if (!isTable(skill)) {
			if (confirming === deleteKey) confirming = null;
			changed.Fire();
			return;
		}
		deleting[deleteKey] = true;
		changed.Fire();
		try {
			let err;
			if (typeof files.removeSkill === "function") {
				err = await files.removeSkill(processService, id, expectedSkill(id), skill.disabled === true);
			} else {
				err = "removeSkill unavailable";
			}
			const missing = err
				? (typeof files.classify === "function" ? files.classify(err) === "missing" : String(err).includes("skill missing"))
				: false;
			if (err && !missing) {
				log("delete skill: " + err);
				toast.Show({ title: t("notice.skillChanged", { id }), variant: "error" });
				return;
			}
			setState(model.forgetSkill(getState(), id));
			toast.Show({ title: t("toast.skillDeleted", { id }), variant: "success" });
		} finally {
			delete deleting[deleteKey];
			if (confirming === deleteKey) confirming = null;
			changed.Fire();
		}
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

	// Discards every pending proposal of one session with the same rejection record as discarding one.
	function discardSession(sessionId) {
		const ids = getState().queue.filter((entry) => entry.sessionId === sessionId).map((entry) => entry.id);
		for (const id of ids) discard(id);
	}

	// The session of the composer: App.Route() on 1.22, falling back to Sessions.Routed() without it.
	function routedSessionId() {
		try {
			if (app != null && typeof app.Route === "function") {
				const route = app.Route();
				return isTable(route) && typeof route.sessionId === "string" && route.sessionId !== "" ? route.sessionId : undefined;
			}
		} catch (e) {
			log("route: " + String(e));
		}
		const routed = sessions.Routed();
		return routed && typeof routed.id === "string" ? routed.id : undefined;
	}

	// The checks shared by the palette command and the two review menus (composer + menu and session row menu).
	async function manualReview(sessionId) {
		if (typeof sessionId !== "string" || sessionId === "") {
			toast.Info(t("toast.noSession"));
			return;
		}
		if (isReviewer(sessionId)) {
			toast.Info(t("toast.isReviewer"));
			return;
		}
		await review(sessionId, "manual");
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

	// `reviews` (default: as stored) counts the session's automatic reviews, for the brake on the next one.
	// `rules` (default: as stored) is the pending ruleSeen count: rules the user stated that no automatic review
	// has consumed yet, kept even with no tool calls so a chat with a bot still reviews. `lastAutoReviewAt`
	// (default: as stored) dates the last automatic review, for the rule brake. An entry is kept while it has
	// calls, reviews, pending rules or a last-review time to remember; the new fields are written only when set.
	function persistCount(sessionId, tools, reviews, rules, lastAutoReviewAt) {
		const state = getState();
		const counts = { ...state.counts };
		const saved = counts[sessionId];
		const count = typeof reviews === "number" ? reviews : saved ? saved.reviews ?? 0 : 0;
		const pendingRules = typeof rules === "number" ? rules : saved ? (saved.rules ?? (saved.ruleSeen === true ? 1 : 0)) : 0;
		const lastAuto = typeof lastAutoReviewAt === "number" ? lastAutoReviewAt : saved ? (saved.lastAutoReviewAt ?? 0) : 0;
		if (tools > 0 || count > 0 || pendingRules > 0 || lastAuto > 0) {
			const entry = { tools, at: Date.now(), reviews: count };
			if (pendingRules > 0) entry.rules = pendingRules;
			if (lastAuto > 0) entry.lastAutoReviewAt = lastAuto;
			counts[sessionId] = entry;
		} else {
			delete counts[sessionId];
		}
		// Keep the newest 100 sessions.
		const ids = Object.keys(counts).sort((a, b) => counts[b].at - counts[a].at);
		for (const id of ids.slice(100)) delete counts[id];
		setState({ ...state, counts });
	}

	function pendingRules(sessionId) {
		const saved = getState().counts[sessionId];
		return saved ? (saved.rules ?? (saved.ruleSeen === true ? 1 : 0)) : 0;
	}

	// Marks a rule the user just stated in this session as pending (persisted at once: rule messages are rare, and
	// the mark must survive until the session goes idle). No tokens are spent here; the review it may cause on
	// idle is the only cost, and only while autoReview is on.
	function recordRuleSeen(sessionId) {
		persistCount(sessionId, toolCount(sessionId), undefined, pendingRules(sessionId) + 1, undefined);
	}

	// Rule trigger, on the same event flow as the tool counting above: "message.part.updated" carries the texts
	// (a part has no role of its own), and "message.updated" teaches which message is the user's, so a text part
	// is only ever counted when its message is known to be the user's own. The mark is made whenever autoReview
	// is on or off (it costs no tokens); a review only happens on idle, while autoReview is on. Texts Bots
	// delivered (M.isNonUserText, the Bots prefixes) never count, nor do synthetic or ignored parts.
	const ruleSeenParts = {};
	const messageRoles = {};
	const pendingRuleTexts = {};

	function pruneSeen(map) {
		if (Object.keys(map).length > 500) {
			for (const key of Object.keys(map)) delete map[key];
		}
	}

	function partSessionId(data, part) {
		if (isTable(part) && typeof part.sessionID === "string") return part.sessionID;
		if (isTable(part) && typeof part.sessionId === "string") return part.sessionId;
		if (isTable(data) && typeof data.sessionID === "string") return data.sessionID;
		if (isTable(data) && typeof data.sessionId === "string") return data.sessionId;
		return eventSession(data);
	}

	function partMessageId(data, part) {
		if (isTable(part)) {
			if (typeof part.messageID === "string") return part.messageID;
			if (typeof part.messageId === "string") return part.messageId;
		}
		if (isTable(data)) {
			if (typeof data.messageID === "string") return data.messageID;
			if (typeof data.messageId === "string") return data.messageId;
			if (isTable(data.info) && typeof data.info.id === "string") return data.info.id;
			if (isTable(data.message) && typeof data.message.id === "string") return data.message.id;
		}
		return undefined;
	}

	function explicitRole(data, part) {
		const candidates = [
			isTable(part) ? part.role : undefined,
			isTable(part) ? part.messageRole : undefined,
			isTable(data) ? data.role : undefined,
			isTable(data) ? data.messageRole : undefined,
			isTable(data) && isTable(data.info) ? data.info.role : undefined,
			isTable(data) && isTable(data.message) ? model.roleOf(data.message) : undefined,
		];
		return candidates.find((value) => typeof value === "string" && value !== "");
	}

	function ruleTextKey(sessionId, messageId, text) {
		const clean = model.trim(text);
		return messageId ? "message:" + sessionId + ":" + messageId + ":" + clean : "text:" + sessionId + ":" + clean;
	}

	// One rule said once counts once: repeated updates of the same part or message are ignored after counting.
	function considerRuleText(sessionId, text, key) {
		if (typeof sessionId !== "string" || sessionId === "" || isReviewer(sessionId)) return;
		if (typeof text !== "string" || model.trim(text) === "") return;
		if (model.isNonUserText(text) || !model.looksLikeRule(text)) return;
		if (key) {
			if (ruleSeenParts[key] === true) return;
			pruneSeen(ruleSeenParts);
			ruleSeenParts[key] = true;
		}
		recordRuleSeen(sessionId);
	}

	function considerMessageTexts(sessionId, message, messageId) {
		for (const text of model.userTexts([message])) {
			considerRuleText(sessionId, text, ruleTextKey(sessionId, messageId, text));
		}
	}

	function storePendingText(messageId, pending) {
		pruneSeen(pendingRuleTexts);
		const list = pendingRuleTexts[messageId] ?? [];
		if (!list.some((item) => item.key === pending.key)) list.push(pending);
		pendingRuleTexts[messageId] = list;
	}

	// Held texts whose message event never arrived by the time the session rests: count them now. On a host that
	// sends message.updated this is almost unreachable (the role arrives with, or before, the part, and assistant
	// texts are already excluded by then); it only rescues shapes that carry a text part with no role at all.
	function flushPendingRuleTexts(sessionId) {
		for (const messageId of Object.keys(pendingRuleTexts)) {
			const pending = pendingRuleTexts[messageId];
			if (pending.length === 0 || pending[0].sessionId !== sessionId) continue;
			delete pendingRuleTexts[messageId];
			for (const item of pending) considerRuleText(item.sessionId, item.text, item.key);
		}
	}

	server.OnEvent("message.updated").Connect((event) => {
		if (disposed || event.serverId !== serverKey()) {
			return;
		}
		const data = event.data;
		if (!isTable(data)) return;
		const message = isTable(data.message) ? data.message : isTable(data.info) ? data.info : data;
		const role = model.roleOf(message) || explicitRole(data, undefined);
		const messageId = typeof message.id === "string" ? message.id : partMessageId(data, undefined);
		if (messageId && role) {
			pruneSeen(messageRoles);
			messageRoles[messageId] = role;
		}
		const sessionId = (typeof message.sessionID === "string" ? message.sessionID : undefined) ?? partSessionId(data, undefined);
		if (role === "user" && sessionId) {
			considerMessageTexts(sessionId, message, messageId);
			// A payload that carries the parts beside the info, rather than inside the message.
			if (message !== data) considerMessageTexts(sessionId, data, messageId);
		}
		if (messageId && role && pendingRuleTexts[messageId]) {
			const pending = pendingRuleTexts[messageId];
			delete pendingRuleTexts[messageId];
			if (role === "user") {
				for (const item of pending) considerRuleText(item.sessionId, item.text, item.key);
			}
		}
	});

	server.OnEvent("message.part.updated").Connect((event) => {
		if (disposed || event.serverId !== serverKey()) {
			return;
		}
		const data = event.data;
		const part = isTable(data) ? data.part : undefined;
		const sessionId = partSessionId(data, part);
		if (!sessionId || isReviewer(sessionId)) {
			return;
		}
		if (isTable(part) && part.type === "text" && typeof part.text === "string" && model.trim(part.text) !== "" && !part.synthetic && !part.ignored) {
			if (model.isNonUserText(part.text)) return;
			const messageId = partMessageId(data, part);
			const role = explicitRole(data, part) || (messageId ? messageRoles[messageId] : undefined);
			const key = messageId
				? ruleTextKey(sessionId, messageId, part.text)
				: typeof part.id === "string" && part.id !== "" ? "part:" + part.id : ruleTextKey(sessionId, undefined, part.text);
			if (role === "user") {
				considerRuleText(sessionId, part.text, key);
			} else if (role === undefined && messageId) {
				// The part beat its message event: hold its text until the role is known.
				storePendingText(messageId, { sessionId, text: part.text, key });
			} else if (role === undefined) {
				// No message to wait for either: count the text directly. A host that sends message ids always
				// gives assistant parts theirs, so they still arrive with a known role above and never land here.
				considerRuleText(sessionId, part.text, key);
			}
			return;
		}
		// Fallback for a part event carrying a whole message beside the part.
		const message = isTable(data) && isTable(data.message) ? data.message : isTable(data) && isTable(data.info) ? data.info : undefined;
		if (!message) return;
		const messageId = typeof message.id === "string" ? message.id : partMessageId(data, part);
		const role = model.roleOf(message) || explicitRole(data, part) || (messageId ? messageRoles[messageId] : undefined);
		if (role === "user") {
			considerMessageTexts(sessionId, message, messageId);
		} else if (role === undefined && messageId) {
			const text = model.textOf(message);
			if (model.trim(text) !== "" && !model.isNonUserText(text)) {
				storePendingText(messageId, { sessionId, text, key: ruleTextKey(sessionId, messageId, text) });
			}
		}
	});

	server.OnEvent("session.").Connect((event) => {
		if (disposed || event.serverId !== serverKey() || !DONE[event.type]) {
			return;
		}
		const sessionId = eventSession(event.data);
		if (!sessionId || isReviewer(sessionId)) return;
		flushPendingRuleTexts(sessionId);
		// A rule-only session (a chat with a bot, say) may have no live tool entry at all: a pending rule in the
		// persisted counts is enough to decide here. Without either, there is nothing to decide.
		const rules = pendingRules(sessionId);
		if (event.type !== "session.idle" || (!live[sessionId] && rules === 0)) {
			return;
		}
		const tools = toolCount(sessionId);
		const info = sessions.Get(sessionId);
		const saved = getState().counts[sessionId];
		const reviews = saved ? saved.reviews ?? 0 : 0;
		const now = Date.now();
		// Two triggers, same brakes otherwise (reviewer sessions and busy sessions never review): enough tool
		// calls since the last review, or a rule the user stated still pending. AUTO_REVIEW_REPEAT governs only
		// the tool trigger; the rule trigger has its own brake (one review per stated rule, consumed below, and
		// at least M.RULE_REVIEW_MIN_GAP since this session's last automatic review).
		const due = autoReview()
			&& !(info && info.busy)
			&& ((live[sessionId] && model.autoReviewDue(tools, reviews, settings().autoThreshold))
				|| model.ruleReviewDue(rules, saved ? saved.lastAutoReviewAt : undefined, now));
		if (!due) {
			// The persisted count becomes the base again on the next tool part; the part ids are not needed. A
			// rule pending within its gap (or while autoReview or the session is busy) stays pending for a later idle.
			persistCount(sessionId, tools, reviews, rules, saved ? saved.lastAutoReviewAt : undefined);
			delete live[sessionId];
			return;
		}
		// Reset first: a failed review must not fire again on the next idle. The pending rules are consumed by
		// this review either way (its history already contains them), and the review time starts the rule brake.
		delete live[sessionId];
		persistCount(sessionId, 0, reviews + 1, 0, now);
		task.spawn(async () => {
			await review(sessionId, "auto", tools);
		});
	});

	// UI ---------------------------------------------------------------------------------------------------------------

	// Official Rune draws no popover card: the plugin draws the app's (AGENTS.md, Popovers).
	function popoverCard(content) {
		return ui.frame({ key: "evolve-card", w: 400, maxH: 560, radius: 12, border: "border-weak", fill: "surface-1", shadow: "floating", clip: true }, [content]);
	}

	// A panel card: one raised surface with a hairline border; the popover's pending proposals use it too. No w: "full":
	// a column parent stretches it, and a full width inside a padded parent would overflow by that padding.
	function card(key, children) {
		return ui.col({ key, fill: "surface-1", border: "border-weak", borderWidth: 1, radius: 10, pad: 12, gap: 10 }, children);
	}

	// A list card: the same surface with no padding; each row is padded on its own and rows are divided. Each row sits
	// in a column (which stretches it to the card width) instead of a full-width box, for the same padding reason.
	function listCard(key, rows) {
		const children = [];
		rows.forEach((row, index) => {
			children.push(ui.col({ key: key + "-row-" + index, px: 12, py: 10 }, [row]));
			if (index < rows.length - 1) {
				children.push(ui.divider({ key: key + "-divider-" + index, color: "border-weak" }));
			}
		});
		return ui.col({ key, fill: "surface-1", border: "border-weak", borderWidth: 1, radius: 10, pad: 0 }, children);
	}

	// The small caps label above a card, with its count badge and an optional trailing control.
	function sectionHeader(title, count, trailing) {
		const children = [ui.text(title, { size: 12, weight: "medium", color: "text-weak", wrap: true, shrink: true, minW: 0 })];
		if (count > 0) {
			children.push(ui.badge({ key: "section-badge", text: String(count), shrink: false }));
		}
		children.push(ui.spacer({ key: "section-spacer", grow: 1 }));
		if (trailing) {
			children.push(trailing);
		}
		return ui.row({ gap: 8, align: "center" }, children);
	}

	// Popover: one proposal at a time, short lines first; evidence and the skill text behind "Show details".
	let cursor = 0;
	const expanded = {};
	// The panel's Memories segmented control: this project's memories first, then the global ones.
	let memoryScope = "project";

	function section(label, rows) {
		return ui.col({ gap: 4 }, [ui.text(label, { size: 11, color: "text-weak" })].concat(rows));
	}

	// Where a memory or lesson will be written; pressing it moves it between this project and every project.
	function scopeTag(entry, list, item) {
		if (!entry.project) {
			return undefined;
		}
		const isProject = item.scope === "project";
		const key = "scope-" + list + "-" + item.topic;
		// A small outline button in a row of its own, so it hugs its text: where the item will be written, and
		// pressing it moves it between this project and every project.
		return ui.row({ key: key + "-row" }, [ui.button({
			key,
			text: isProject ? model.projectName(entry.project) : t("scopes.global"),
			icon: isProject ? "folder" : "globe",
			help: t("scope.help"),
			variant: "outline",
			size: "small",
			onPress: () => setState(model.setItemScope(getState(), entry.id, list, item.topic, isProject ? "global" : "project")),
		})]);
	}

	// One proposed item: its kind icon at the left, then the text, the scope pill and (open) the evidence.
	function entryItem(entry, list, item, icon, lines) {
		const column = [
			ui.text(item.text, { key: list + "-text-" + item.topic, size: 13, color: "text-base", wrap: true }),
		];
		if (item.correction === true) {
			// In a row of its own so the badge hugs its label under the text, as scopeTag does for its pill.
			column.push(ui.row({ key: list + "-correction-row-" + item.topic }, [
				ui.badge({ key: list + "-correction-" + item.topic, text: t("entry.correction"), help: t("entry.correction.help"), shrink: false }),
			]));
		}
		// The same rule is already in that bot's private memory: only a badge, never a block (Evolve's copy is
		// for every agent, the bot's only for that bot).
		const alsoBot = model.matchingBotFact(item.text, entry.botFacts);
		if (alsoBot && typeof alsoBot.name === "string" && model.trim(alsoBot.name) !== "") {
			column.push(ui.row({ key: list + "-alsoBot-row-" + item.topic }, [
				ui.badge({ key: list + "-alsoBot-" + item.topic, text: t("entry.alsoBot", { name: alsoBot.name }), shrink: false }),
			]));
		}
		for (const line of lines ?? []) column.push(line);
		const tag = scopeTag(entry, list, item);
		if (tag) {
			column.push(tag);
		}
		if (expanded[entry.id] === true) {
			if (list === "memories") {
				column.push(ui.text(t("entry.evidence", { quote: item.evidence }), { key: "m-evidence-" + item.topic, size: 11, color: "text-weaker", wrap: true }));
			} else {
				if (item.error) {
					column.push(ui.text(t("entry.error", { quote: item.error }), { key: "l-error-" + item.topic, size: 11, color: "text-weaker", wrap: true }));
				}
				if (item.result) {
					column.push(ui.text(t("entry.result", { quote: item.result }), { key: "l-result-" + item.topic, size: 11, color: "text-weaker", wrap: true }));
				}
			}
		}
		return ui.row({ key: list + "-" + item.topic, gap: 10, align: "start" }, [
			ui.icon(icon, { key: list + "-icon-" + item.topic, color: "icon-weak", shrink: false }),
			ui.col({ key: list + "-col-" + item.topic, grow: 1, shrink: true, minW: 0, gap: 2 }, column),
		]);
	}

	function entryView(entry) {
		const proposal = entry.proposal ?? {};
		const open = expanded[entry.id] === true;
		const rows = [
			ui.row({ key: "entry-head-" + entry.id, gap: 8, align: "center" }, [
				ui.icon("comment", { key: "entry-icon-" + entry.id, color: "icon-weaker", shrink: false }),
				ui.text(t("entry.from", { title: entry.sessionTitle ?? "" }), { size: 12, color: "text-weak", wrap: true, grow: 1, shrink: true, minW: 0 }),
				ui.text(ago(entry.created), { size: 11, color: "text-weaker", shrink: false }),
			]),
		];
		for (const memory of model.toList(proposal.memories)) {
			rows.push(entryItem(entry, "memories", memory, "outline-brain", []));
		}
		for (const lesson of model.toList(proposal.lessons)) {
			rows.push(entryItem(
				entry,
				"lessons",
				lesson,
				"outline-hexagonal-warning",
				[ui.text(t("entry.fix", { fix: lesson.fix }), { key: "l-fix-" + lesson.topic, size: 12, color: "text-weak", wrap: true })],
			));
		}
		const skill = proposal.skill;
		if (skill) {
			// The id is a single token: truncate (the host ellipsis) is the last-resort guard against it overflowing.
			const lines = [
				ui.text(skill.id, { key: "skill-id-" + entry.id, size: 13, weight: "medium", color: "text-base", wrap: true, truncate: true }),
				ui.text(skill.description, { key: "skill-desc-" + entry.id, size: 12, color: "text-weak", wrap: true }),
			];
			if (open && skill.result) {
				lines.push(ui.text(t("entry.result", { quote: skill.result }), { key: "skill-result-" + entry.id, size: 11, color: "text-weaker", wrap: true }));
			}
			if (open) {
				lines.push(
					ui.box({ key: "skill-body-" + entry.id, radius: 8, fill: "surface-2", pad: 8 }, [
						ui.text(skill.body, { size: 11, mono: true, color: "text-base", wrap: true, grow: 1, shrink: true, minW: 0 }),
					]),
				);
			}
			rows.push(ui.row({ key: "skill-" + entry.id, gap: 10, align: "start" }, [
				ui.icon("post-skill", { key: "skill-icon-" + entry.id, color: "icon-weak", shrink: false }),
				ui.col({ key: "skill-col-" + entry.id, grow: 1, shrink: true, minW: 0, gap: 2 }, lines),
			]));
		}
		const footer = [
			ui.button({
				key: "details-" + entry.id,
				icon: open ? "chevron-down" : "chevron-right",
				text: t(open ? "action.hideDetails" : "action.details"),
				variant: "ghost-muted",
				size: "small",
				shrink: false,
				onPress: () => {
					expanded[entry.id] = !open;
					changed.Fire();
				},
			}),
			ui.spacer({ key: "entry-spacer-" + entry.id, grow: 1 }),
		];
		if (approving[entry.id]) {
			footer.push(ui.text(t("entry.saving"), { size: 12, color: "text-weak", shrink: false }));
		} else {
			footer.push(
				ui.button({
					key: "discard-" + entry.id,
					text: t("action.discard"),
					variant: "ghost-muted",
					size: "small",
					shrink: false,
					onPress: () => discard(entry.id),
				}),
				ui.button({
					key: "approve-" + entry.id,
					text: t("action.approve"),
					variant: "primary",
					size: "small",
					shrink: false,
					onPress: () => {
						task.spawn(async () => {
							await approve(entry.id);
						});
					},
				}),
			);
		}
		rows.push(ui.row({ key: "entry-foot-" + entry.id, gap: 6, align: "center" }, footer));
		return card(entry.id, rows);
	}

	function renderPopover(view) {
		// Host state read in the render registers the dependency.
		const state = getState();
		const version = stateValue.Version() + changed.Version() + prefs.Version();
		return view.Memo("queue", version, () => {
			const total = state.queue.length;
			if (cursor >= total) cursor = Math.max(0, total - 1);
			const header = [
				ui.icon("graduation-cap", { color: "icon-weak", shrink: false }),
				ui.text(t("popover.title"), { size: 14, weight: "semibold", color: "text-strong", grow: 1, shrink: true, minW: 0 }),
			];
			if (total > 1) {
				header.push(
					ui.iconButton({ key: "prev", variant: "ghost", icon: "chevron-left", label: t("action.previous"), size: "small", shrink: false, onPress: () => { cursor = (cursor + total - 1) % total; changed.Fire(); } }),
					ui.text(t("popover.position", { index: cursor + 1, count: total }), { size: 12, color: "text-weak", shrink: false }),
					ui.iconButton({ key: "next", variant: "ghost", icon: "chevron-right", label: t("action.next"), size: "small", shrink: false, onPress: () => { cursor = (cursor + 1) % total; changed.Fire(); } }),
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
							shrink: false,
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
						recent.map((item) => learnedRow(state, item)),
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
			return popoverCard(ui.col({ w: "full", pad: 14, gap: 12, maxH: 560, scrollY: true }, children));
		});
	}

	// Header chip: there whenever its switch is on and this is not the reviewer fork, so Evolve stays reachable
	// from every session. At rest it is a compact graduation-cap icon button that opens this session's panel; with
	// news it shows the count and opens the queue popover, except with an empty queue (only unseen learned items
	// or notices), where pressing it opens the panel instead, because the popover only reviews proposals.
	function renderChip(view, props) {
		if (settings().headerChip === false) return undefined;
		if (typeof props.sessionId === "string" && isReviewer(props.sessionId)) return undefined;
		const state = getState();
		const _ = stateValue.Version() + changed.Version();
		const unseen = model.toList(state.learned).filter((item) => !item.undone && item.seen !== true).length;
		const count = state.queue.length + unseen;
		// Only a review of this header's session counts as busy; another session's review says nothing about this one.
		const busy = props.sessionId !== undefined && running[props.sessionId] === true;
		const key = "evolve-chip-" + (props.sessionId ?? "");
		const openThisPanel = () => {
			if (props.sessionId) openPanel({ sessionId: props.sessionId, directory: sessionDirectory(props.sessionId) });
			else openPanel({});
		};
		if (count === 0 && state.notices.length === 0 && !busy) {
			return ui.iconButton({
				key,
				icon: "graduation-cap",
				variant: "ghost-muted",
				size: "small",
				label: t("chip.open"),
				help: t("chip.open"),
				onPress: openThisPanel,
			});
		}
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
					if (state.queue.length === 0) {
						openThisPanel();
						return;
					}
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

	// Composer band (composer.before): a compact strip above the composer when the composer's session has pending
	// proposals or a review running. With proposals it shows "N proposals · Review" (opens the panel) and Discard
	// (same rejection record as the popover); while only a review runs it shows "Reviewing..." and opens the panel.
	// Nothing when there is nothing or the Composer strip switch is off, and props.draft is ignored: only the session
	// id matters.
	function renderComposerBefore(view, props) {
		if (!isTable(props)) return undefined;
		const sessionId = props.sessionId;
		if (typeof sessionId !== "string" || sessionId === "") return undefined;
		const state = getState();
		const _ = stateValue.Version() + changed.Version() + prefs.Version();
		// The Composer strip switch turns the band off without unregistering the slot.
		if (settings().composerBefore === false) return undefined;
		const mine = state.queue.filter((entry) => entry.sessionId === sessionId).length;
		const busy = running[sessionId] === true;
		if (mine === 0 && !busy) return undefined;
		const children = [
			ui.icon(busy ? "evolve-working" : "graduation-cap", { key: "composer-before-icon", color: "icon-weak", shrink: false }),
			ui.button({
				key: "evolve-composer-review-" + sessionId,
				text: mine > 0 ? t("composer.review", { count: mine }) : t("composer.reviewing"),
				variant: "ghost-muted",
				size: "small",
				shrink: false,
				onPress: () => openPanel({ sessionId, directory: sessionDirectory(sessionId) }),
			}),
		];
		if (mine > 0) {
			children.push(ui.button({
				key: "evolve-composer-discard-" + sessionId,
				text: t("action.discard"),
				variant: "ghost-muted",
				size: "small",
				shrink: false,
				onPress: () => discardSession(sessionId),
			}));
		}
		return ui.row({ key: "evolve-composer-before", gap: 6, align: "center" }, children);
	}

	const PANEL = "evolve";
	// directory -> resolved project root ("" when the folder has none), filled async by resolveProject.
	const projectCache = new Map();

	function sessionDirectory(sessionId) {
		if (!sessionId) return "";
		try {
			const info = sessions.Get(sessionId);
			return info && typeof info.directory === "string" ? info.directory : "";
		} catch (e) {
			return "";
		}
	}

	// The longest known project root that is an ancestor of the directory: the synchronous fallback while
	// files.projectRoot (a spawned shell probe) has not resolved yet.
	function knownProjectFor(directory, state) {
		if (typeof directory !== "string" || directory === "") return "";
		const roots = new Set(model.projects(state.memories));
		for (const entry of state.queue) if (entry.project) roots.add(entry.project);
		for (const item of model.toList(state.learned)) if (item.project) roots.add(item.project);
		const dir = directory.toLowerCase();
		let best = "";
		for (const root of roots) {
			const r = root.toLowerCase();
			const under = dir === r || dir.startsWith(r.endsWith("\\") || r.endsWith("/") ? r : r + "\\") || dir.startsWith(r + "/");
			if (under && root.length > best.length) best = root;
		}
		return best;
	}

	function resolveProject(directory) {
		if (typeof directory !== "string" || directory === "" || projectCache.has(directory)) return;
		if (typeof files.projectRoot !== "function" || typeof task.spawn !== "function") return;
		projectCache.set(directory, "");
		task.spawn(async () => {
			try {
				const root = await files.projectRoot(processService, directory);
				if (typeof root === "string" && root !== "") projectCache.set(directory, root);
			} catch (e) {}
			if (!disposed) changed.Fire();
		});
	}

	function projectFor(directory, state) {
		if (!settings().projectMemories) return "";
		if (typeof directory !== "string" || directory === "") return "";
		return projectCache.get(directory) || knownProjectFor(directory, state);
	}

	// Composer pill: always shown with a label, so the host never draws its capsule with an empty text hole.
	// For 12 seconds after Evolve learns something (saveItems calls flashLearned) it shows the animated
	// "evolve-learned" icon with the "Evolved +N" label and a success tone, even when the Composer pill
	// setting is off; a reviewer session never shows it. While a review of this session runs (busy) it
	// shows the calmer "evolve-working" icon and "Evolving…" whether the pill setting is on or off, so the
	// user can tell Evolve is working: with the pill off it hides as soon as the review ends, unless the
	// learned flash is showing, in which case it hides when that flash expires. Otherwise, with news for
	// this session (proposals, unseen learned items or notices) it highlights the count; at rest it stays
	// muted with the number of memories this session reads. Only a fresh install with nothing saved hides
	// it. Clicking it opens the panel scoped to this session. No renderMenu: with one, the host shows its
	// fixed 320pt popover and run never fires.
	function pillView(props) {
		const state = getState();
		const _ = stateValue.Version() + changed.Version() + prefs.Version();
		const sessionId = props && props.sessionId;
		if (typeof sessionId === "string" && isReviewer(sessionId)) return undefined;
		// The learned flash appears even with the pill setting off: the user asked to see Evolve learn, briefly.
		if (Date.now() < learnedFlash.until) {
			return {
				icon: "evolve-learned",
				label: t("pill.evolved", { count: learnedFlash.count }),
				title: t("pill.evolved.title", { count: learnedFlash.count }),
				tone: "success",
			};
		}
		// A running review appears even with the pill setting off, so the user can tell Evolve is working.
		const busy = sessionId !== undefined && running[sessionId] === true;
		if (busy) {
			return {
				icon: "evolve-working",
				label: t("pill.evolving"),
				title: t("pill.title"),
				tone: state.notices.length > 0 ? "warning" : "accent",
			};
		}
		if (settings().composerPill === false) return undefined;
		const unseen = model.toList(state.learned).filter((item) => !item.undone && item.seen !== true).length;
		const mine = state.queue.filter((entry) => entry.sessionId === sessionId).length;
		const count = mine + unseen;
		const notices = state.notices.length;
		if (count === 0 && notices === 0) {
			const directory = (props && typeof props.directory === "string" && props.directory) || sessionDirectory(sessionId);
			resolveProject(directory);
			const project = projectFor(directory, state);
			const visible = model.visibleMemories(state.memories, project).length;
			if (visible === 0 && Object.keys(state.skills).length === 0) return undefined;
			return {
				icon: "graduation-cap",
				label: String(visible),
				title: t("pill.restTitle", { count: visible }),
				tone: undefined,
			};
		}
		return {
			icon: "graduation-cap",
			label: String(count > 0 ? count : notices),
			title: t("pill.title"),
			tone: notices > 0 ? "warning" : "accent",
		};
	}

	function openPanel(props) {
		const sessionId = props && props.sessionId;
		const directory = (props && typeof props.directory === "string" && props.directory) || sessionDirectory(sessionId);
		resolveProject(directory);
		if (layout && typeof layout.OpenPanel === "function") {
			if (sessionId) layout.OpenPanel(PANEL, { sessionId });
			else layout.OpenPanel(PANEL);
		} else {
			popover.Toggle({ id: "queue", anchorKey: "evolve-chip-" + (sessionId ?? ""), triggerKey: "evolve-chip-" + (sessionId ?? ""), side: "bottom", align: "end" });
		}
		task.spawn(async () => {
			await task.wait(1);
			if (!disposed) setState(model.markLearnedSeen(getState()));
		});
	}

	function learnedRow(state, item) {
		const text = item.kind === "memory"
			? item.text + (item.reinforce ? " · " + t("learned.reinforced") : "") + (item.project ? " · " + model.projectName(item.project) : "")
			: t(item.created ? "learned.skillNew" : "learned.skillUpdated", { id: item.skillId });
		const children = [
			ui.icon("check-small", { key: "learned-icon-" + item.id, color: "status-success", shrink: false }),
			ui.text(text, { size: 13, color: item.seen === true ? "text-weak" : "text-base", wrap: true, grow: 1, shrink: true, minW: 0 }),
		];
		if (item.correction === true) {
			children.push(ui.badge({ key: "learned-correction-" + item.id, text: t("entry.correction"), help: t("entry.correction.help"), shrink: false }));
		}
		if (!item.undone && model.canUndo(state, item)) {
			children.push(undoing[item.id]
				? ui.loader({ key: "undo-loading-" + item.id, size: 14, shrink: false })
				: ui.iconButton({
					key: "undo-" + item.id,
					icon: "outline-undo",
					variant: "ghost-muted",
					size: "small",
					shrink: false,
					label: t("action.undo"),
					help: t("action.undo"),
					onPress: () => {
						task.spawn(async () => {
							await undo(item.id);
						});
					},
				}));
		}
		return ui.row({ key: item.id, gap: 8, align: "center" }, children);
	}

	// The memories of one scope for the panel: the chosen scope's rows (six at a time), the visible total and
	// the other projects' summary. A memory already shown under "Just learned" (same topic or text in the same
	// scope) is not repeated here.
	function memoryGroups(state, project, shownLearned, scope) {
		const shown = model.toList(shownLearned).filter((item) => isTable(item) && item.kind === "memory");
		const isShown = (memory) => shown.some((item) =>
			model.projectOf(item) === model.projectOf(memory)
			&& (item.topic === memory.topic || item.text === memory.text));
		const forProject = scope === "project" && Boolean(project);
		const full = forProject ? model.memoriesFor(state.memories, project) : model.memoriesFor(state.memories);
		const list = full.filter((memory) => !isShown(memory));
		// What does not fit in the block is judged on the full scope list, the just-learned rows included.
		const omitted = new Set(model.omittedFromBlock(full, forProject, settings().blockCap).map((m) => m.topic));
		const warn = settings().lossWarnings;
		const scopeId = forProject ? "this-project" : "global";
		const open = expanded["mem-" + scopeId] === true;
		const rows = list.slice(0, open ? list.length : 6).map((m) => {
			const lines = [ui.text(m.text, { key: "mem-text-" + scopeId + "-" + m.topic, size: 13, color: "text-base", wrap: true })];
			if (m.kind === "lesson" && m.fix) {
				lines.push(ui.text(t("entry.fix", { fix: m.fix }), { key: "mem-fix-" + scopeId + "-" + m.topic, size: 12, color: "text-weak", wrap: true }));
			}
			const children = [
				ui.icon(m.kind === "lesson" ? "outline-hexagonal-warning" : "outline-brain", { key: "mem-icon-" + scopeId + "-" + m.topic, color: "icon-weaker", shrink: false }),
				ui.col({ key: "mem-col-" + scopeId + "-" + m.topic, grow: 1, shrink: true, minW: 0, gap: 2 }, lines),
			];
			// While this row is confirming or deleting, the badges at the right give way to the delete controls.
			const memProject = model.projectOf(m);
			const memDeleteKey = "m:" + (memProject ?? "") + ":" + m.topic;
			if (confirming !== memDeleteKey && deleting[memDeleteKey] !== true) {
				if ((m.reinforced ?? 0) > 0) {
					children.push(ui.badge({ key: "mem-reinforced-" + scopeId + "-" + m.topic, text: "×" + m.reinforced, shrink: false }));
				}
				if (warn && omitted.has(m.topic)) {
					children.push(ui.badge({ key: "mem-outside-" + scopeId + "-" + m.topic, text: t("panel.outsideBlock"), help: t("panel.outsideBlock.help"), shrink: false }));
				}
			}
			children.push(...deleteControls(memDeleteKey, () => deleteMemory(m.topic, memProject)));
			return ui.row({ key: "mem-row-" + scopeId + "-" + m.topic, gap: 8, align: "start" }, children);
		});
		if (list.length === 0) {
			rows.push(ui.text(t("panel.emptyMemories"), { key: "mem-empty-" + scopeId, size: 13, color: "text-weak", wrap: true }));
		}
		if (list.length > 6) {
			rows.push(ui.button({
				key: "mem-toggle-" + scopeId,
				text: open ? t("panel.showLess") : t("panel.showAll", { count: list.length }),
				variant: "ghost-muted",
				size: "small",
				onPress: () => {
					expanded["mem-" + scopeId] = !open;
					changed.Fire();
				},
			}));
		}
		const others = model.toList(state.memories).filter((m) => isTable(m) && model.projectOf(m) && model.projectOf(m) !== project && !isShown(m));
		return { rows, total: list.length, others: others.length, otherProjects: model.projects(others).length };
	}

	// One compact row per skill: icon, id and short usage detail, Keep when stale, the on/off switch and delete.
	function skillPanelRows(state) {
		const now = Date.now();
		const stale = {};
		for (const item of model.staleSkills(state, now, settings().staleDays)) stale[item.id] = true;
		const ids = Object.keys(state.skills).sort((a, b) => Number(Boolean(stale[b])) - Number(Boolean(stale[a])) || a.localeCompare(b));
		return ids.map((id) => {
			const skill = state.skills[id];
			const off = skill.disabled === true;
			const neverUsed = (skill.uses ?? 0) === 0 && !(typeof skill.used === "number" && skill.used > 0);
			let detail;
			let detailColor = "text-weaker";
			if (off) {
				detail = t("panel.skillOff");
			} else if (stale[id]) {
				detail = t("panel.skillStale", { days: settings().staleDays });
				detailColor = "status-warning";
			} else if (neverUsed) {
				detail = t("panel.skillNotUsedYet");
			} else {
				detail = t("panel.skillUsed", { when: ago(skill.used), count: skill.uses ?? 0 });
			}
			// Under the id: a one-line preview of what the skill does (size 12, text-weak), then the usage
			// detail. UiTextProps caps text at maxLines (1.15) and truncate ends it with an ellipsis; the
			// 70-character preview keeps the node itself short, and shrink/minW keep the column in the card.
			const textLines = [
				// The id is a single token: truncate (the host ellipsis) guards against it overflowing the row.
				ui.text(id, { key: "skill-name-" + id, size: 13, color: "text-base", wrap: true, truncate: true, shrink: true, minW: 0 }),
			];
			const shortDescription = typeof skill.description === "string" ? model.preview(model.oneLine(skill.description), 70) : "";
			if (shortDescription !== "") {
				textLines.push(ui.text(shortDescription, { key: "skill-desc-" + id, size: 12, color: "text-weak", wrap: true, truncate: true, maxLines: 1, shrink: true, minW: 0 }));
			}
			textLines.push(ui.text(detail, { key: "skill-detail-" + id, size: 11, color: detailColor, wrap: true, shrink: true, minW: 0 }));
			// Hovering the text shows what the skill does: help is a plain string on UiBoxProps, so the
			// multiline summary (description plus procedure lines) fits without a rich ui.tooltip wrapper.
			// The panel sits at the right, so the tooltip opens to its left.
			const textProps = { key: "skill-col-" + id, grow: 1, shrink: true, minW: 0, gap: 1 };
			const summary = model.skillSummary(skill);
			if (summary !== "") {
				textProps.help = summary;
				textProps.helpSide = "left";
			}
			const children = [
				ui.icon("post-skill", { key: "skill-icon-" + id, color: "icon-weaker", shrink: false }),
				ui.col(textProps, textLines),
			];
			// While this row is confirming or deleting, Keep and the switch give way to the delete controls.
			const skillDeleteKey = "s:" + id;
			if (confirming !== skillDeleteKey && deleting[skillDeleteKey] !== true) {
				if (stale[id] && !off) {
					children.push(ui.button({ key: "keep-" + id, text: t("action.keep"), variant: "ghost-muted", size: "small", shrink: false, onPress: () => keepSkill(id) }));
				}
				children.push(ui.switch({
					key: "skill-switch-" + id,
					checked: !off,
					label: id,
					shrink: false,
					disabled: toggling[id] === true,
					onChange: (event) => {
						task.spawn(async () => {
							await setSkillEnabled(id, event.checked === true);
						});
					},
				}));
			}
			children.push(...deleteControls(skillDeleteKey, () => deleteSkill(id)));
			return ui.row({ key: "skill-" + id, gap: 8, align: "center" }, children);
		});
	}

	function renderPanel(view, props) {
		const state = getState();
		const version = stateValue.Version() + changed.Version() + prefs.Version();
		const sessionId = props && props.sessionId;
		return view.Memo("panel-" + (sessionId ?? ""), version, () => {
			const directory = (props && typeof props.directory === "string" && props.directory) || sessionDirectory(sessionId);
			resolveProject(directory);
			const project = projectFor(directory, state);
			let title = "";
			try {
				const info = sessionId ? sessions.Get(sessionId) : undefined;
				title = info && typeof info.title === "string" ? info.title : "";
			} catch (e) {}
			const queue = [...state.queue].sort((a, b) => Number(b.sessionId === sessionId) - Number(a.sessionId === sessionId) || (a.created ?? 0) - (b.created ?? 0));
			const skillCount = Object.keys(state.skills).length;
			const sessionTitlePart = sessionId ? title || t("panel.thisSession") : title;
			const scopeLine = [project ? model.projectName(project) : t("scopes.global"), sessionTitlePart].filter(Boolean).join(" · ");
			// The same checks as the "review" command: no session, or a reviewer session, is never reviewed.
			const onReview = () => {
				if (!sessionId) {
					toast.Info(t("toast.noSession"));
					return;
				}
				if (isReviewer(sessionId)) {
					toast.Info(t("toast.isReviewer"));
					return;
				}
				task.spawn(async () => {
					await review(sessionId, "manual");
				});
			};
			const headerRow = [
				ui.icon("graduation-cap", { color: "icon-weak", shrink: false }),
				ui.text(t("panel.title"), { size: 15, weight: "semibold", color: "text-strong", grow: 1, shrink: true, minW: 0 }),
				ui.iconButton({
					key: "review-now",
					icon: "refresh",
					variant: "ghost-muted",
					size: "small",
					shrink: false,
					label: t("panel.review"),
					help: t("panel.review"),
					disabled: running[sessionId] === true,
					onPress: onReview,
				}),
			];
			// Settings live behind Layout.OpenSettings (the page id given to AddSettingsPage below).
			if (layout && typeof layout.OpenSettings === "function") {
				headerRow.push(ui.iconButton({
					key: "open-settings",
					icon: "settings-gear",
					variant: "ghost-muted",
					size: "small",
					shrink: false,
					label: t("panel.settings"),
					help: t("panel.settings"),
					onPress: () => layout.OpenSettings("evolve"),
				}));
			}
			const children = [
				ui.col({ key: "panel-header", w: "full", gap: 4 }, [
					ui.row({ gap: 8, align: "center" }, headerRow),
					ui.text(scopeLine, { size: 12, color: "text-weaker", wrap: true }),
				]),
			];
			state.notices.forEach((noticeItem, index) => {
				const calloutRow = [
					ui.icon("warning", { color: "status-warning", shrink: false }),
					ui.text(t(noticeItem.key, noticeItem.args), { size: 12, color: "text-base", wrap: true, grow: 1, shrink: true, minW: 0 }),
				];
				if (index === state.notices.length - 1) {
					calloutRow.push(ui.iconButton({
						key: "clear-notices",
						icon: "close-small",
						variant: "ghost-muted",
						size: "small",
						shrink: false,
						label: t("action.clear"),
						onPress: () => setState({ ...getState(), notices: [] }),
					}));
				}
				children.push(ui.box({ key: "notice-callout-" + index, w: "full", fill: "status-warning-bg", radius: 8, pad: 10 }, [
					ui.row({ gap: 8, align: "center" }, calloutRow),
				]));
			});
			const justLearned = model.toList(state.learned)
				.filter((item) => !item.undone && model.canUndo(state, item))
				.slice(-5)
				.reverse();
			const isEmpty = queue.length === 0 && justLearned.length === 0 && state.memories.length === 0 && skillCount === 0;
			if (running[sessionId] === true) {
				children.push(ui.row({ key: "panel-reviewing", gap: 8, align: "center" }, [
					ui.loader({ key: "panel-reviewing-loader", size: 14 }),
					ui.shimmer(t("panel.reviewing"), { size: 12 }),
				]));
			}
			if (isEmpty) {
				children.push(ui.col({ key: "panel-empty", w: "full", pad: 24, gap: 8, align: "center" }, [
					ui.icon("graduation-cap", { key: "panel-empty-icon", size: 28, color: "icon-weaker" }),
					ui.text(t("panel.emptyTitle"), { size: 14, weight: "medium", color: "text-strong", wrap: true, textAlign: "center" }),
					ui.text(t("panel.emptyBody"), { size: 12, color: "text-weak", wrap: true, textAlign: "center" }),
					ui.button({
						key: "empty-review",
						text: t("panel.emptyReview"),
						variant: "primary",
						size: "small",
						disabled: running[sessionId] === true,
						onPress: onReview,
					}),
				]));
			} else {
				const metricColumn = (value, label, key) => ui.col({ key, grow: 1, shrink: true, minW: 0, align: "center", gap: 2 }, [
					ui.metric({ key: key + "-value", value, text: String(value), size: 20, weight: "semibold", tabular: true, color: "text-strong" }),
					ui.text(t(label), { size: 11, color: "text-weak" }),
				]);
				children.push(ui.box({ key: "panel-metrics", w: "full", fill: "surface-1", border: "border-weak", borderWidth: 1, radius: 10, py: 12 }, [
					ui.row({ w: "full", gap: 8, align: "stretch" }, [
						metricColumn(queue.length, "panel.metric.pending", "metric-pending"),
						ui.divider({ key: "metric-divider-1", vertical: true, color: "border-weak" }),
						metricColumn(state.memories.length, "panel.metric.memories", "metric-memories"),
						ui.divider({ key: "metric-divider-2", vertical: true, color: "border-weak" }),
						metricColumn(skillCount, "panel.metric.skills", "metric-skills"),
					]),
				]));
				if (queue.length > 0) {
					children.push(ui.col({ key: "section-pending", w: "full", gap: 8 }, [
						sectionHeader(t("panel.pending"), queue.length),
						...queue.map((entry) => entryView(entry)),
					]));
				}
				if (justLearned.length > 0) {
					children.push(ui.col({ key: "section-learned", w: "full", gap: 8 }, [
						sectionHeader(t("panel.justLearned"), justLearned.length),
						listCard("learned-list", justLearned.map((item) => learnedRow(state, item))),
					]));
				}
				const effectiveScope = project ? memoryScope : "global";
				const groups = memoryGroups(state, project, justLearned, effectiveScope);
				const scopeControl = project ? ui.segmented({
					key: "memory-scope",
					items: [
						{ id: "project", icon: "folder", label: t("panel.scopeProject") },
						{ id: "global", icon: "globe", label: t("scopes.global") },
					],
					value: effectiveScope,
					onChange: (event) => {
						memoryScope = event.value === "global" ? "global" : "project";
						changed.Fire();
					},
				}) : undefined;
				const memorySection = [
					sectionHeader(t("panel.memories"), groups.total, scopeControl),
					listCard("memory-list-" + effectiveScope, groups.rows),
				];
				if (groups.otherProjects > 0) {
					memorySection.push(ui.text(
						t("panel.alsoOtherProjects", { count: groups.otherProjects }) + " · " + t("scopes.memories", { count: groups.others }),
						{ size: 11, color: "text-weaker", wrap: true },
					));
				}
				children.push(ui.col({ key: "section-memories", w: "full", gap: 8 }, memorySection));
				if (settings().maintenance && skillCount > 0) {
					children.push(ui.col({ key: "section-skills", w: "full", gap: 8 }, [
						sectionHeader(t("panel.skills"), skillCount),
						listCard("skills-list", skillPanelRows(state)),
					]));
				}
			}
			return ui.col({ w: "full", h: "full" }, [
				ui.col({ grow: 1, minH: 0, scrollY: true }, [
					ui.col({ w: "full", pad: 16, gap: 16 }, children),
				]),
			]);
		});
	}

	// The feature switches at the top of Settings › Evolve, in this order, FEATURE_COLUMNS to a row.
	const FEATURES = ["autoReview", "memories", "lessons", "skills", "projectMemories", "reinforce", "rejectedGuard", "lossWarnings", "headerChip", "composerPill", "composerBefore", "sideMenu", "maintenance"];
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

	// Skill maintenance: Evolve's skills with their last use; unused ones are offered for disabling, and any can be deleted.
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
				? [ui.text(t("entry.saving"), { size: 12, color: "text-weak", shrink: false })]
				: off
					? [ui.button({ key: "enable-" + id, text: t("action.enable"), variant: "ghost-muted", size: "small", shrink: false, onPress: () => task.spawn(async () => { await setSkillEnabled(id, true); }) })]
					: stale[id]
						? [
								ui.button({ key: "keep-" + id, text: t("action.keep"), variant: "ghost-muted", size: "small", shrink: false, onPress: () => keepSkill(id) }),
								ui.button({ key: "disable-" + id, text: t("action.disable"), variant: "primary", size: "small", shrink: false, onPress: () => task.spawn(async () => { await setSkillEnabled(id, false); }) }),
							]
						: [ui.button({ key: "disable-" + id, text: t("action.disable"), variant: "ghost-muted", size: "small", shrink: false, onPress: () => task.spawn(async () => { await setSkillEnabled(id, false); }) })];
			// Deleting sits beside the existing buttons, with the same two-step confirmation as the panel rows.
			if (!toggling[id]) buttons.push(...deleteControls("s:" + id, () => deleteSkill(id)));
			// UiSettingsRowProps carries help, so hovering the row shows the same summary as in the panel.
			const rowProps = { id: "skill-" + id, title: id, description: detail };
			const summary = model.skillSummary(skill);
			if (summary !== "") rowProps.help = summary;
			return ui.settingsRow(rowProps, ui.row({ gap: 6, align: "center" }, buttons));
		});
		if (rows.length === 0) {
			rows.push(ui.settingsRow({ id: "skills-none", title: t("maintenance.none"), description: t("maintenance.none.description") }));
		}
		rows.unshift(choiceRow("staleDays"));
		return listSection(t("maintenance.title"), t("maintenance.description", { days: settings().staleDays }), rows);
	}

	// Contributions ---------------------------------------------------------------------------------------------------

	ctx.AddSlot({ id: "chip", at: "session.header", order: -30, render: renderChip });
	try {
		if (typeof ctx.AddSlot === "function") {
			ctx.AddSlot({ id: "composerBefore", at: "composer.before", order: 10, render: renderComposerBefore });
		}
	} catch (e) {
		log("composer.before slot unavailable: " + String(e));
	}
	ctx.AddPopover({ id: "queue", title: t("popover.title"), width: 400, render: renderPopover });
	try {
		if (typeof ctx.AddComposerPill === "function") {
			ctx.AddComposerPill({ id: "evolve", order: -30, show: pillView, run: openPanel });
		}
	} catch (e) {
		log("composer pill unavailable: " + String(e));
	}
	try {
		if (typeof ctx.AddPanel === "function") {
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
		}
	} catch (e) {
		log("panel unavailable: " + String(e));
	}

	ctx.AddCommand({
		id: "review",
		title: t("command.review"),
		description: t("command.review.description"),
		keywords: "evolve learn skill memory review improve aprender revisar mejorar memoria",
		section: "session",
		requiresSession: true,
		run: async () => {
			await manualReview(routedSessionId());
		},
	});

	ctx.AddCommand({
		id: "openPanel",
		title: t("command.openPanel"),
		description: t("command.openPanel.description"),
		keywords: "evolve panel learned memories skills abrir panel aprendido memorias skills",
		bind: "mod+alt+e",
		section: "session",
		requiresSession: true,
		run: async () => {
			const routed = sessions.Routed();
			if (!routed) {
				toast.Info(t("toast.noSession"));
				return;
			}
			openPanel({ sessionId: routed.id, directory: sessionDirectory(routed.id) });
		},
	});

	// The "+" menu of the side panel (and its New tab view): Evolve next to Browser, Tasks and the rest, with the
	// open command's shortcut. `when` is read on every render, so the Side menu switch takes effect at once.
	try {
		if (typeof ctx.AddMenuItem === "function") {
			ctx.AddMenuItem({
				menu: "session.panel",
				id: "open",
				order: 42,
				title: t("panel.title"),
				icon: "graduation-cap",
				keybind: ctx.id + ".openPanel",
				when: () => settings().sideMenu !== false,
				opened: (sessionId) => layout != null && typeof layout.PanelState === "function" && layout.PanelState(PANEL, sessionId) !== "closed",
				run: () => {
					const routed = sessions.Routed();
					openPanel(routed ? { sessionId: routed.id, directory: sessionDirectory(routed.id) } : {});
				},
			});
		}
	} catch (e) {
		log("side menu unavailable: " + String(e));
	}

	// Review menus: the composer's "+" menu takes the session from App.Route(); a session row's menu receives its
	// own session id, so it can review a session without switching to it. Both guard the host contribution.
	function runReviewLater(sessionId) {
		if (typeof task !== "undefined" && task && typeof task.spawn === "function") {
			task.spawn(async () => {
				await manualReview(sessionId);
			});
			return;
		}
		const started = manualReview(sessionId);
		if (started && typeof started.catch === "function") {
			started.catch((e) => log("review: " + String(e)));
		}
	}
	try {
		if (typeof ctx.AddMenuItem === "function") {
			ctx.AddMenuItem({
				menu: "composer.add",
				id: "reviewComposer",
				order: 42,
				title: t("menu.review"),
				icon: "graduation-cap",
				run: () => {
					runReviewLater(routedSessionId());
				},
			});
		}
	} catch (e) {
		log("composer add menu unavailable: " + String(e));
	}
	try {
		if (typeof ctx.AddMenuItem === "function") {
			ctx.AddMenuItem({
				menu: "session.row",
				id: "reviewSessionRow",
				order: 42,
				title: t("menu.review"),
				icon: "graduation-cap",
				run: (sessionId) => {
					runReviewLater(sessionId);
				},
			});
		}
	} catch (e) {
		log("session row menu unavailable: " + String(e));
	}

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
