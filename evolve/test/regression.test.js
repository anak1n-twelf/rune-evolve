"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { load, skill, SKILLS } = require("./support/harness");
const core = require("../core");

const toolSuccess = (sessionID, id, extra) => ({ sessionID, assistantMessageID: "msg_a", id, executed: true, content: [], ...(extra || {}) });
const entry = (extra) => ({ tools: 0, failures: 0, open: 0, recovered: 0, corrections: 0, skills: [], seen: [], calls: [], failed: [], lastReviewAt: 0, reviews: 0, at: 1000, ...(extra || {}) });

test("E2: only files the reviewer edited are checked; concurrent files of the user are left alone", async () => {
	const h = load({
		reviewerWrites: (s) => { s["rune-ui/SKILL.md"] = skill("rune-ui", "1. Build.\n2. Reload."); },
		duringPrompt: (s) => {
			s["user-notes/run.py"] = "print(1)\n";
			s["user-notes/SKILL.md"] = skill("user-notes", "Mine.");
		},
	});
	await h.commands.review.run();
	const run = h.state().ledger[0];
	assert.deepEqual(run.changes.map((c) => c.rel), ["rune-ui/SKILL.md"]);
	assert.equal(h.skills()["user-notes/run.py"], "print(1)\n", "a file the reviewer did not edit is never put back");
	assert.equal(h.skills()["user-notes/SKILL.md"], skill("user-notes", "Mine."));
	assert.ok(!("user-notes/SKILL.md" in Object.fromEntries(run.changes.map((c) => [c.rel, c]))));
});

test("E3: a pending review is finished on the next start, with attribution and no new prompt", async () => {
	const old = skill("rune-ui", "1. Build.");
	const neu = skill("rune-ui", "1. Build.\n2. Reload.");
	const seed = core.emptyState();
	seed.sessions.ses_main = entry({ tools: 4, corrections: 1 });
	const h = load({
		record: seed,
		activity: seed,
		pending: [{ id: "r-pend", kind: "review", server: "local", sessionId: "ses_main", title: "Fix the build", reason: "correction", at: Date.now() - 5000, forkId: "ses_fork", after: "msg_010", used: { ...entry({ tools: 3, corrections: 1 }) }, prompted: true }],
		skills: { "rune-ui/SKILL.md": neu, "user-notes/run.py": "print(1)\n" },
	});
	h.runs()["r-pend"] = { before: { "rune-ui/SKILL.md": old }, after: {}, replaced: [] };
	h.messages.ses_fork = [
		{ id: "msg_099", type: "idle", outcome: "succeeded" },
		{ id: "msg_098", type: "assistant", role: "assistant", content: [{ type: "text", text: "Recovered summary. Detail." }] },
		{ id: "msg_020", type: "tool", content: [{ type: "tool", name: "edit", state: { status: "completed", input: { filePath: SKILLS + "\\rune-ui\\SKILL.md" } } }] },
	];
	await h.flush();
	await h.flush();
	assert.ok(!h.calls.some((c) => c.path.endsWith("/fork") || c.path.endsWith("/prompt")), "no new fork or prompt");
	const run = h.state().ledger[0];
	assert.equal(run.id, "r-pend");
	assert.equal(run.summary, "Recovered summary. Detail.");
	assert.deepEqual(run.changes.map((c) => [c.rel, c.status]), [["rune-ui/SKILL.md", "kept"]]);
	assert.equal(h.skills()["user-notes/run.py"], "print(1)\n");
	assert.equal(h.skills()["rune-ui/SKILL.md"], neu);
	assert.equal((h.values.pending || []).length, 0, "pending cleared");
	assert.equal(h.state().sessions.ses_main.tools, 1, "subtracted once");
	assert.equal(h.state().sessions.ses_main.corrections, 0);
	assert.equal(h.state().sessions.ses_main.reviews, 1);
	assert.equal(h.state().stats.reviews, 1);
	assert.ok(h.calls.some((c) => c.method === "PATCH" && c.path === "/api/session/ses_fork" && c.body.archived === true));
});

