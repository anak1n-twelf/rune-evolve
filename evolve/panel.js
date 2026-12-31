// Evolve's side panel: how far the agent has come (the level and its map of skills), what it is watching for in this
// chat, and every lesson with its diff, its undo and whether any later chat opened it. init.js owns the state and the
// work; this file only draws, from what it is given in `deps`.

const ui = require("@opencode/ui");
const core = require("./core");

// Quiet on purpose: the theme's own greys, and its accent only for what moves (the way to the next level, what is
// new). A skill is told apart by its name and its size, never by a colour.
const ACCENT = "accent";
// Where the skills hang around the core, the most taught first: share of the width, points from the top.
const SLOTS = [[0.2, 66], [0.8, 70], [0.21, 164], [0.8, 168], [0.5, 212], [0.075, 116], [0.925, 120], [0.36, 28], [0.64, 28]];
const SKY = 248;
const CORE = [0.5, 116];
const RING = 46;
const FRESH_MS = 24 * 60 * 60 * 1000;
const FIRST = 12;

module.exports = function createPanel(deps) {
	const { t, state, settings, shared, act, isOpen, diffOf, revision, versions } = deps;
	// What this window looks at: which list, of which skill, and whether the whole of it.
	const seen = { tab: "lessons", skill: undefined, all: false };
	const show = (patch) => {
		Object.assign(seen, patch);
		deps.redraw();
	};

	function ago(at) {
		const minutes = Math.max(0, Math.round((Date.now() - at) / 60000));
		if (minutes < 1) return t("time.now");
		if (minutes < 60) return t("time.minutes", { count: minutes });
		const hours = Math.round(minutes / 60);
		if (hours < 48) return t("time.hours", { count: hours });
		return t("time.days", { count: Math.round(hours / 24) });
	}

	// The skill a ledger change belongs to: "name/" for an archived skill, else its path's first folder.
	const skillName = (change) => (change.kind === "archived" ? change.rel.replace(/\/$/, "") : core.skillOf(change.rel));
	const plain = (text) => text.replace(/`/g, "");

	// Skill -> { name, lessons, chats, last (the newest lesson) }, the most taught first.
	function taught(now) {
		const map = core.lessonsBySkill(now);
		return Object.keys(map).map((name) => {
			const since = map[name][map[name].length - 1].at;
			const chats = new Set();
			for (const rel of Object.keys(now.uses)) {
				if (core.skillOf(rel) !== name) continue;
				for (const [chat, at] of now.uses[rel]) if (at > since) chats.add(chat);
			}
			return { name, lessons: map[name].length, chats: chats.size, last: map[name][0].at };
		}).sort((a, b) => b.lessons - a.lessons || b.chats - a.chats || b.last - a.last);
	}

	function iconPress(key, icon, label, disabled, onPress) {
		return ui.iconButton({ key, icon, variant: "ghost-muted", size: "small", shrink: false, disabled, label, help: label, onPress });
	}

	// --- The map ---------------------------------------------------------------------------------------------------

	// Hairlines from the core to each skill, the skills, and the ring with the way to the next level.
	function skyShapes(w, stars, progress) {
		const middle = [w * CORE[0], CORE[1]];
		const shapes = [];
		for (const s of stars) {
			const [x, y] = s.at;
			const length = Math.hypot(x - middle[0], y - middle[1]);
			const unit = [(x - middle[0]) / length, (y - middle[1]) / length];
			const at = (d) => [middle[0] + unit[0] * d, middle[1] + unit[1] * d];
			shapes.push({ kind: "line", from: at(RING + 12), to: at(length - s.radius - 5), color: "border-base", width: 1, cap: "round" });
		}
		for (const s of stars) {
			shapes.push({ kind: "circle", center: s.at, radius: s.radius, fill: s.dim ? "surface-4" : s.fresh ? ACCENT : "icon-base" });
		}
		shapes.push({ kind: "circle", center: middle, radius: RING, stroke: "surface-3", strokeWidth: 5 });
		const share = Math.max(0.03, Math.min(1, progress.share));
		const points = Array.from({ length: 65 }, (_, i) => {
			const angle = -Math.PI / 2 + Math.PI * 2 * share * (i / 64);
			return [middle[0] + Math.cos(angle) * RING, middle[1] + Math.sin(angle) * RING];
		});
		shapes.push({ kind: "polyline", points, color: ACCENT, width: 5, cap: "round", join: "round" });
		return shapes;
	}

	const turnShapes = (size) => [{ kind: "arc", center: [size / 2, size / 2], radius: size / 2 - 3, startAngle: 0, endAngle: 1.3, stroke: ACCENT, strokeWidth: 2 }];

	// The moment a lesson lands: the ring closes and two thin waves leave it.
	const waveShapes = (size) => [
		{ kind: "circle", center: [size / 2, size / 2], radius: RING, stroke: ACCENT, strokeWidth: 5 },
		{ kind: "circle", center: [size / 2, size / 2], radius: RING + 11, stroke: ACCENT, strokeWidth: 1.5 },
		{ kind: "circle", center: [size / 2, size / 2], radius: RING + 20, stroke: ACCENT, strokeWidth: 0.75 },
	];

	function sky(now, w, active, learned) {
		const progress = core.progress(now);
		const list = taught(now);
		const most = Math.max(1, ...list.map((s) => s.lessons));
		const stars = list.slice(0, SLOTS.length).map((s, i) => ({
			...s,
			at: [Math.round(SLOTS[i][0] * w), SLOTS[i][1]],
			radius: 3.5 + 6.5 * Math.sqrt(s.lessons / most),
			fresh: Date.now() - s.last < FRESH_MS,
			dim: seen.skill !== undefined && seen.skill !== s.name,
		}));
		const middle = [Math.round(w * CORE[0]), CORE[1]];
		const box = 2 * (RING + 14);
		const flashing = learned.until > Date.now();
		const inside = [ui.canvas({ key: "sky", w, h: SKY, viewBox: [w, SKY], shapes: skyShapes(w, stars, progress) })];
		if (active) {
			inside.push(ui.box({ key: "turn", pin: { left: middle[0] - box / 2, top: middle[1] - box / 2 }, w: box, h: box, loop: "spin:2.4" }, [ui.canvas({ key: "c", w: box, h: box, viewBox: [box, box], shapes: turnShapes(box) })]));
		}
		if (flashing && !active) {
			const size = 2 * (RING + 22);
			inside.push(ui.box({ key: "wave-" + learned.until, pin: { left: middle[0] - size / 2, top: middle[1] - size / 2 }, w: size, h: size, enter: "fade scale spring:0.8", exit: "fade" }, [ui.canvas({ key: "c", w: size, h: size, viewBox: [size, size], shapes: waveShapes(size) })]));
		}
		inside.push(ui.col({ key: "level", pin: { left: middle[0] - RING, top: middle[1] - RING }, w: RING * 2, h: RING * 2, center: true, gap: 0, help: t("panel.levelHelp") }, [
			ui.text(t("panel.level"), { key: "word", size: 11, color: "text-weak" }),
			ui.metric({ key: "n", value: progress.level, text: String(progress.level), size: 36, weight: "semibold", lineHeight: 40, color: "text-strong" }),
		]));
		for (const s of stars) {
			const wide = Math.min(116, Math.round(w * 0.28));
			const tall = s.radius * 2 + 22;
			const left = Math.max(2, Math.min(w - wide - 2, s.at[0] - wide / 2));
			const edge = s.at[0] < wide / 2 ? "start" : s.at[0] > w - wide / 2 ? "end" : "center";
			inside.push(ui.col({
				key: "star-" + s.name,
				pin: { left, top: s.at[1] - s.radius },
				w: wide,
				h: tall,
				align: edge,
				justify: "end",
				px: 2,
				radius: 8,
				role: "button",
				label: s.name,
				help: s.name + " · " + t("panel.lessonsOf", { count: s.lessons }) + " · " + t("panel.usedIn", { count: s.chats }),
				cursor: "pointer",
				pressScale: 0.94,
				onPress: () => show({ tab: "lessons", all: false, skill: seen.skill === s.name ? undefined : s.name }),
			}, [ui.text(s.name, { key: "t", size: 11, color: s.dim ? "text-weaker" : "text-base", truncate: true, maxW: wide - 4 })]));
		}
		inside.push(ui.box({ key: "open-settings", pin: { left: w - 38, top: 10 }, w: 28, h: 28, radius: 8, center: true, hover: "surface-hover", cursor: "pointer", role: "button", label: t("panel.settings"), help: t("panel.settings"), onPress: () => act.openSettings() }, [ui.icon("settings-gear", { key: "i", size: 16, color: "icon-weak" })]));
		const newest = flashing ? now.ledger.find(core.isLesson) : undefined;
		const news = newest ? t("panel.evolvedIn", { names: [...new Set(newest.changes.filter((c) => c.status === "kept").map(skillName))].join(", ") }) : undefined;
		const foot = ui.row({ key: "foot", px: 16, pb: 14, gap: 10, align: "end" }, [
			ui.col({ key: "stage", grow: 1, shrink: true, minW: 0, gap: 2 }, [
				ui.text(active ? t("panel.evolving") : flashing ? t("panel.evolved", { count: learned.count }) : t("stage." + progress.stage), { key: flashing ? "evolved" : "name", size: 20, weight: "semibold", lineHeight: 26, color: "text-strong", truncate: true }),
				ui.text(active ? statusLine(undefined, active, true) : news ? news : t("stage." + progress.stage + ".body"), { key: "body", size: 12, color: "text-weak", wrap: true }),
			]),
			ui.col({ key: "next", shrink: false, align: "end", gap: 0 }, [
				ui.metric({ key: "points", value: progress.next, text: String(progress.next), size: 14, weight: "semibold", color: "text-strong" }),
				ui.text(t("panel.toNext", { level: progress.level + 1 }), { key: "to", size: 11, color: "text-weak", noWrap: true }),
			]),
		]);
		return ui.col({ key: "hero", w: "full", radius: 16, clip: true, fill: "surface-1", enter: "fade" }, [ui.box({ key: "map", w, h: SKY }, inside), foot]);
	}

	const line = (key) => ui.box({ key, w: "full", h: 1, fill: "border-weak" });

	// Rows in one card, a hairline between them.
	function group(key, rows) {
		return ui.col({ key, w: "full", fill: "surface-1", radius: 12, clip: true, gap: 0 }, rows.flatMap((row, i) => (i === 0 ? [row] : [line("line-" + i), row])));
	}

	function figure(key, value, label, help) {
		return ui.col({ key, grow: 1, w: 0, minW: 0, px: 14, py: 12, gap: 1, help }, [
			ui.metric({ key: "n", value, text: String(value), size: 22, weight: "semibold", lineHeight: 28, color: "text-strong" }),
			ui.text(label, { key: "l", size: 11, color: "text-weak", wrap: true, maxLines: 2 }),
		]);
	}

	// --- This chat -------------------------------------------------------------------------------------------------

	function statusLine(sessionId, active, filesHere) {
		const p = settings();
		if (active === core.CURATOR) return t("panel.curating");
		if (active) return t(sessionId !== undefined && active !== sessionId ? "panel.reviewingOther" : "panel.reviewingThis");
		if (!filesHere) return t("panel.remote");
		if (!sessionId) return t("panel.noSession");
		if (!p.auto) return t("panel.autoOff");
		const now = state();
		const e = now.sessions[sessionId];
		const evidence = core.isTable(e) && ((e.corrections ?? 0) > 0 || (e.recovered ?? 0) > 0);
		if (evidence || (p.threshold > 0 && core.isTable(e) && e.tools >= p.threshold)) {
			const wait = core.isTable(e) && e.lastReviewAt > 0 ? Math.ceil((e.lastReviewAt + core.MIN_GAP_MS - Date.now()) / 60000) : 0;
			if (wait > 0) return t("panel.waiting", { count: wait });
			if (core.due(now, sessionId, p, Date.now())) return t("panel.due");
			return t("panel.gathering");
		}
		if (p.threshold === 0) return t("panel.autoOnEvidence");
		return t("panel.autoOn", { count: core.isTable(e) ? e.tools : 0, threshold: p.threshold });
	}

	function chatCard(sessionId, active, filesHere) {
		const e = sessionId ? state().sessions[sessionId] : undefined;
		const found = [];
		if (core.isTable(e)) {
			if (e.corrections > 0) found.push(t("panel.corrections", { count: e.corrections }));
			if (e.recovered > 0) found.push(t("panel.fixed", { count: e.recovered }));
			if (e.tools > 0) found.push(t("panel.calls", { count: e.tools }));
		}
		const children = [
			ui.row({ key: "head", gap: 8, align: "center" }, [
				ui.text(t("panel.thisChat"), { key: "t", size: 13, weight: "semibold", color: "text-strong", grow: 1, shrink: true, minW: 0 }),
				ui.button({ key: "review-now", text: t("panel.reviewShort"), variant: "primary", size: "small", shrink: false, disabled: Boolean(active) || !sessionId, loading: Boolean(active) && active === sessionId, help: t("panel.review"), onPress: () => sessionId && act.review(sessionId) }),
			]),
			ui.text(statusLine(sessionId, active, filesHere), { key: "status", size: 12, color: "text-base", wrap: true }),
		];
		if (found.length > 0) children.push(ui.text(found.join(" · "), { key: "found", size: 12, color: "text-weak", wrap: true }));
		return ui.col({ key: "chat", w: "full", fill: "surface-1", radius: 12, pad: 14, gap: 6 }, children);
	}

	// The last automatic review failed: said here, since nobody asked for it and a toast would be noise.
	function troubleCard(trouble, sessionId, active) {
		return ui.row({ key: "trouble", w: "full", fill: "surface-1", radius: 12, pad: 14, gap: 10, align: "start", enter: "fade slide-down" }, [
			ui.icon("warning", { key: "i", color: "status-danger", shrink: false }),
			ui.col({ key: "t", grow: 1, shrink: true, minW: 0, gap: 3 }, [
				ui.text(t("trouble.title", { count: trouble.times ?? 1, time: ago(trouble.at) }), { key: "title", size: 13, weight: "semibold", color: "text-strong", wrap: true }),
				ui.text(t("trouble." + (["agent", "model", "noConfig", "timeout"].includes(trouble.outcome) ? trouble.outcome : "failed")), { key: "why", size: 12, color: "text-base", wrap: true }),
				...(trouble.text ? [ui.text(trouble.text, { key: "text", size: 11, mono: true, color: "text-weak", wrap: true, selectable: true, maxLines: 4 })] : []),
			]),
			...(sessionId ? [ui.button({ key: "retry", text: t("action.retry"), variant: "neutral", size: "small", shrink: false, disabled: Boolean(active), onPress: () => act.review(sessionId) })] : []),
		]);
	}

	// --- Lessons ---------------------------------------------------------------------------------------------------

	function diffView(key) {
		const d = diffOf(key);
		if (d === undefined) return ui.text(t("panel.loading"), { key: key + "-loading", size: 12, color: "text-weak" });
		if (d.error) return ui.text(t("panel.diffUnavailable"), { key: key + "-error", size: 12, color: "text-weak", wrap: true });
		const rows = d.lines.slice(0, 120).map((line, i) =>
			ui.row({ key: key + "-r" + i, w: "full", px: 8, py: 1, fill: line.op === "+" ? "status-success-bg" : line.op === "-" ? "status-danger-bg" : undefined }, [
				ui.text(line.op === "…" ? "⋯" : line.op + " " + line.text, { key: "t", size: 11, mono: true, wrap: true, shrink: true, minW: 0, color: line.op === "+" || line.op === "-" ? "text-strong" : "text-weak" }),
			]),
		);
		if (d.lines.length > 120) rows.push(ui.text(t("panel.diffMore", { count: d.lines.length - 120 }), { key: key + "-more", size: 11, color: "text-weak", px: 8 }));
		if (d.now) rows.unshift(ui.text(t("panel.diffNow"), { key: key + "-now", size: 11, color: "text-weak", wrap: true, px: 8 }));
		return ui.col({ key: key + "-diff", w: "full", gap: 0, fill: "surface-2", radius: 8, py: 8, clip: true }, rows);
	}

	const reasonsOf = (change) => (change.reasons ? ": " + change.reasons.map((r) => t("reason." + r)).join(", ") : "");

	// One file or archived skill of an opened run: what happened, its diff and its undo.
	function changeRow(now, runId, change, working) {
		const rel = change.rel;
		const key = runId + "|" + rel;
		const kept = change.status === "kept";
		const unsafe = change.status === "unsafe";
		const archived = change.kind === "archived";
		const opened = isOpen(key);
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
		if (kept && !archived) row.push(iconPress(key + "-diff-btn", opened ? "outline-eye-slash" : "outline-eye", t("action.diff"), false, () => act.toggleDiff(runId, rel)));
		if (kept || unsafe) {
			const can = core.canUndo(now, runId, rel);
			const label = archived ? t("action.restore") : !can ? t("action.undoLater") : unsafe ? t("action.putBack") : t("action.undo");
			row.push(iconPress(key + "-undo", "outline-undo", label, working[key] === true || !can, () => act.undo(runId, rel, archived)));
		}
		const children = [ui.row({ key: key + "-row", gap: 8, align: "start" }, row)];
		if (opened && kept && !archived) children.push(diffView(key));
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

	function lockButton(key, name) {
		const locked = settings().locked.includes(name);
		return ui.button({ key, icon: "lock", text: t(locked ? "action.unlock" : "action.lock", { name }), variant: "ghost-muted", size: "small", shrink: false, onPress: () => act.toggleLocked(name) });
	}

	// A lesson, closed by default: its skill, what the agent learned, why, and whether a later chat opened it. Opened:
	// the full summary, each file with its diff and undo, what the reviewer was not allowed to do, and the locks.
	function runCard(now, run, working, chats) {
		const key = "run-" + run.id;
		const opened = isOpen(run.id);
		const kept = run.changes.filter((c) => c.status === "kept");
		const unsafe = run.changes.some((c) => c.status === "unsafe");
		const muted = kept.length === 0 && !unsafe;
		// A curator pass is named by the skills that received content; what it absorbed shows under Details.
		const named = kept.filter((c) => c.kind !== "archived");
		const skills = [...new Set((named.length > 0 ? named : kept.length > 0 ? kept : run.changes).map(skillName).filter(Boolean))];
		const curator = run.reason === "curator";
		const merged = kept.filter((c) => c.kind === "archived" && c.into);
		const headline = core.headline(run);
		let line = plain(headline);
		if (curator && merged.length > 0 && line === "") line = merged.map((c) => skillName(c) + " → " + c.into).join(", ");
		if (unsafe) line = t("panel.runUnsafe");
		else if (muted) line = run.changes.every((c) => c.status === "undone") ? t("panel.runUndone") : t("panel.runBlocked");
		else if (line === "") line = t("panel.runChanged", { count: kept.length });
		const refused = Array.isArray(run.refused) ? run.refused : [];
		const born = kept.some((c) => c.kind === "added" && /^[^/]+\/SKILL\.md$/.test(c.rel));
		const facts = [t("reasonLabel." + run.reason)];
		if (born) facts.unshift(t("panel.newSkill"));
		if (!muted && chats !== undefined && chats > 0) facts.push(t("panel.reused", { count: chats }));
		if (refused.length > 0) facts.push(t("panel.notApplied", { count: refused.length }));
		const head = ui.row({
			key: key + "-toggle",
			w: "full",
			gap: 10,
			px: 14,
			py: 12,
			align: "start",
			hover: "surface-hover",
			cursor: "pointer",
			role: "button",
			label: t(opened ? "panel.hide" : "panel.details") + ": " + line,
			onPress: () => act.toggleRun(run.id),
		}, [
			...(unsafe ? [ui.icon("warning", { key: "i", size: 16, color: "status-danger", shrink: false })] : []),
			ui.col({ key: "body", grow: 1, shrink: true, minW: 0, gap: 3 }, [
				ui.row({ key: "name", gap: 8, align: "center" }, [
					ui.text(skills.join(" · ") || t("reasonLabel." + run.reason), { key: "skills", size: 12, color: "text-weak", grow: 1, shrink: true, minW: 0, truncate: true }),
					ui.text(ago(run.at), { key: "at", size: 11, color: "text-weak", shrink: false }),
					ui.icon(opened ? "chevron-down" : "chevron-right", { key: "open", size: 14, color: "icon-weak", shrink: false }),
				]),
				ui.text(line, { key: key + "-line", size: 14, weight: "medium", lineHeight: 19, color: unsafe ? "status-danger" : muted ? "text-weak" : "text-strong", wrap: true }),
				ui.text(facts.join(" · "), { key: "facts", size: 11, color: "text-weak", wrap: true }),
			]),
		]);
		const children = [head];
		if (opened) {
			const inside = [];
			if (run.sessionTitle) inside.push(ui.text(t("panel.from", { title: run.sessionTitle }), { key: key + "-from", size: 11, color: "text-weak", wrap: true }));
			if (run.summary && run.summary.trim() !== headline) inside.push(ui.text(run.summary, { key: key + "-summary", size: 12, color: "text-base", wrap: true, selectable: true }));
			for (const change of run.changes) inside.push(changeRow(now, run.id, change, working));
			refused.forEach((item, i) => inside.push(refusedRow(run, item, i)));
			const lockable = [...new Set(run.changes.filter((c) => c.kind !== "archived").map(skillName).filter(core.validSkillName))];
			if (lockable.length > 0) inside.push(ui.row({ key: run.id + "-locks", gap: 6, wrap: true }, lockable.map((name) => lockButton(run.id + "-lock-" + name + "-button", name))));
			children.push(ui.col({ key: key + "-inside", px: 14, pb: 14, pt: 10, gap: 10, enter: "fade slide-down" }, inside));
		}
		return ui.col({ key, w: "full", gap: 0 }, children);
	}

	function period(at) {
		const age = Date.now() - at;
		return age < FRESH_MS ? "day" : age < 7 * FRESH_MS ? "week" : "older";
	}

	function lessonList(view, now, working) {
		const runs = now.ledger.filter((run) => seen.skill === undefined || run.changes.some((c) => skillName(c) === seen.skill));
		const out = [];
		if (seen.skill !== undefined) {
			out.push(ui.row({ key: "filter", gap: 8, align: "center" }, [
				ui.text(seen.skill, { key: "t", size: 13, weight: "semibold", color: "text-strong", grow: 1, shrink: true, minW: 0, truncate: true }),
				ui.button({ key: "filter-clear", text: t("panel.showAll"), variant: "ghost-muted", size: "small", shrink: false, onPress: () => show({ skill: undefined }) }),
			]));
		}
		const shown = seen.all ? runs : runs.slice(0, FIRST);
		for (const when of ["day", "week", "older"]) {
			const rows = shown.filter((run) => period(run.at) === when).map((run) => {
				const chats = core.isLesson(run) ? core.reuse(now, run) : undefined;
				const undoing = Object.keys(working).filter((key) => key.startsWith(run.id + "|")).join(",");
				const own = [versions.card(), revision(run.id), undoing, ago(run.at), chats ? chats.length : ""].join("|");
				return view.Memo("card-" + run.id, own, () => runCard(now, run, working, chats ? chats.length : undefined));
			});
			if (rows.length === 0) continue;
			out.push(ui.text(t("period." + when), { key: "period-" + when, size: 12, color: "text-weak", px: 14, pt: 4 }));
			out.push(group("group-" + when, rows));
		}
		if (!seen.all && runs.length > FIRST) {
			out.push(ui.button({ key: "more", text: t("panel.more", { count: runs.length - FIRST }), variant: "ghost-muted", size: "normal", onPress: () => show({ all: true }) }));
		}
		return out;
	}

	// --- Skills ----------------------------------------------------------------------------------------------------

	function skillList(now) {
		const list = taught(now);
		const most = Math.max(1, ...list.map((s) => s.lessons));
		return [group("skills", list.map((s) => {
			const locked = settings().locked.includes(s.name);
			return ui.row({ key: "skill-" + s.name, w: "full", px: 14, py: 12, gap: 12, align: "center" }, [
				ui.col({ key: "open", grow: 1, shrink: true, minW: 0, gap: 7, cursor: "pointer", role: "button", label: s.name, onPress: () => show({ tab: "lessons", skill: s.name, all: false }) }, [
					ui.row({ key: "top", gap: 8, align: "center" }, [
						ui.text(s.name, { key: "n", size: 14, weight: "medium", color: "text-strong", grow: 1, shrink: true, minW: 0, truncate: true }),
						ui.text(ago(s.last), { key: "at", size: 11, color: "text-weak", shrink: false }),
					]),
					ui.box({ key: "bar", w: "full", h: 3, radius: 2, fill: "surface-3", clip: true }, [
						ui.box({ key: "fill", w: `${Math.max(4, Math.round((s.lessons / most) * 100))}%`, h: 3, radius: 2, fill: "icon-base" }),
					]),
					ui.text(t("panel.lessonsOf", { count: s.lessons }) + " · " + (s.chats > 0 ? t("panel.usedIn", { count: s.chats }) : t("panel.notUsed")), { key: "l", size: 12, color: "text-weak", wrap: true }),
				]),
				ui.iconButton({ key: "skill-lock-" + s.name, icon: "lock", variant: "ghost-muted", size: "small", shrink: false, pressed: locked, label: t(locked ? "action.unlock" : "action.lock", { name: s.name }), help: t(locked ? "action.unlock" : "action.lock", { name: s.name }), onPress: () => act.toggleLocked(s.name) }),
			]);
		}))];
	}

	// One quiet line at the bottom: how big the library is, when it was last tidied, what nobody uses, and Curate.
	function libraryRow(now, library, active) {
		const p = settings();
		const rows = Array.isArray(library.rows) ? library.rows : [];
		const known = library.status === "ready" || rows.length > 0;
		const stale = known ? core.staleness(now, p, rows, Date.now()).stale : [];
		const last = now.curator.last ?? 0;
		const parts = [];
		if (known) parts.push(t("panel.skills", { count: rows.length }));
		else if (library.status === "loading") parts.push(t("panel.loading"));
		else if (library.status === "error") parts.push(t("panel.libraryFailed"));
		parts.push(!p.curator ? t("panel.curatorOff") : last > 0 ? t("panel.curatedAgo", { time: ago(last) }) : t("panel.neverCurated"));
		if (stale.length > 0) parts.push(t("panel.unused", { count: stale.length, names: stale.slice(0, 3).join(", ") + (stale.length > 3 ? "…" : "") }));
		const row = [
			ui.icon("archive", { key: "i", color: "icon-weak", shrink: false }),
			ui.text(parts.join(" · "), { key: "t", size: 11, color: "text-weak", grow: 1, shrink: true, minW: 0, wrap: true }),
		];
		if (!known && library.status !== "loading") row.push(iconPress("library-load", "refresh", t("panel.libraryLoad"), false, () => act.loadLibrary()));
		row.push(ui.button({ key: "curate-now", text: t("panel.curateNow"), variant: "ghost-muted", size: "small", shrink: false, disabled: Boolean(active), onPress: () => act.curate() }));
		return ui.row({ key: "library", gap: 8, align: "center" }, row);
	}

	// --- All of it -------------------------------------------------------------------------------------------------

	// width: the panel's own. The version of each part is what it reads, so a turn that ends redraws no lesson.
	function render(view, { sessionId, width, height, filesHere }) {
		const w = Math.max(260, Math.round(width) - 24);
		const h = Math.floor(height);
		const tall = h > 0 ? { h } : { grow: 1, minH: 0 };
		return view.Memo("panel-" + (sessionId ?? ""), [versions.all(), filesHere, w, h].join("|"), () => {
			const now = state();
			const { active, learned, library, working } = shared();
			const children = [
				sky(now, w, active, learned),
			];
			if (now.trouble) children.push(troubleCard(now.trouble, sessionId, active));
			if (now.ledger.length > 0) {
				const progress = core.progress(now);
				const grown = taught(now).length;
				children.push(ui.row({ key: "figures", w: "full", fill: "surface-1", radius: 12, gap: 0, align: "stretch" }, [
					figure("lessons", progress.lessons, t("panel.tileLessons", { count: progress.lessons })),
					figure("chats", progress.chats, t("panel.tileChats", { count: progress.chats }), t("panel.tileChatsHelp")),
					figure("skills", grown, t("panel.tileSkills", { count: grown })),
				]));
			}
			children.push(chatCard(sessionId, active, filesHere));
			if (now.ledger.length === 0) {
				children.push(ui.col({ key: "empty", w: "full", fill: "surface-1", radius: 12, pad: 16, gap: 6 }, [
					ui.text(t("panel.emptyTitle"), { key: "t", size: 14, weight: "semibold", color: "text-strong", wrap: true }),
					ui.text(t("panel.emptyBody"), { key: "b", size: 12, color: "text-base", wrap: true }),
				]));
			} else {
				children.push(ui.tabs({
					key: "tabs",
					items: [{ id: "lessons", label: t("panel.learned") }, { id: "skills", label: t("panel.tabSkills") }],
					value: seen.tab,
					variant: "pill",
					onChange: (e) => show({ tab: e.value === "skills" ? "skills" : "lessons" }),
				}));
				children.push(...(seen.tab === "skills" ? skillList(now) : lessonList(view, now, working)));
			}
			children.push(libraryRow(now, library, active));
			// The host cuts what does not fit and scrolls nothing by itself. The scroller needs the panel's height, or it
			// gets as tall as its content, and its parts right inside: a memo in it reports no more than the height it is given.
			return ui.col({ key: "evolve-panel", w: "full", ...tall }, [
				ui.col({ key: "evolve-scroll", w: "full", ...tall, scrollY: true, gap: 10, pad: 12 }, children),
			]);
		});
	}

	return { render };
};
