// Evolve's app half: once per process, so every window shares one reviewer, one set of counters and one ledger.
// It owns the state (core.js), the reviews, the curator and the undo. Server events only reach windows: each window
// passes on what it hears, asks for reviews through the `evolve` contract, and draws what is published there.
//
// The review: when a turn ends and enough has happened (or on request) it copies the skills folder, forks the session
// onto Evolve's own agent, which can read and edit only that folder (core.agentFile), and asks it to update the skill
// library. Afterwards every file that agent edited is checked and anything that breaks a rule is put back. From before
// the prompt until that check is done the review is kept in the `pending` store: if Rune closes in between, the next
// start stops the fork and finishes the check.

const plugin = require("@opencode/plugin");
const core = require("./core");
const files = require("./files");

// The end of a reviewer's turn arrives as an event; the server is also asked this often in case it was missed.
const BACKUP_SECONDS = 30;
// The event can come before the message list says so: then a few closer looks.
const POLL_SECONDS = 3;
const CLOSE_LOOKS = 3;
// How long an interrupted reviewer may take to stop.
const STOP_SECONDS = 30;
// For this long after a run keeps something, the composer pill says "Evolved +N" (N skills improved).
const FLASH_SECONDS = 12;
const PAGE = 100;
const MAX_PAGES = 50;
const RETRY_MS = 60 * 1000;
// A pending check nobody could finish in a day is closed without knowing which files the reviewer edited.
const PENDING_MS = 24 * 60 * 60 * 1000;
const LIBRARY_MS = 5 * 60 * 1000;
const NOTICES = 8;