test("E3: after a timeout the review waits for the reviewer to stop before reading the folder", async () => {
	const old = skill("rune-ui", "1. Build.");
	const seed = core.emptyState();
	seed.sessions.ses_main = entry({ tools: 4, corrections: 1 });
	const interrupted = [];
	const h = load({
		record: seed,
		activity: seed,
		pending: [{ id: "r-spin", kind: "review", server: "local", sessionId: "ses_main", title: "Fix", reason: "correction", at: Date.now() - 1000, forkId: "ses_fork", after: "msg_010", used: entry({ tools: 3, corrections: 1 }), prompted: true }],
		skills: { "rune-ui/SKILL.md": skill("rune-ui", "1. Build.\n2. Reload.") },
		onInterrupt: (id) => { interrupted.push(id); },
	});
	h.runs()["r-spin"] = { before: { "rune-ui/SKILL.md": old }, after: {}, replaced: [] };
	h.messages.ses_fork = [
		{ id: "msg_020", type: "tool", content: [{ type: "tool", name: "edit", state: { status: "completed", input: { filePath: SKILLS + "\\rune-ui\\SKILL.md" } } }] },
		{ id: "msg_012", type: "assistant", role: "assistant", content: [{ type: "text", text: "Still working" }] },
	];
	await h.flush();
	await h.advance(30000);
	await h.flush();
	assert.deepEqual(interrupted, ["ses_fork"]);
	assert.equal(h.files.calls.baseline, 0, "nothing is checked while the reviewer may still be writing");
	assert.equal(h.files.calls.readMany, 0);
	assert.equal(h.state().ledger.length, 0);
	assert.equal(h.state().sessions.ses_main.tools, 4, "evidence untouched while recovery waits");
	const pending = h.values.pending;
	assert.equal(pending.length, 1);
	assert.equal(pending[0].tries, 1);
	assert.ok(pending[0].retryAt > h.clock());
});

test("E3: a pending review whose copy is gone is closed as unchecked and tells the user", async () => {
	const seed = core.emptyState();
	seed.sessions.ses_main = entry({ tools: 4, corrections: 1 });
	const h = load({
		record: seed,
		activity: seed,
		pending: [{ id: "r-gone", kind: "review", server: "local", sessionId: "ses_main", title: "Fix", reason: "correction", at: Date.now() - 1000, forkId: "ses_fork", after: "msg_010", used: entry({ tools: 3, corrections: 1 }), prompted: true }],
	});
	h.messages.ses_fork = [{ id: "msg_099", type: "idle", outcome: "succeeded" }];
	await h.flush();
	await h.flush();
	assert.equal(h.state().ledger.length, 0);
	assert.equal((h.values.pending || []).length, 0);
	assert.ok(h.toasts.some((t) => /toast.unchecked/.test(t.title) && t.persistent === true));
	assert.equal(h.state().sessions.ses_main.tools, 4, "evidence kept");
	assert.ok(h.state().sessions.ses_main.lastReviewAt > 0);
});

test("E4: the panel never loads the library from render, and a failed load waits for Retry", async () => {
	const h = load({ inventoryFailures: 1 });
	h.renderPanel();
	h.renderPanel();
	assert.equal(h.files.calls.inventory, 0, "render does not start PowerShell");
	await h.focusPanel();
	assert.equal(h.files.calls.inventory, 1);
	let nodes = h.renderPanel();
	assert.ok(nodes.some((n) => n.name === "text" && /panel.libraryFailed/.test(n.args[0])));
	assert.equal(h.files.calls.inventory, 1, "an error does not retry in a loop");
	const retry = nodes.find((n) => n.name === "iconButton" && n.args[0].key === "library-load");
	assert.ok(retry, "Retry is offered");
	await retry.args[0].onPress();
	await h.flush();
	assert.equal(h.files.calls.inventory, 2);
	nodes = h.renderPanel();
	assert.ok(nodes.some((n) => n.name === "text" && /panel.skills/.test(n.args[0])));
});

test("E4: a finished review refreshes the library list", async () => {
	const h = load({ reviewerWrites: (s) => { s["deploy-flow/SKILL.md"] = skill("deploy-flow", "1. Deploy."); } });
	await h.focusPanel();
	const before = h.files.calls.inventory;
	await h.commands.review.run();
	assert.ok(h.files.calls.inventory > before, "library read again after the review");
	const nodes = h.renderPanel();
	assert.ok(nodes.some((n) => n.name === "text" && /panel.skills.*"count":2/.test(n.args[0])));
});

