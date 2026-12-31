"use strict";
// Evolve 1.2: failures inside code mode, corrections in plain words, and whether a lesson was ever used.
const test = require("node:test");
const assert = require("node:assert/strict");
const core = require("../core");
const { load, skill } = require("./support/harness");

const P = core.prefs({});
const H = 60 * 60 * 1000;
const run = (id, at, rels, extra) => ({ id, at, sessionId: "ses_a", sessionTitle: "A", reason: "correction", summary: "Reload after a build.", changes: rels.map((rel) => ({ rel, kind: "changed", status: "kept", added: 2, removed: 1 })), ...extra });
const text = (nodes, re) => nodes.some((n) => (n.name === "text" && re.test(n.args[0])) || (n.args[0] && re.test(String(n.args[0].text ?? ""))));

function nested(state, id, calls, now) {
	const data = { sessionID: "ses_a", id, metadata: { toolCalls: calls }, content: [{ type: "text", text: "Error: build broke" }] };
	return core.track(state, "session.tool.success", core.compact("session.tool.success", data), now);
}

test("a call that failed inside execute counts, and its fix too", () => {
	let s = core.emptyState();
	s = nested(s, "1", [{ tool: "shell", status: "error", input: { command: "node build.js --prod" } }], 1);
	assert.equal(s.sessions.ses_a.failures, 1);
	s = nested(s, "2", [{ tool: "edit", status: "completed", input: { filePath: "build.js" } }, { tool: "shell", status: "completed", input: { command: "node build.js --prod" } }], 2);
	assert.equal(s.sessions.ses_a.recovered, 1);
	assert.equal(s.sessions.ses_a.quick, 0);
	for (const id of ["3", "4", "5"]) s = nested(s, id, [], 3);
	assert.equal(core.due(s, "ses_a", P, 4), "recovered");
});

test("a second try that works at once is not worth a review alone", () => {
	let s = core.emptyState();
	const pair = (n) => {
		s = nested(s, n + "a", [{ tool: "shell", status: "error", input: { command: "node build.js" } }], n);
		s = nested(s, n + "b", [{ tool: "shell", status: "completed", input: { command: "node build.js" } }], n);
	};
	for (let i = 1; i < core.QUICK_FIXES; i++) pair(i);
	assert.equal(core.due(s, "ses_a", P, 9), null);
	pair(9);
	assert.equal(core.due(s, "ses_a", P, 10), "recovered");
});

test("complaints are corrections; doubts and long briefs are not", () => {
	for (const x of ["no me gusta, ponlo más grande", "eso se rompió con el cambio", "te dije que en claro también", "no se abre el panel", "that's not what I asked"]) assert.equal(core.isCorrection(x), true, x);
	for (const x of ["no sé si eso conviene", "no se si se puede", "no hay forma de usarlo?", "Never invent data. ".repeat(100)]) assert.equal(core.isCorrection(x), false, x.slice(0, 40));
});

test("a lesson counts as used only by chats that opened it later, a subagent as its chat", () => {
	let s = { ...core.emptyState(), usesSince: 1, ledger: [run("r1", 100, ["rune-ui/SKILL.md"])] };
	const open = (ses, id, at, parent) => {
		s = core.track(s, "session.tool.input.started", { sessionID: ses, id, name: "skill" }, at, parent);
		s = core.track(s, "session.tool.called", { sessionID: ses, id, input: { id: "rune-ui" } }, at, parent);
	};
	open("ses_old", "1", 50);
	assert.deepEqual(core.reuse(s, s.ledger[0]), []);
	open("ses_new", "2", 150);
	open("ses_kid", "3", 160, "ses_new");
	assert.deepEqual(core.reuse(s, s.ledger[0]), ["ses_new"]);
	assert.deepEqual([core.progress(s).lessons, core.progress(s).chats], [1, 1]);
	s = { ...s, uses: { "rune-ui/SKILL.md": [["ses_x", 200], ["ses_y", 210]] }, unsettled: ["ses_y"] };
	const settled = core.settleUses(s, { ses_y: "ses_x" });
	assert.deepEqual(settled.uses["rune-ui/SKILL.md"], [["ses_x", 210]]);
	assert.deepEqual(settled.unsettled, []);
});

test("levels go up with points and never down with more", () => {
	let last = 0;
	for (let n = 0; n < 60; n++) {
		const p = core.progress({ ...core.emptyState(), stats: { older: n } });
		assert.ok(p.level >= last && p.next > 0 && p.share >= 0 && p.share < 1, JSON.stringify(p));
		last = p.level;
	}
	assert.ok(last > 3);
});

test("a failed automatic review shows in the panel with its reason, and the next good one clears it", async () => {
	const h = load({ record: core.noteTrouble(core.emptyState(), "failed", "copy failed", Date.now()), reviewerWrites: (s) => { s["rune-ui/SKILL.md"] = skill("rune-ui", "1. Build.\n2. Reload."); } });
	assert.ok(text(h.renderPanel(), /trouble\.title/));
	assert.ok(text(h.renderPanel(), /copy failed/));
	await h.commands.review.run();
	assert.ok(!text(h.renderPanel(), /trouble\.title/));
});

test("the sky, a skill as a filter, the skills tab and the rest of a long list", () => {
	const now = Date.now();
	const ledger = Array.from({ length: 15 }, (_, i) => run("r" + i, now - i * H, [(i % 2 ? "rune-ui" : "deploy") + "/SKILL.md"]));
	const h = load({ record: { ...core.emptyState(), ledger } });
	const cards = () => h.renderPanel().filter((n) => n.args[0] && /-toggle$/.test(String(n.args[0].key))).length;
	const press = (key) => h.renderPanel().find((n) => n.args[0] && n.args[0].key === key).args[0].onPress();
	assert.equal(cards(), 12);
	press("more");
	assert.equal(cards(), 15);
	press("star-rune-ui");
	assert.equal(cards(), 7);
	press("filter-clear");
	h.renderPanel().find((n) => n.name === "tabs").args[0].onChange({ value: "skills" });
	assert.equal(cards(), 0);
	press("skill-lock-deploy");
	assert.deepEqual(h.prefs().locked, ["deploy"]);
});