module.exports = plugin.defineApp((ctx) => {
	const i18n = ctx.GetService("I18n");
	const server = ctx.GetService("Server");
	const store = ctx.GetService("Store");
	const contracts = ctx.GetService("Contracts");
	const processService = ctx.GetService("Process");
	files.setPlatform(ctx.GetService("App").Platform);

	const t = (key, args) => i18n.T(key, args);
	const log = (message) => console.warn("evolve: " + message);
	const isTable = core.isTable;
	let disposed = false;

	// --- State ----------------------------------------------------------------------------------------------------

	const recordValue = store.Value("record", "");
	const activityValue = store.Value("activity", "");
	const prefsValue = store.Value("prefs", {});
	const pendingValue = store.Value("pending", []);

	let state = core.joinState(recordValue.Get(), activityValue.Get());
	let saved = state;
	// Event counting changes the state on every tool call: it stays in memory until a turn ends.
	function save() {
		if (core.recordChanged(saved, state)) recordValue.Set(core.saveRecord(state));
		if (core.activityChanged(saved, state)) activityValue.Set(core.saveActivity(state, Date.now()));
		saved = state;
	}
	function setState(next) {
		state = next;
		save();
	}

	// Evolve 1.0 kept everything in one value, `state`. It is emptied only once the new ones read back the same and
	// had time to reach the disk (a Set takes up to 250 ms); a stop in between just moves it again.
	const oldValue = store.Value("state", "");
	function moveOldState() {
		const raw = oldValue.Get();
		if (!core.isOldState(raw)) return;
		state = core.mergeStates(core.loadState(raw), state);
		saved = state;
		const record = core.saveRecord(state);
		const activity = core.saveActivity(state, Date.now());
		recordValue.Set(record);
		activityValue.Set(activity);
		if (recordValue.Get() !== record || activityValue.Get() !== activity) return;
		task.delay(2, () => {
			if (!disposed && oldValue.Get() === raw) oldValue.Set("");
		});
	}
	moveOldState();
	// The curator's weekly clock starts the first time this version runs.
	setState(core.seedUses(core.seedCurator(state, Date.now()), Date.now()));

	const settings = () => core.prefs(prefsValue.Get());

	// --- What the windows see -------------------------------------------------------------------------------------

	const shared = {
		// The session under review, core.CURATOR, or undefined: one at a time in the whole app.
		active: undefined,
		learned: { until: 0, count: 0 },
		library: { status: "idle", rows: [], at: 0 },
		// Changes being undone: "<run>|<path>" -> true.
		working: {},
		// What to tell the user, for the window that asked (or whose event started it): newest last, numbered.
		notices: [],
	};
	let noticed = 0;
	function publish(patch) {
		if (disposed) return;
		Object.assign(shared, patch);
		contracts.Provide(core.CONTRACT, { data: { ...shared }, hello, event, ended, review, curate, undo, loadLibrary });
	}
	function notify(window, notice) {
		noticed++;
		publish({ notices: shared.notices.concat({ n: noticed, window, ...notice }).slice(-NOTICES) });
	}

	function flashLearned(run) {
		const kept = run.changes.filter((c) => c.status === "kept");
		const count = new Set(kept.filter((c) => c.kind !== "archived").map((c) => core.skillOf(c.rel))).size + kept.filter((c) => c.kind === "archived").length;
		if (count === 0) return;
		const now = Date.now();
		publish({ learned: { until: now + FLASH_SECONDS * 1000, count: (now < shared.learned.until ? shared.learned.count : 0) + count } });
		task.delay(FLASH_SECONDS + 0.2, () => {
			if (Date.now() >= shared.learned.until) publish({ learned: { until: 0, count: 0 } });
		});
	}

	// --- The server -----------------------------------------------------------------------------------------------

	const enc = (text) => server.EncodeUri(text);
	const sessionPath = (id, rest) => `/api/session/${enc(id)}${rest ?? ""}`;

	// Returns [json, undefined] or [undefined, reason]. key: the server the session lives on, whatever the window shows.
	async function call(key, method, path, body) {
		const response = await server.RequestAsync(method, path, body, { server: key });
		if (!response.ok) return [undefined, response.error || `${response.status} ${String(response.text ?? "").slice(0, 200)}`];
		return [response.json, undefined];
	}
	async function request(key, method, path, body) {
		const [json, err] = await call(key, method, path, body);
		return err ? [undefined, err] : [core.object(json), undefined];
	}

	// --- Skills folder and the reviewer agent ----------------------------------------------------------------------

	let paths;
	async function ensurePaths() {
		if (paths) return undefined;
		const [err, value] = await files.paths(processService);
		if (!err) paths = value;
		return err;
	}

	// Linked skills belong to another folder (a plugin's repo, another tool): the reviewer may not edit them, like the
	// locked ones. Read again before each review.
	let linked = [];
	const fenced = () => [...new Set([...settings().locked, ...linked])];

	let agentText;
	// Writes <config>/agents/evolve.md for the current locked list. Returns undefined or a reason. `again` compares the
	// file itself even when this process already wrote that text: before a review it must be what fences the reviewer.
	async function ensureAgent(again) {
		const pathsErr = await ensurePaths();
		if (pathsErr) return pathsErr;
		const windows = (await files.platform(processService)) === "windows";
		const [linkErr, names] = await files.linked(processService);
		if (linkErr) return linkErr;
		linked = names;
		const text = core.agentFile(paths.skills, fenced(), windows);
		if (text === agentText && !again) return undefined;
		const [err] = await files.writeAgent(processService, core.base64(text));
		if (err) return err;
		agentText = text;
		return undefined;
	}
	async function refreshAgent() {
		const err = await ensureAgent(false);
		if (err) log("agent file: " + err);
	}
	task.spawn(refreshAgent);
	prefsValue.Changed.Connect(() => {
		task.spawn(refreshAgent);
	});

	let libraryQueued = false;
	function loadLibrary(force) {
		if (disposed) return;
		const { status, at } = shared.library;
		if (status === "loading") {
			if (force) libraryQueued = true;
			return;
		}
		if (!force && status === "ready" && Date.now() - at < LIBRARY_MS) return;
		publish({ library: { ...shared.library, status: "loading" } });
		task.spawn(async () => {
			let err;
			let rows;
			try {
				[err, rows] = await files.inventory(processService);
			} catch (e) {
				err = String(e);
			}
			if (err) log("inventory: " + err);
			setLibrary(err ? undefined : rows);
			if (libraryQueued) {
				libraryQueued = false;
				loadLibrary(true);
			}
		});
	}
	function setLibrary(rows) {
		publish({ library: rows ? { status: "ready", rows, at: Date.now() } : { status: "error", rows: [], at: 0 } });
	}
	// The panel's count is out of date after a change; nothing is read while no panel asked for it.
	function refreshLibrary() {
		if (shared.library.status === "idle") return;
		publish({ library: { ...shared.library, at: 0 } });
		loadLibrary(true);
	}

	// --- A reviewer's turn -----------------------------------------------------------------------------------------
	//
	// job: { id (the run), kind: "review" | "curator", server, sessionId, title, reason, directory, at, forkId, after (the
	// newest message before the prompt), used (the session's counters it was given), prompted }. While `prompted`, it is in the `pending` store.

	// The job at work, what its reviewer was refused (core.trackReviewer), and how to wake its wait.
	let current;
	let refusals;
	let ending = false;
	let wake;

	const pending = () => {
		const list = pendingValue.Get();
		return Array.isArray(list) ? list.filter((j) => isTable(j) && typeof j.id === "string" && typeof j.forkId === "string") : [];
	};
	const isPending = (id) => pending().some((j) => j.id === id);
	function keepPending(job, patch) {
		pendingValue.Set(pending().filter((j) => j.id !== job.id).concat({ ...job, ...patch }));
	}
	function forget(job) {
		if (isPending(job.id)) pendingValue.Set(pending().filter((j) => j.id !== job.id));
	}

	// Resolves true as soon as the reviewer's turn ends, false after `seconds`.
	function nap(seconds) {
		if (ending) {
			ending = false;
			return Promise.resolve(true);
		}
		return new Promise((resolve) => {
			const timer = task.delay(seconds, () => {
				wake = undefined;
				resolve(false);
			});
			wake = () => {
				wake = undefined;
				ending = false;
				task.cancel(timer);
				resolve(true);
			};
		});
	}

	// { state: "empty" | "pending" | "done" | "failed", ... } (core.reviewerTurn), or undefined when the server did not answer.
	async function readTurn(job) {
		const [json, err] = await call(job.server, "GET", sessionPath(job.forkId, "/message?limit=8&order=desc"));
		if (err) return undefined;
		const rows = core.items(json);
		if (!rows.some((m) => isTable(m) && String(m.id ?? "") > job.after)) return { state: "empty" };
		return core.reviewerTurn(rows, job.after);
	}

	// { outcome: "done" | "timeout" | "failed" | "cancelled", text }
	async function waitForTurn(job, seconds) {
		const deadline = Date.now() + seconds * 1000;
		let close = 0;
		while (!disposed) {
			const left = (deadline - Date.now()) / 1000;
			if (left <= 0) return { outcome: "timeout", text: "" };
			close = (await nap(Math.min(left, close > 0 ? POLL_SECONDS : BACKUP_SECONDS))) ? CLOSE_LOOKS : close - 1;
			if (disposed) break;
			const turn = await readTurn(job);
			if (turn === undefined) continue;
			if (turn.state === "done") return { outcome: "done", text: turn.text };
			if (turn.state === "failed") {
				log("reviewer turn failed: " + turn.error);
				return { outcome: "failed", text: "" };
			}
		}
		return { outcome: "cancelled", text: "" };
	}

	// Stops the reviewer and waits until it did. False when it may still be working: nothing may be checked yet.
	async function stop(job) {
		const [, err] = await request(job.server, "POST", sessionPath(job.forkId, "/interrupt"));
		if (err) {
			log("interrupt: " + err);
			const turn = await readTurn(job);
			return turn !== undefined && turn.state !== "pending";
		}
		const ended = await waitForTurn(job, STOP_SECONDS);
		return ended.outcome === "done" || ended.outcome === "failed";
	}

	// Starts Evolve's agent in a new archived session and waits for its turn. source: { forkOf: id } forks a session,
	// { fresh: true } creates an empty one (the curator). job.forkId is set as soon as it exists, so the caller can
	// archive it whatever happens. Returns { outcome, text }: "done" | "timeout" | "cancelled" | "agent" | "model" |
	// "failed", or "running" when a reviewer that must stop did not (its check stays pending).
	async function runOnAgent(job, source, title, marker, prompt) {
		const [created, createErr] = source.forkOf
			? await request(job.server, "POST", sessionPath(source.forkOf, "/fork"), {})
			: await request(job.server, "POST", "/api/session", {});
		if (createErr || !isTable(created) || typeof created.id !== "string") {
			log("session: " + String(createErr));
			return { outcome: "failed", text: "" };
		}
		const id = created.id;
		job.forkId = id;
		if (isTable(created.location) && typeof created.location.directory === "string") job.directory = created.location.directory;
		setState(core.addReviewer(state, id));
		// A fork inherits the parent's metadata (a side chat's key would make it look like one): clear it.
		const metadata = {};
		if (isTable(created.metadata)) for (const k of Object.keys(created.metadata)) metadata[k] = null;
		metadata.evolve = { reviewer: true, ...marker, created: Date.now() };
		const [, patchErr] = await request(job.server, "PATCH", sessionPath(id), { title, metadata, archived: true });
		if (patchErr) {
			log("patch: " + patchErr);
			await request(job.server, "PATCH", sessionPath(id), { title, metadata: { evolve: metadata.evolve }, archived: true });
		}
		// Required: on any other agent the reviewer could touch the project, run commands or reach MCP servers.
		const [, switchErr] = await request(job.server, "POST", sessionPath(id, "/agent"), { agent: "evolve" });
		if (switchErr) {
			log("agent switch: " + switchErr);
			return { outcome: "agent", text: "" };
		}
		const chosen = settings().model;
		if (chosen) {
			const [, modelErr] = await request(job.server, "POST", sessionPath(id, "/model"), { model: { id: chosen.modelId, providerID: chosen.providerId } });
			// Never fall back to another (possibly paid) model behind the user's back.
			if (modelErr) {
				log("model " + chosen.providerId + "/" + chosen.modelId + ": " + modelErr);
				return { outcome: "model", text: "" };
			}
		}
		const [list, anchorErr] = await call(job.server, "GET", sessionPath(id, "/message?limit=1&order=desc"));
		if (anchorErr) {
			log("anchor: " + anchorErr);
			return { outcome: "failed", text: "" };
		}
		const newest = core.items(list)[0];
		job.after = isTable(newest) && typeof newest.id === "string" ? newest.id : "";
		if (disposed) return { outcome: "cancelled", text: "" };
		job.prompted = true;
		keepPending(job);
		ending = false;
		const [, promptErr] = await request(job.server, "POST", sessionPath(id, "/prompt"), { text: prompt });
		if (promptErr) {
			// The answer was lost or refused: the reviewer may have started all the same.
			log("prompt: " + promptErr);
			return { outcome: (await stop(job)) ? "failed" : "running", text: "" };
		}
		const result = await waitForTurn(job, core.REVIEW_TIMEOUT);
		if (result.outcome === "timeout" && !(await stop(job))) return { outcome: "running", text: "" };
		return { outcome: result.outcome, text: result.text.trim() };
	}

	async function archiveSession(job) {
		if (!job.forkId || disposed) return;
		// The server unarchives a session on a prompt: put it back out of the list.
		const [, err] = await request(job.server, "PATCH", sessionPath(job.forkId), { archived: true });
		if (err) log("archive: " + err);
	}

	// --- Checking what the reviewer changed ------------------------------------------------------------------------

	// The files the reviewer's own tool calls wrote (core.editedFiles), or undefined when its messages cannot be read.
	async function editsOf(job) {
		const messages = [];
		let query = `limit=${PAGE}&order=desc`;
		for (let n = 0; n < MAX_PAGES; n++) {
			const [json, err] = await call(job.server, "GET", sessionPath(job.forkId, "/message?" + query));
			if (err) {
				log("reviewer messages: " + err);
				return undefined;
			}
			const rows = core.items(json).filter(isTable);
			messages.push(...rows);
			const last = rows[rows.length - 1];
			const cursor = isTable(json) && isTable(json.cursor) ? json.cursor.next : undefined;
			if (rows.length < PAGE || typeof cursor !== "string" || String(last.id ?? "") <= job.after) {
				// Its prompt at least is there: without it this is not the list it should be.
				if (!messages.some((m) => String(m.id ?? "") > job.after)) return undefined;
				const windows = (await files.platform(processService)) === "windows";
				return core.editedFiles(messages, job.after, { root: paths.skills, directory: job.directory, windows });
			}
			query = `limit=${PAGE}&cursor=${enc(cursor)}`;
		}
		return undefined;
	}

	// Checks every file the reviewer changed against its copy and puts back what breaks a rule or a review's budget
	// (core.overBudget). Files something else changed meanwhile are not touched. Returns the run's changes, or undefined
	// when they cannot be checked now. `late`: no more retries, even without knowing which files are the reviewer's.
	async function check(job, before, late) {
		const [hashErr, after] = await files.hashes(processService);
		if (hashErr) {
			log("hashes: " + hashErr);
			return undefined;
		}
		const found = core.diffSnapshots(before, after);
		if (found.length === 0) return [];
		const edits = (await editsOf(job)) ?? (late ? { rels: {}, complete: false } : undefined);
		if (edits === undefined) return undefined;
		const windows = (await files.platform(processService)) === "windows";
		const isMine = (rel) => edits.rels[core.editedKey(rel, windows)] === true;
		const changes = found.filter((c) => isMine(c.rel) || !edits.complete);
		if (changes.length === 0) return [];
		const [readErr, texts] = await files.readMany(processService, job.id, changes.map((c) => c.rel), core.MAX_FILE_BYTES);
		if (readErr) {
			log("read: " + readErr);
			return undefined;
		}
		const locked = fenced();
		let out = changes.map((change) => {
			const pair = texts[change.rel];
			const oldText = core.fromBase64(pair.before ?? "");
			const newText = core.fromBase64(pair.after ?? "");
			const reasons = oldText === undefined || newText === undefined ? ["unreadable"] : core.checkChange({ ...change, large: pair.large }, oldText, newText);
			if (locked.includes(core.skillOf(change.rel))) reasons.push("locked");
			if (reasons.length > 0) return { rel: change.rel, kind: change.kind, status: "reverted", reasons };
			// The file's hash after the review: Undo asks first if something else changed it since.
			return { rel: change.rel, kind: change.kind, status: "kept", ...core.changeStats(oldText, newText), hash: after[change.rel] };
		});
		if (job.kind === "review") {
			const over = core.overBudget(out.filter((c) => isMine(c.rel)));
			out = out.map((c) => (over[c.rel] ? { rel: c.rel, kind: c.kind, status: "reverted", reasons: [over[c.rel]] } : c));
		}
		// A change that may be the user's own is never put back: it is shown as unsafe instead.
		out = out.map((c) => (c.status === "reverted" && !isMine(c.rel) ? { ...c, status: "unsafe" } : c));
		const ops = out.filter((c) => c.status !== "unsafe").map((c) => ({ op: c.status === "kept" ? "keep" : c.kind, rel: c.rel }));
		const [applyErr, failed] = await files.apply(processService, job.id, ops);
		return out.map((c) => {
			const err = c.status === "unsafe" ? undefined : applyErr ?? failed[c.rel];
			if (!err) return c;
			log((c.status === "kept" ? "store " : "put back ") + c.rel + ": " + err);
			return c.status === "kept" ? c : { ...c, status: "unsafe" };
		});
	}

	// Writes a run in the ledger and forgets its job. Returns the run, or undefined when nothing changed.
	async function record(job, changes, summary) {
		let run;
		if (changes.length > 0) {
			run = { id: job.id, at: Date.now(), sessionId: job.sessionId, sessionTitle: job.title, reason: job.reason, summary, changes };
			if (isTable(refusals) && refusals.refused.length > 0) run.refused = refusals.refused;
			const added = core.addRun(state, run);
			setState(added.state);
			forget(job);
			if (added.dropped.length > 0) await files.drop(processService, added.dropped);
			refreshLibrary();
		} else {
			forget(job);
		}
		return run;
	}

	function begin(job, active) {
		current = job;
		refusals = undefined;
		publish({ active });
	}
	async function finish(job, run) {
		try {
			// A run that kept nothing on record has no use for its copy, unless its check is still to be done.
			if (!run && !isPending(job.id)) await files.drop(processService, [job.id]);
			await archiveSession(job);
		} catch (e) {
			log("closing: " + String(e));
		}
		current = undefined;
		refusals = undefined;
		publish({ active: undefined });
		if (run) flashLearned(run);
	}

	// Finishes the check of a review that Rune, or a lost connection, cut off. One per call; false when there is none to try.
	function recover(window, key) {
		const job = pending().find((j) => j.server === key && Date.now() >= (j.retryAt ?? 0));
		if (!job || shared.active !== undefined) return false;
		begin(job, job.kind === "curator" ? core.CURATOR : job.sessionId);
		task.spawn(async () => {
			const late = Date.now() - job.at >= PENDING_MS;
			let run;
			let outcome;
			try {
				const pathsErr = await ensurePaths();
				if (pathsErr) throw new Error("paths: " + pathsErr);
				let turn = await readTurn(job);
				if (turn === undefined && !late) throw new Error("no answer from the server");
				if (turn !== undefined && turn.state !== "done" && turn.state !== "failed") {
					if (!(await stop(job)) && !late) throw new Error("the reviewer did not stop");
					turn = (await readTurn(job)) ?? turn;
				}
				// The prompt never reached it.
				if (turn !== undefined && turn.state === "empty") {
					forget(job);
					if (job.kind === "review") setState(core.markAttempted(state, job.sessionId, Date.now()));
					return;
				}
				const [baseErr, before] = await files.baseline(processService, job.id);
				if (baseErr) {
					if (files.classify(baseErr) !== "noCopy") throw new Error("baseline: " + baseErr);
					forget(job);
					if (job.kind === "review") setState(core.markAttempted(state, job.sessionId, Date.now()));
					outcome = "unchecked";
					return;
				}
				const changes = await check(job, before, late);
				if (changes === undefined) throw new Error("the changes could not be checked");
				if (job.kind === "review") setState(core.noteReview(core.markReviewed(core.countReviewed(state, changes), job.sessionId, Date.now(), job.used), changes));
				else setState(core.markCurated(state, Date.now()));
				const text = turn !== undefined && turn.state === "done" ? summaryOf(turn.text) : "";
				run = await record(job, changes, text);
				if (run) outcome = "changed";
			} catch (e) {
				log("unfinished review: " + String(e));
				const tries = (job.tries ?? 0) + 1;
				if (isPending(job.id)) keepPending(job, { tries, retryAt: Date.now() + Math.min(60, 2 ** (tries - 1)) * RETRY_MS });
			} finally {
				await finish(job, run);
				if (outcome) notify(window, { type: job.kind, outcome, runId: job.id, manual: false, text: "" });
			}
		});
		return true;
	}

	const summaryOf = (text) => {
		const value = text.replace(/```(?:json)?[\s\S]*?```/g, "").trim().slice(0, 1200);
		return /^nothing to save\.?$/i.test(value) ? "" : value;
	};

	// --- The review ------------------------------------------------------------------------------------------------

	// Why a review or a curator pass asked for by the user cannot start, or undefined.
	function refusal(turn) {
		if (shared.active !== undefined) return "busy";
		if (!turn.writable) return "readOnly";
		return turn.shared ? undefined : "remote";
	}

	// turn: what the window knows of the session: { sessionId, server, title, directory, skip, writable, shared }.
	function review(window, turn) {
		const why = shared.active === undefined && turn.skip !== undefined && turn.skip !== "bot" ? "skip." + turn.skip : refusal(turn);
		if (why === undefined) startReview(window, turn, "manual");
		return why;
	}

	// reason: "manual" or a core.due reason.
	function startReview(window, turn, reason) {
		const title = typeof turn.title === "string" && turn.title !== "" ? turn.title : t("session.untitled");
		let why = "";
		const job = { id: core.newId("r"), kind: "review", server: turn.server, sessionId: turn.sessionId, title: title.slice(0, 80), reason, directory: turn.directory, at: Date.now() };
		const entry = state.sessions[turn.sessionId] ?? {};
		job.used = entry;
		begin(job, turn.sessionId);
		task.spawn(async () => {
			let outcome = "failed";
			let summary = "";
			let run;
			try {
				const agentErr = await ensureAgent(true);
				if (agentErr) {
					if (files.classify(agentErr) === "noConfig") outcome = "noConfig";
					why = agentErr;
					log("agent file: " + agentErr);
					return;
				}
				const [snapErr, before] = await files.snapshot(processService, job.id);
				if (snapErr) {
					why = snapErr;
					log("snapshot: " + snapErr);
					return;
				}
				const prompt = core.reviewPrompt({
					reason,
					loaded: Array.isArray(entry.skills) ? entry.skills : [],
					skillsDir: paths.skills,
					locked: fenced(),
					project: typeof turn.directory === "string" ? turn.directory.split(/[\\/]/).filter(Boolean).pop() : "",
					failures: core.failureLines(entry),
					undone: core.undoneLines(state),
					language: t("review.language"),
				});
				const result = await runOnAgent(job, { forkOf: turn.sessionId }, t("session.reviewTitle", { title: title.slice(0, 60) }), { parent: turn.sessionId }, prompt);
				outcome = result.outcome;
				if (!job.prompted || outcome === "running" || outcome === "cancelled") return;
				summary = result.text.slice(0, 1200);
				// Whatever the reviewer managed to write before a timeout or a failure is checked all the same.
				const changes = await check(job, before, false);
				if (changes === undefined) {
					outcome = "failed";
					return;
				}
				setState(core.noteReview(core.countReviewed(state, changes), changes));
				run = await record(job, changes, summaryOf(summary));
				if (outcome === "done") outcome = run ? "changed" : "nothing";
			} catch (e) {
				why = String(e);
				log("review: " + why);
				outcome = "failed";
			} finally {
				const reviewed = run !== undefined || outcome === "nothing" || outcome === "timeout";
				if (outcome === "changed" || outcome === "nothing") setState(core.clearTrouble(state));
				else if (outcome !== "cancelled") setState(core.noteTrouble(state, outcome === "running" ? "timeout" : outcome, why, Date.now()));
				setState(reviewed ? core.markReviewed(state, turn.sessionId, Date.now(), entry) : core.markAttempted(state, turn.sessionId, Date.now()));
				await finish(job, run);
				notify(window, { type: "review", outcome: outcome === "running" ? "timeout" : outcome, runId: run ? run.id : undefined, manual: reason === "manual", text: summary });
			}
		});
	}

	// --- The curator -----------------------------------------------------------------------------------------------

	// From the panel or the palette: runs the model pass even if nothing changed since the last one.
	function curate(window, turn) {
		const why = refusal(turn);
		if (why === undefined) startCurator(window, turn, true);
		return why;
	}

	function startCurator(window, turn, manual) {
		const job = { id: core.newId("c"), kind: "curator", server: turn.server, sessionId: "", title: "", reason: "curator", at: Date.now() };
		begin(job, core.CURATOR);
		task.spawn(async () => {
			let outcome = "failed";
			let summary = "";
			let run;
			let began = false;
			try {
				const agentErr = await ensureAgent(true);
				if (agentErr) {
					if (files.classify(agentErr) === "noConfig") outcome = "noConfig";
					log("agent file: " + agentErr);
					return;
				}
				const [invErr, inventory] = await files.inventory(processService);
				if (invErr) {
					log("inventory: " + invErr);
					return;
				}
				began = true;
				setState(core.staleness(state, settings(), inventory, Date.now()).state);
				let rows = inventory;
				let changes = [];
				let unfinished = false;
				const stamp = () => String(Date.now()).slice(-12);
				async function archive(name, extra) {
					const [err, id] = await files.archive(processService, name, stamp());
					if (err) return log("archive " + name + ": " + err);
					changes.push({ rel: name + "/", kind: "archived", status: "kept", archive: id, ...extra });
					rows = rows.filter((row) => row.name !== name);
				}
				outcome = "nothing";
				// The model pass: only when Evolve changed the library since the last one, or on demand.
				if (inventory.length >= 2 && (manual || state.curator.dirty)) {
					const result = await consolidate(job, inventory);
					summary = summaryOf(result.text);
					if (result.outcome === "running" || result.outcome === "cancelled") {
						outcome = result.outcome === "running" ? "timeout" : result.outcome;
						return;
					}
					unfinished = result.changes === undefined;
					if (result.outcome !== "done") outcome = result.outcome === "running" ? "timeout" : result.outcome;
					changes = result.changes ?? [];
					if (changes.length > 0) {
						const [err, now] = await files.inventory(processService);
						if (err) log("inventory: " + err);
						else rows = now;
					}
					const touched = [...new Set(changes.filter((c) => c.status === "kept").map((c) => core.skillOf(c.rel)))];
					setState(core.renewSkills(state, touched, Date.now()));
					for (const c of result.changes === undefined ? [] : core.parseConsolidations(result.text)) {
						const why = core.checkConsolidation(state, settings(), c, rows.map((row) => row.name), touched);
						if (why === "") await archive(c.from, { into: c.into, why: c.reason });
						else log("consolidation " + c.from + " -> " + c.into + " not applied: " + why);
					}
				}
				// Unused skills the curator may archive, as things stand after the pass: a skill used, locked or given new
				// content meanwhile stays.
				for (const name of core.staleness(state, settings(), rows, Date.now()).archive) await archive(name, { unused: true });
				const curated = core.markCurated(state, Date.now());
				setState(unfinished ? { ...curated, curator: { ...curated.curator, dirty: true } } : curated);
				if (shared.library.status !== "idle") setLibrary(rows);
				if (changes.length > 0) {
					// An unfinished check keeps its own id: what was archived meanwhile is a run apart.
					run = await record(isPending(job.id) && unfinished ? { ...job, id: core.newId("c") } : job, changes, summary);
					if (outcome === "nothing") outcome = "changed";
				} else if (!unfinished) {
					forget(job);
				}
			} catch (e) {
				log("curator: " + String(e));
				outcome = "failed";
			} finally {
				if (!began && !manual) setState(core.curatorFailed(state, Date.now()));
				await finish(job, run);
				notify(window, { type: "curator", outcome, runId: run ? run.id : undefined, manual, text: summary });
			}
		});
	}

	// The curator's model pass: { outcome, text, changes }, changes undefined when it did not run or could not be checked.
	async function consolidate(job, inventory) {
		const [snapErr, before] = await files.snapshot(processService, job.id);
		if (snapErr) {
			log("snapshot: " + snapErr);
			return { outcome: "done", text: "" };
		}
		const prompt = core.curatorPrompt({
			skillsDir: paths.skills,
			inventory: core.inventoryLines(state, settings(), inventory, Date.now()),
			undone: core.undoneLines(state),
			language: t("review.language"),
		});
		const result = await runOnAgent(job, { fresh: true }, t("session.curatorTitle"), { curator: true }, prompt);
		if (!job.prompted || result.outcome === "running" || result.outcome === "cancelled") return result;
		const changes = await check(job, before, false);
		if (changes === undefined) return { ...result, outcome: "failed" };
		// A turn that failed halfway merged only part of what it lists.
		return { ...result, changes, text: result.outcome === "failed" ? "" : result.text };
	}

	// --- Undo ------------------------------------------------------------------------------------------------------

	function changeOf(runId, rel) {
		const run = state.ledger.find((r) => r.id === runId);
		return run ? run.changes.find((c) => c.rel === rel) : undefined;
	}

	// force: put it back even if the file changed after the review.
	function undo(window, runId, rel, force) {
		const key = runId + "|" + rel;
		const change = changeOf(runId, rel);
		if (shared.working[key] || !change || !core.canUndo(state, runId, rel)) return;
		publish({ working: { ...shared.working, [key]: true } });
		task.spawn(async () => {
			let outcome = "failed";
			let text = "";
			try {
				if (!force && typeof change.hash === "string") {
					const [hashErr, now] = await files.hashes(processService);
					if (hashErr) {
						text = hashErr;
						return;
					}
					if (now[rel] !== change.hash) {
						outcome = "changed";
						return;
					}
				}
				const archived = change.kind === "archived";
				const err = archived ? await files.unarchive(processService, change.archive) : await files.restore(processService, runId, rel, change.kind);
				if (err) {
					const kind = files.classify(err);
					if (kind === "exists" || kind === "noCopy") outcome = kind;
					text = String(err).slice(0, 200);
					return;
				}
				outcome = "";
				setState(core.setChangeStatus(state, runId, rel, change.status === "unsafe" ? "reverted" : "undone"));
				refreshLibrary();
			} catch (e) {
				text = String(e).slice(0, 200);
			} finally {
				const working = { ...shared.working };
				delete working[key];
				publish({ working });
				if (outcome !== "") notify(window, { type: "undo", outcome, runId, rel, text });
			}
		});
	}

	// --- What the windows report -----------------------------------------------------------------------------------

	// A tracked session event (core.TRACKED). Two windows on one server both report it: core.track counts it once.
	// parent: the chat a subagent works for.
	function event(type, data, parent) {
		if (disposed || !isTable(data) || typeof data.sessionID !== "string") return;
		if (current !== undefined && current.forkId === data.sessionID) refusals = core.trackReviewer(refusals, type, data);
		else if (!state.reviewers.includes(data.sessionID)) state = core.track(state, type, data, Date.now(), typeof parent === "string" ? parent : undefined);
	}

	// The end of a turn. type: the session.execution.* event; turn: see review.
	function ended(window, type, turn) {
		if (disposed || !isTable(turn)) return;
		if (current !== undefined && current.forkId === turn.sessionId) {
			ending = true;
			if (wake) wake();
			return;
		}
		if (type !== "session.execution.succeeded") return;
		save();
		if (shared.active !== undefined || turn.skip !== undefined || refusal(turn) !== undefined || state.reviewers.includes(turn.sessionId)) return;
		if (recover(window, turn.server)) return;
		const now = Date.now();
		const reason = core.due(state, turn.sessionId, settings(), now);
		if (reason) startReview(window, turn, reason);
		else if (core.curatorDue(state, settings(), now)) startCurator(window, turn, false);
	}

	// A window opened, or moved to server `key`.
	function hello(window, key) {
		if (disposed) return;
		recover(window, key);
		settle(key);
	}

	// Once, after the first start that counts uses: which of the older sessions were subagents, and of which chat.
	let settling = false;
	function settle(key) {
		if (settling || state.unsettled.length === 0) return;
		settling = true;
		task.spawn(async () => {
			const parents = {};
			const queue = state.unsettled.slice();
			let answered = false;
			for (let i = 0; i < queue.length && i < 1000; i++) {
				if (disposed) return;
				const [info] = await request(key, "GET", sessionPath(queue[i]));
				if (isTable(info)) answered = true;
				if (!isTable(info) || typeof info.parentID !== "string" || info.parentID === "") continue;
				parents[queue[i]] = info.parentID;
				if (!queue.includes(info.parentID)) queue.push(info.parentID);
			}
			// A server that knows none of them is not theirs, or is down: another start asks again.
			if (!disposed && answered) setState(core.settleUses(state, parents));
		});
	}

	ctx.Disposing.Connect(() => {
		save();
		// Best effort: the pending check catches what the reviewer still does.
		if (current !== undefined && current.prompted) server.RequestAsync("POST", sessionPath(current.forkId, "/interrupt"), undefined, { server: current.server });
		disposed = true;
	});

	publish({});
});