test("E5: one app half owns reviews: two windows cannot start the same paid review twice", async () => {
	const h = load({ windows: 2, reviewerWrites: (s) => { s["rune-ui/SKILL.md"] = skill("rune-ui", "1. Build.\\n2. Reload."); } });
	await h.emit("session.inbox.enqueued", { sessionID: "ses_main", inboxID: "in_1", item: { type: "user", payload: { text: "no, always reload Rune" } } });
	await h.emit("session.tool.success", toolSuccess("ses_main", "c0"));
	await h.emit("session.execution.succeeded", { sessionID: "ses_main" });
	assert.equal(h.state().sessions.ses_main.corrections, 1, "the event both windows heard counted once");
	assert.equal(h.state().sessions.ses_main.tools, 1, "the tool call both windows heard counted once");
	assert.equal(h.forks.length, 0, "not due with one tool call");
	const p0 = h.windows[0].commands.review.run();
	const p1 = h.windows[1].commands.review.run();
	await Promise.all([p0, p1]);
	await h.flush();
	assert.equal(h.forks.length, 1, "only one review fork");
	assert.equal(h.calls.filter((c) => c.path.endsWith("/prompt")).length, 1);
	assert.ok(h.windows[1].toasts.some((t) => /toast.busy/.test(t.title)));
	assert.equal(h.state().ledger.length, 1);
	const nodes = h.windows[1].renderPanel({ sessionId: "ses_main" });
	assert.ok(nodes.some((n) => n.name === "metric" && n.args[0].key === "n" && n.args[0].value === 1), "the other window draws the same ledger");
	assert.ok(nodes.some((n) => n.name === "text" && /Updated rune-ui/.test(n.args[0])));
});
test("E6: one event subscription per needed event type, never a wildcard session.", () => {
	const h = load({});
	const prefixes = h.eventPrefixes();
	assert.deepEqual([...prefixes].sort(), [...core.TRACKED, "session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"].sort());
	assert.ok(!prefixes.includes("session."));
	assert.equal(new Set(prefixes).size, prefixes.length);
});

test("E7: a stale umbrella that received merged content is not archived in the same pass", async () => {
	const old = Date.now() - 70 * 24 * 60 * 60 * 1000;
	const state = { ...core.emptyState(), created: ["umbrella", "sib"], firstSeen: { umbrella: old, sib: old } };
	const curatorText = 'Merged sib into umbrella.\n```json\n{"consolidations": [{"from": "sib", "into": "umbrella", "reason": "same class"}]}\n```';
	const h = load({
		record: state,
		activity: state,
		skills: { "umbrella/SKILL.md": skill("umbrella", "1. Old."), "sib/SKILL.md": skill("sib", "2. More.") },
		reviewerText: curatorText,
		reviewerWrites: (s) => { s["umbrella/SKILL.md"] = skill("umbrella", "1. Old.\n2. More."); },
	});
	await h.commands.curate.run();
	assert.ok("umbrella/SKILL.md" in h.skills(), "renewed umbrella stays");
	assert.ok(!("sib/SKILL.md" in h.skills()), "absorbed sibling is archived");
	const run = h.state().ledger[0];
	assert.deepEqual(run.changes.map((c) => [c.rel, c.status]), [["umbrella/SKILL.md", "kept"], ["sib/", "kept"]]);
	assert.ok(h.state().firstSeen.umbrella > old, "its unused clock restarted");
});

test("E8: a skill can be locked from its run card, the agent file follows, and locked edits are reverted", async () => {
	const h = load({ reviewerWrites: (s) => { s["rune-ui/SKILL.md"] = skill("rune-ui", "1. Build.\n2. Reload."); } });
	await h.commands.review.run();
	const run = h.state().ledger[0];
	let nodes = h.openRun(run.id);
	const lock = nodes.find((n) => n.name === "button" && n.args[0].key === run.id + "-lock-rune-ui-button");
	assert.ok(lock, "lock button on the skill's card");
	await lock.args[0].onPress();
	await h.flush();
	assert.deepEqual(h.prefs().locked, ["rune-ui"]);
	assert.equal(h.files.agentText, core.agentFile("C:\\u\\.config\\opencode\\skills", ["rune-ui"], true));
	nodes = h.openRun(run.id);
	const settings = h.renderSettings();
	assert.ok(settings.some((n) => n.name === "settingsRow" && n.args[0].id === "locked-rune-ui"));
	const unlock = settings.find((n) => n.name === "button" && n.args[0].key === "unlock-rune-ui");
	await unlock.args[0].onPress();
	await h.flush();
	assert.deepEqual(h.prefs().locked, []);
	assert.equal(h.files.agentText, core.agentFile("C:\\u\\.config\\opencode\\skills", [], true));
	// A locked edit is put back with the locked reason.
	await lock.args[0].onPress();
	await h.flush();
	assert.deepEqual(h.prefs().locked, ["rune-ui"]);
	const h2 = load({ prefs: { locked: ["rune-ui"] }, reviewerWrites: (s) => { s["rune-ui/SKILL.md"] = skill("rune-ui", "1. Build.\n2. Reload."); } });
	await h2.commands.review.run();
	assert.deepEqual(h2.state().ledger[0].changes[0].reasons, ["locked"]);
	assert.equal(h2.state().ledger[0].changes[0].status, "reverted");
});

test("E9: a change that breaks a rule and could not be put back is unsafe, not counted, and can be retried", async () => {
	const h = load({ reviewerWrites: (s) => { s["rune-ui/run.py"] = "print(1)"; } });
	h.files.failApply["rune-ui/run.py"] = true;
	await h.commands.review.run();
	const run = h.state().ledger[0];
	assert.deepEqual(run.changes.map((c) => [c.rel, c.status, c.reasons]), [["rune-ui/run.py", "unsafe", ["type"]]]);
	assert.equal(h.state().stats.reverted, 0, "unsafe is not counted as reverted");
	assert.equal(h.state().stats.changed, 0);
	assert.ok(h.skills()["rune-ui/run.py"], "the file is still there");
	const unsafeToast = h.toasts.find((t) => /toast.unsafe/.test(t.title));
	assert.ok(unsafeToast && unsafeToast.persistent && unsafeToast.variant === "error");
	assert.equal(h.pill("ses_main"), undefined, "unsafe does not flash Evolved +1");
	let nodes = h.renderPanel();
	assert.ok(nodes.some((n) => n.name === "text" && /panel.runUnsafe/.test(n.args[0])));
	nodes = h.openRun(run.id);
	assert.ok(nodes.some((n) => n.name === "text" && /change.unsafe/.test(n.args[0])));
	const putBack = nodes.find((n) => n.name === "iconButton" && n.args[0].key === run.id + "|rune-ui/run.py-undo");
	assert.equal(putBack.args[0].label, "action.putBack");
	h.files.failApply["rune-ui/run.py"] = false;
	await putBack.args[0].onPress();
	await h.flush();
	assert.ok(!("rune-ui/run.py" in h.skills()), "retry puts the added file back");
	assert.equal(h.state().ledger[0].changes[0].status, "reverted");
});

test("E12: a diff shows what that review left even if the file changed later, and an error is retried on reopen", async () => {
	const h = load({ reviewerWrites: (s) => { s["rune-ui/SKILL.md"] = skill("rune-ui", "1. Build the plugin.\n2. Reload."); } });
	await h.commands.review.run();
	const run = h.state().ledger[0];
	h.skills()["rune-ui/SKILL.md"] = "Edited by hand later";
	h.files.readManyFailures = 1;
	let nodes = h.openRun(run.id);
	const btn = nodes.find((n) => n.name === "iconButton" && n.args[0].key === run.id + "|rune-ui/SKILL.md-diff-btn");
	await btn.args[0].onPress();
	await h.flush();
	nodes = h.renderPanel();
	assert.ok(nodes.some((n) => n.name === "text" && /panel.diffUnavailable/.test(n.args[0])), "first load fails");
	const btn2 = nodes.find((n) => n.name === "iconButton" && n.args[0].key === run.id + "|rune-ui/SKILL.md-diff-btn");
	await btn2.args[0].onPress();
	await btn2.args[0].onPress();
	await h.flush();
	nodes = h.renderPanel();
	assert.ok(!nodes.some((n) => n.name === "text" && /panel.diffUnavailable/.test(n.args[0])), "reopening retries");
	assert.ok(nodes.some((n) => n.name === "text" && /2\. Reload\./.test(n.args[0])));
	assert.ok(!nodes.some((n) => n.name === "text" && /Edited by hand later/.test(n.args[0])), "saved version, not the current file");
	assert.ok(!nodes.some((n) => n.name === "text" && /panel.diffNow/.test(n.args[0])));
});

test("E13: a server with its own disk is paused with a notice and no review", async () => {
	const h = load({ endpoint: () => ({ sameMachine: false, baseUrl: "http://other:4096" }) });
	await h.commands.review.run();
	assert.ok(h.toasts.some((t) => /toast.remote/.test(t.title)));
	assert.equal(h.forks.length, 0);
	assert.ok(!h.calls.some((c) => c.path.endsWith("/fork") || c.path.endsWith("/prompt")));
	assert.ok(h.renderPanel().some((n) => n.name === "text" && /panel.remote/.test(n.args[0])));
	await h.emit("session.inbox.enqueued", { sessionID: "ses_main", inboxID: "in_1", item: { type: "user", payload: { text: "no, always" } } });
	for (let i = 0; i < 4; i++) await h.emit("session.tool.success", toolSuccess("ses_main", "c" + i));
	await h.emit("session.execution.succeeded", { sessionID: "ses_main" });
	assert.equal(h.forks.length, 0, "automatic review does not run on a remote server either");
});

test("E14: the reviewer's turn wakes on its end event, or falls back to the 30 s poll; refusals are not carried over", async () => {
	let h = load({ skipIdleEvent: true, reviewerWrites: (s) => { s["rune-ui/SKILL.md"] = skill("rune-ui", "1. Build.\n2. Reload."); } });
	const start = h.clock();
	await h.commands.review.run();
	assert.equal(h.state().ledger.length, 0, "no idle yet");
	assert.equal(h.pill("ses_main").icon, "evolve-working");
	await h.advance(30000);
	await h.flush();
	assert.equal(h.state().ledger.length, 1, "the backup poll finishes the review");
	assert.equal(h.clock() - start, 30000);

	let first = true;
	h = load({
		reviewerWrites: (s, prompt, harness) => {
			s["rune-ui/SKILL.md"] = skill("rune-ui", "1. Build.\n" + (first ? "2. Reload." : "3. Rebuild."));
			if (first) {
				const base = { sessionID: "ses_fork", assistantMessageID: "msg_r" };
				harness.emit("session.tool.input.started", { ...base, id: "e1", name: "edit" });
				harness.emit("session.tool.called", { ...base, id: "e1", input: { filePath: "C:\\Users\\u\\.claude\\skills\\computer-use\\SKILL.md" } });
				harness.emit("session.tool.failed", { ...base, id: "e1", error: { type: "permission", message: "Permission denied: edit" } });
			}
			first = false;
		},
	});
	await h.commands.review.run();
	assert.equal(h.state().ledger[0].refused.length, 1);
	h.options.reviewerWrites = (s) => { s["rune-ui/SKILL.md"] = skill("rune-ui", "1. Build.\n2. Reload.\n3. Rebuild."); };
	await h.commands.review.run();
	assert.equal(h.state().ledger.length, 2);
	assert.equal("refused" in h.state().ledger[0], false, "the second run has no stale refusals");
});

test("E16: a failed review keeps the session's evidence for the next try", async () => {
	const h = load({ agentFails: true });
	await h.emit("session.inbox.enqueued", { sessionID: "ses_main", inboxID: "in_1", item: { type: "user", payload: { text: "no, always reload Rune" } } });
	for (let i = 0; i < 3; i++) await h.emit("session.tool.success", toolSuccess("ses_main", "c" + i));
	await h.commands.review.run();
	const s = h.state().sessions.ses_main;
	assert.equal(s.tools, 3, "evidence kept after a failed review");
	assert.equal(s.corrections, 1);
	assert.equal(s.reviews, 0);
	assert.ok(s.lastReviewAt > 0);
});

test("E16: Undo aborts when hashes cannot be read, and works once they can", async () => {
	const h = load({ reviewerWrites: (s) => { s["rune-ui/SKILL.md"] = skill("rune-ui", "1. Build.\n2. Reload."); } });
	await h.commands.review.run();
	const run = h.state().ledger[0];
	const before = h.skills()["rune-ui/SKILL.md"];
	h.files.failHashes = true;
	let btn = h.openRun(run.id).find((n) => n.name === "iconButton" && n.args[0].key === run.id + "|rune-ui/SKILL.md-undo");
	await btn.args[0].onPress();
	await h.flush();
	assert.equal(h.files.calls.restore, 0, "nothing restored");
	assert.equal(h.skills()["rune-ui/SKILL.md"], before);
	assert.equal(h.state().ledger[0].changes[0].status, "kept");
	assert.ok(h.toasts.some((t) => /toast.undoFailed/.test(t.title)));
	h.files.failHashes = false;
	btn = h.renderPanel().find((n) => n.name === "iconButton" && n.args[0].key === run.id + "|rune-ui/SKILL.md-undo");
	await btn.args[0].onPress();
	await h.flush();
	assert.equal(h.files.calls.restore, 1);
	assert.equal(h.state().ledger[0].changes[0].status, "undone");
});

test("E16: an early curator failure waits with a growing backoff instead of retrying every turn", async () => {
	const old = Date.now() - 8 * 24 * 60 * 60 * 1000;
	const state = { ...core.emptyState(), curator: { last: old, dirty: false } };
	const h = load({ record: state, activity: state, inventoryFailures: 1 });
	await h.emit("session.execution.succeeded", { sessionID: "ses_main" });
	assert.equal(h.files.calls.inventory, 1);
	assert.equal(h.state().curator.fails, 1);
	assert.ok(h.state().curator.retryAt > h.clock());
	await h.emit("session.execution.succeeded", { sessionID: "ses_main" });
	assert.equal(h.files.calls.inventory, 1, "not retried on the next turn");
	await h.advance(60 * 60 * 1000 + 1);
	await h.emit("session.execution.succeeded", { sessionID: "ses_main" });
	assert.equal(h.files.calls.inventory, 2, "retried after the backoff");
	assert.ok(h.state().curator.last > old);
	assert.equal(h.state().curator.fails, undefined);
});

test("E17: Settings rebuilds its model options only when a version it reads changes", async () => {
	const h = load({ models: [{ providerId: "p", modelId: "m", name: "Model", providerName: "Prov" }] });
	h.renderSettings();
	h.renderSettings();
	assert.equal(h.windows[0].settingsView.rebuilds.settings, 1);
	assert.equal(h.modelsListCalls, 1, "the catalog is not walked again");
	const nodes = h.renderSettings();
	const auto = nodes.find((n) => n.name === "switch" && n.args[0].key === "auto");
	auto.args[0].onChange({ checked: false });
	await h.flush();
	h.renderSettings();
	assert.equal(h.windows[0].settingsView.rebuilds.settings, 2);
	assert.equal(h.prefs().auto, false);
	assert.equal(h.modelsListCalls, 1);
});

test("E11: turn activity is saved to its own small store, never rewriting the ledger, and 1.0 state migrates", async () => {
	const legacy = core.emptyState();
	legacy.ledger = [{ id: "r-old", at: 5, sessionId: "s", sessionTitle: "Old", reason: "manual", summary: "", changes: [{ rel: "a/SKILL.md", kind: "changed", status: "kept" }] }];
	legacy.usage = { "rune-ui": { uses: 2, last: 4 } };
	const h = load({ initialState: legacy });
	assert.equal(h.state().ledger[0].id, "r-old");
	assert.deepEqual(h.state().usage["rune-ui"], { uses: 2, last: 4 });
	assert.ok(h.values.state !== "", "the old value is not removed before the new ones are read back");
	await h.advance(2000);
	assert.equal(h.values.state, "", "then it is emptied");
	h.storeChanged.record = 0;
	h.storeChanged.activity = 0;
	await h.emit("session.inbox.enqueued", { sessionID: "ses_main", inboxID: "in_9", item: { type: "user", payload: { text: "no, always reload" } } });
	await h.emit("session.execution.succeeded", { sessionID: "ses_main" });
	assert.ok(h.storeChanged.activity > 0);
	assert.equal(h.storeChanged.record, 0, "the record was not rewritten for a turn");
	assert.ok(!("sessions" in JSON.parse(h.values.record)));
	assert.ok("sessions" in JSON.parse(h.values.activity));
});
