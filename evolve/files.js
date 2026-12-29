// Evolve's file work, run through the host's Process service (PowerShell on Windows, sh elsewhere):
//   <config>/skills           the skill library the reviewer edits (<config> = %USERPROFILE%\.config\opencode, or
//                             ${XDG_CONFIG_HOME:-$HOME/.config}/opencode)
//   <config>/agents/evolve.md Evolve's reviewer agent (written by Evolve, permissions limited to the skills folder)
//   <data>/runs/<run>/before  a copy of the skills folder taken before a review, for checking and undo
//   <data>/runs/<run>/after   the files the review changed, as it left them, for the diff
//   <data>/runs/<run>/replaced/<n>  what a put-back or an undo replaced, so nothing is lost for good
//   <data>/archive/<name>-<n> a skill the curator archived, moved out of the skills folder whole
//                             (<data> = %USERPROFILE%\.local\share\opencode\evolve, or
//                             ${XDG_DATA_HOME:-$HOME/.local/share}/opencode/evolve)
// No path is written in this code: the scripts resolve them from the environment. Run ids travel in environment
// variables and lists of relative paths as base64 on stdin; both are checked inside the scripts. File contents travel
// as base64.

const core = require("./core");

const F = {};

let platform;
F.setPlatform = function setPlatform(value) {
	if (value === "windows" || value === "linux") platform = value;
};

async function detectPlatform(process) {
	if (platform === undefined) {
		const out = await process.RunAsync({
			program: "powershell",
			args: ["-NoProfile", "-NonInteractive", "-Command", "exit [int]($env:OS -ne 'Windows_NT')"],
			timeout: 20,
		});
		platform = out.ok ? "windows" : "linux";
	}
	return platform;
}
F.platform = detectPlatform;

const RUN_ID = /^[a-z0-9-]{1,64}$/;
// A path inside the skills folder: forward slashes, no "..", no drive or root, no control characters.
F.validRel = function validRel(rel) {
	return typeof rel === "string" && rel.length > 0 && rel.length <= 260 && !/(^|\/)\.\.(\/|$)|^\/|\\|:|[\u0000-\u001f"]/.test(rel);
};

// --- PowerShell ----------------------------------------------------------------------------------------------------

const WIN_BASE = "$ErrorActionPreference = 'Stop'; [Console]::OutputEncoding = [Text.Encoding]::UTF8; "
	+ "if (-not $env:USERPROFILE) { throw 'no config folder' }; "
	+ "$c = Join-Path $env:USERPROFILE '.config\\opencode'; "
	+ "if (-not (Test-Path -LiteralPath $c -PathType Container)) { throw 'no config folder' }; "
	+ "$s = Join-Path $c 'skills'; $g = Join-Path $c 'agents'; "
	+ "$d = Join-Path $env:USERPROFILE '.local\\share\\opencode\\evolve'; "
	+ "foreach ($x in @($s, $g, $d)) { if (-not (Test-Path -LiteralPath $x)) { [void](New-Item -ItemType Directory -Force -Path $x) } }; "
	+ "function Inside($base, $p) { $root = [IO.Path]::GetFullPath($base).TrimEnd('\\') + '\\'; $full = [IO.Path]::GetFullPath($p); "
	+ "if (-not $full.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) { throw ('path outside base: ' + $full) }; return $full }; "
	+ "function Run() { if ($env:RUN_ID -cnotmatch '^[a-z0-9-]{1,64}$') { throw 'invalid run id' }; return (Join-Path (Join-Path $d 'runs') $env:RUN_ID) }; "
	+ "function Rel($r) { if (-not $r -or $r -match '(^|/)\\.\\.(/|$)|^/|\\\\|:') { throw 'invalid path' }; return $r.Replace('/', '\\') }; "
	+ "function Lines() { return [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())).Split([char]10) | Where-Object { $_ } }; "
	+ "function Field($p, $limit) { if (-not (Test-Path -LiteralPath $p -PathType Leaf)) { return '-' }; if ($limit -and (Get-Item -LiteralPath $p -Force).Length -gt $limit) { return '!' }; "
	+ "return '=' + [Convert]::ToBase64String([IO.File]::ReadAllBytes($p)) }; "
	+ "function Swap($p, $bytes) { $dir = Split-Path -Parent $p; if (-not (Test-Path -LiteralPath $dir)) { [void](New-Item -ItemType Directory -Force -Path $dir) }; "
	+ "$tmp = $p + '.evolve-tmp'; if (Test-Path -LiteralPath $tmp) { Remove-Item -Force -LiteralPath $tmp }; [IO.File]::WriteAllBytes($tmp, $bytes); "
	+ "if (Test-Path -LiteralPath $p) { [IO.File]::Replace($tmp, $p, [NullString]::Value) } else { [IO.File]::Move($tmp, $p) } }; "
	+ "function Hashes($root) { $h = [ordered]@{}; $sha = [Security.Cryptography.SHA256]::Create(); if (Test-Path -LiteralPath $root) { $rp = [IO.Path]::GetFullPath($root).TrimEnd('\\') + '\\'; "
	+ "Get-ChildItem -LiteralPath $root -Recurse -File -Force | Where-Object { $_.Name -notlike '*.evolve-tmp' } | Sort-Object FullName | ForEach-Object { "
	+ "$h[$_.FullName.Substring($rp.Length).Replace('\\', '/')] = [BitConverter]::ToString($sha.ComputeHash([IO.File]::ReadAllBytes($_.FullName))).Replace('-', '') } }; "
	+ "if ($h.Count -eq 0) { return '{}' }; return ($h | ConvertTo-Json -Compress) }; ";

const WIN = {
	paths: WIN_BASE + "[Console]::Out.Write((@{ skills = $s; agents = $g; data = $d } | ConvertTo-Json -Compress))",
	// stdin: base64 of evolve.md; written only when it differs.
	agent: WIN_BASE + "$b = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); $p = Join-Path $g 'evolve.md'; "
		+ "if ((Test-Path -LiteralPath $p) -and ([Convert]::ToBase64String([IO.File]::ReadAllBytes($p)) -ceq [Convert]::ToBase64String($b))) { [Console]::Out.Write('same'); exit 0 }; "
		+ "Swap $p $b; [Console]::Out.Write('written')",
	// Skills that are links to a folder elsewhere: their files are not the library's, so they are neither copied nor edited.
	linked: WIN_BASE + "$n = @(Get-ChildItem -LiteralPath $s -Directory -Force | Where-Object { $_.LinkType } | ForEach-Object { $_.Name }); "
		+ "if ($n.Count -eq 0) { [Console]::Out.Write('[]') } else { [Console]::Out.Write((ConvertTo-Json -InputObject $n -Compress)) }",
	// The files Hashes lists are the ones copied (it does not go into links). The copy is compared with the folder: a review never starts on a copy that could not put a file back.
	snapshot: WIN_BASE + "$r = Run; $b = Join-Path $r 'before'; if (Test-Path -LiteralPath $r) { Remove-Item -Recurse -Force -LiteralPath $r }; "
		+ "[void](New-Item -ItemType Directory -Force -Path $b); "
		+ "$rp = [IO.Path]::GetFullPath($s).TrimEnd('\\') + '\\'; Get-ChildItem -LiteralPath $s -Recurse -File -Force | Where-Object { $_.Name -notlike '*.evolve-tmp' } | ForEach-Object { "
		+ "$t = Join-Path $b $_.FullName.Substring($rp.Length); [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($t)); [IO.File]::Copy($_.FullName, $t, $true) }; "
		+ "$h = Hashes $s; if ($h -cne (Hashes $b)) { throw 'copy incomplete' }; [Console]::Out.Write($h)",
	hashes: WIN_BASE + "[Console]::Out.Write((Hashes $s))",
	baseline: WIN_BASE + "$b = Join-Path (Run) 'before'; if (-not (Test-Path -LiteralPath $b -PathType Container)) { throw 'copy missing' }; [Console]::Out.Write((Hashes $b))",
	// stdin: paths. One line each: before, after and where after comes from. "-" is no file, "!" one over LIMIT bytes,
	// else "=" and base64. With SAVED, after is the version the run kept, when there is one.
	read: WIN_BASE + "$r = Run; $before = Join-Path $r 'before'; $saved = Join-Path $r 'after'; foreach ($line in @(Lines)) { $rel = Rel $line; "
		+ "$bp = Inside $before (Join-Path $before $rel); $ap = Inside $s (Join-Path $s $rel); $from = 'now'; "
		+ "if ($env:SAVED) { $kp = Inside $saved (Join-Path $saved $rel); if (Test-Path -LiteralPath $kp -PathType Leaf) { $ap = $kp; $from = 'saved' } }; "
		+ "[Console]::Out.Write((Field $bp 0) + ' ' + (Field $ap ([long]$env:LIMIT)) + ' ' + $from + [char]10) }",
	// stdin: "<op><tab><path>" lines; prints "ok" or a reason for each. op "keep" stores the file as the run left it.
	// Any other op is the change's kind, and puts the file back as it was before the run: the copy, or nothing for a
	// file the run added. Without the copy a file is never removed. What was there goes to replaced/STAMP first.
	apply: WIN_BASE + "$r = Run; if ($env:STAMP -notmatch '^[0-9]{8,16}$') { throw 'invalid stamp' }; $before = Join-Path $r 'before'; "
		+ "function Put($from, $base, $rel) { Swap (Inside $base (Join-Path $base $rel)) ([IO.File]::ReadAllBytes($from)) }; "
		+ "foreach ($line in @(Lines)) { $res = 'ok'; try { $op, $path = $line.Split([char]9); $rel = Rel $path; $ap = Inside $s (Join-Path $s $rel); $there = Test-Path -LiteralPath $ap -PathType Leaf; "
		+ "if ($op -ceq 'keep') { if ($there) { Put $ap (Join-Path $r 'after') $rel } } else { "
		+ "$bp = Inside $before (Join-Path $before $rel); $copy = Test-Path -LiteralPath $bp -PathType Leaf; "
		+ "if (-not $copy -and ($op -cne 'added' -or -not (Test-Path -LiteralPath $before -PathType Container))) { throw 'copy missing' }; "
		+ "if ($there) { Put $ap (Join-Path (Join-Path $r 'replaced') $env:STAMP) $rel }; "
		+ "if ($copy) { Swap $ap ([IO.File]::ReadAllBytes($bp)) } "
		+ "elseif ($there) { Remove-Item -Force -LiteralPath $ap; $dir = Split-Path -Parent $ap; $root = [IO.Path]::GetFullPath($s).TrimEnd('\\'); "
		+ "while ($dir -and $dir.TrimEnd('\\') -ne $root -and (Test-Path -LiteralPath $dir) -and -not (Get-ChildItem -LiteralPath $dir -Force)) { Remove-Item -Force -LiteralPath $dir; $dir = Split-Path -Parent $dir } } } } "
		+ "catch { $res = $_.Exception.Message -replace '[\r\n]+', ' ' }; [Console]::Out.Write($res + [char]10) }",
	// One JSON row per skill folder that has a SKILL.md: name, description (from the frontmatter), files, bytes.
	inventory: WIN_BASE + "$rows = @(); Get-ChildItem -LiteralPath $s -Directory -Force | Where-Object { $_.Name -notlike '.*' -and -not $_.LinkType } | Sort-Object Name | ForEach-Object { "
		+ "$f = Join-Path $_.FullName 'SKILL.md'; if (Test-Path -LiteralPath $f -PathType Leaf) { $desc = ''; "
		+ "foreach ($line in (Get-Content -LiteralPath $f -TotalCount 60 -Encoding UTF8)) { if ($line -match '^description:\\s*(.*)$') { $desc = $Matches[1].Trim().Trim('\"').Trim(\"'\"); break } }; "
		+ "$all = @(Get-ChildItem -LiteralPath $_.FullName -Recurse -File -Force); $bytes = 0; foreach ($x in $all) { $bytes += $x.Length }; "
		+ "$rows += [ordered]@{ name = $_.Name; description = $desc; files = $all.Count; bytes = $bytes } } }; "
		+ "if ($rows.Count -eq 0) { [Console]::Out.Write('[]') } else { [Console]::Out.Write((ConvertTo-Json -InputObject $rows -Compress -Depth 3)) }",
	// NAME, STAMP: moves skills\NAME to <data>\archive\NAME-STAMP; prints that id.
	archive: WIN_BASE + "if ($env:NAME -cnotmatch '^[a-z0-9][a-z0-9._-]{0,63}$' -or $env:STAMP -notmatch '^[0-9]{8,16}$') { throw 'invalid name' }; "
		+ "$src = Join-Path $s $env:NAME; if (-not (Test-Path -LiteralPath $src -PathType Container)) { throw 'skill missing' }; "
		+ "$a = Join-Path $d 'archive'; if (-not (Test-Path -LiteralPath $a)) { [void](New-Item -ItemType Directory -Force -Path $a) }; "
		+ "$id = $env:NAME + '-' + $env:STAMP; $dst = Join-Path $a $id; if (Test-Path -LiteralPath $dst) { throw 'archive exists' }; "
		+ "Move-Item -LiteralPath $src -Destination $dst; [Console]::Out.Write($id)",
	// ARCHIVE: an id archive printed; moves it back to skills\<name> unless a skill of that name exists again.
	unarchive: WIN_BASE + "if ($env:ARCHIVE -cnotmatch '^([a-z0-9][a-z0-9._-]{0,63})-[0-9]{8,16}$') { throw 'invalid archive' }; $name = $Matches[1]; "
		+ "$src = Join-Path (Join-Path $d 'archive') $env:ARCHIVE; if (-not (Test-Path -LiteralPath $src -PathType Container)) { throw 'archive missing' }; "
		+ "$dst = Join-Path $s $name; if (Test-Path -LiteralPath $dst) { throw 'skill exists' }; Move-Item -LiteralPath $src -Destination $dst; [Console]::Out.Write('ok')",
	// RUN_IDS: comma-separated ids whose copies are no longer needed.
	drop: WIN_BASE + "foreach ($id in ($env:RUN_IDS -split ',')) { if ($id -cmatch '^[a-z0-9-]{1,64}$') { $r = Join-Path (Join-Path $d 'runs') $id; "
		+ "if (Test-Path -LiteralPath $r) { Remove-Item -Recurse -Force -LiteralPath $r } } }; [Console]::Out.Write('ok')",
};

// --- POSIX sh ------------------------------------------------------------------------------------------------------

const SH_BASE = "set -e; c=\"${XDG_CONFIG_HOME:-$HOME/.config}/opencode\"; [ -d \"$c\" ] || { echo 'no config folder' >&2; exit 1; }; "
	+ "s=\"$c/skills\"; g=\"$c/agents\"; d=\"${XDG_DATA_HOME:-$HOME/.local/share}/opencode/evolve\"; mkdir -p \"$s\" \"$g\" \"$d\"; "
	+ "run() { printf '%s' \"$RUN_ID\" | grep -Eqx '[a-z0-9-]{1,64}' || { echo 'invalid run id' >&2; exit 1; }; r=\"$d/runs/$RUN_ID\"; }; "
	+ "rel() { case \"$REL\" in ''|/*|..|../*|*/..|*/../*|*'\\'*|*:*) return 1;; esac; }; "
	+ "field() { if [ ! -f \"$1\" ]; then printf -- -; elif [ \"$2\" -gt 0 ] && [ \"$(wc -c < \"$1\")\" -gt \"$2\" ]; then printf '!'; else printf '='; base64 < \"$1\" | tr -d '\\n'; fi; }; "
	+ "put() { mkdir -p \"$(dirname \"$2\")\" && cp \"$1\" \"$2.evolve-tmp\" && mv -f \"$2.evolve-tmp\" \"$2\"; }; "
	+ "hashes() { printf '{'; first=1; if [ -d \"$1\" ]; then (cd \"$1\" && find . -type f ! -name '*.evolve-tmp' | LC_ALL=C sort) | while IFS= read -r f; do "
	+ "case \"$f\" in *'\"'*|*'\\'*) continue;; esac; h=$(sha256sum \"$1/$f\" | cut -d' ' -f1); "
	+ "[ $first -eq 1 ] || printf ','; first=0; printf '\"%s\":\"%s\"' \"${f#./}\" \"$h\"; done; fi; printf '}'; }; ";

const SH = {
	paths: SH_BASE + "printf '{\"skills\":\"%s\",\"agents\":\"%s\",\"data\":\"%s\"}' \"$s\" \"$g\" \"$d\"",
	agent: SH_BASE + "t=\"$g/evolve.md.evolve-tmp\"; base64 -d > \"$t\"; if [ -f \"$g/evolve.md\" ] && cmp -s \"$t\" \"$g/evolve.md\"; then rm -f \"$t\"; printf same; else mv -f \"$t\" \"$g/evolve.md\"; printf written; fi",
	linked: SH_BASE + "printf '['; first=1; for p in \"$s\"/*; do [ -L \"$p\" ] && [ -d \"$p\" ] || continue; name=$(basename \"$p\"); "
		+ "printf '%s' \"$name\" | grep -Eqx '[a-z0-9][a-z0-9._-]{0,63}' || continue; [ $first -eq 1 ] || printf ','; first=0; printf '\"%s\"' \"$name\"; done; printf ']'",
	snapshot: SH_BASE + "run; rm -rf \"$r\"; mkdir -p \"$r/before\"; cp -R \"$s/.\" \"$r/before/\"; h=$(hashes \"$s\"); [ \"$h\" = \"$(hashes \"$r/before\")\" ] || { echo 'copy incomplete' >&2; exit 1; }; printf '%s' \"$h\"",
	hashes: SH_BASE + "hashes \"$s\"",
	baseline: SH_BASE + "run; [ -d \"$r/before\" ] || { echo 'copy missing' >&2; exit 1; }; hashes \"$r/before\"",
	read: SH_BASE + "run; base64 -d | while IFS= read -r REL; do rel || { echo 'invalid path' >&2; exit 1; }; ap=\"$s/$REL\"; from=now; "
		+ "if [ -n \"$SAVED\" ] && [ -f \"$r/after/$REL\" ]; then ap=\"$r/after/$REL\"; from=saved; fi; "
		+ "field \"$r/before/$REL\" 0; printf ' '; field \"$ap\" \"$LIMIT\"; printf ' %s\\n' \"$from\"; done",
	apply: SH_BASE + "run; printf '%s' \"$STAMP\" | grep -Eqx '[0-9]{8,16}' || { echo 'invalid stamp' >&2; exit 1; }; "
		+ "one() { rel || { echo 'invalid path'; return; }; bp=\"$r/before/$REL\"; ap=\"$s/$REL\"; "
		+ "if [ \"$op\" = keep ]; then if [ ! -f \"$ap\" ] || put \"$ap\" \"$r/after/$REL\"; then echo ok; else echo 'copy failed'; fi; return; fi; "
		+ "if [ ! -f \"$bp\" ] && { [ \"$op\" != added ] || [ ! -d \"$r/before\" ]; }; then echo 'copy missing'; return; fi; "
		+ "if [ -f \"$ap\" ] && ! put \"$ap\" \"$r/replaced/$STAMP/$REL\"; then echo 'copy failed'; return; fi; "
		+ "if [ -f \"$bp\" ]; then if put \"$bp\" \"$ap\"; then echo ok; else echo 'write failed'; fi; return; fi; "
		+ "if ! rm -f \"$ap\"; then echo 'remove failed'; return; fi; "
		+ "dir=$(dirname \"$ap\"); while [ \"$dir\" != \"$s\" ] && rmdir \"$dir\" 2>/dev/null; do dir=$(dirname \"$dir\"); done; echo ok; }; "
		+ "tab=$(printf '\\t'); base64 -d | while IFS=\"$tab\" read -r op REL; do one; done",
	inventory: SH_BASE + "printf '['; first=1; for dir in \"$s\"/*/; do [ -f \"$dir/SKILL.md\" ] || continue; [ ! -L \"${dir%/}\" ] || continue; name=$(basename \"$dir\"); "
		+ "printf '%s' \"$name\" | grep -Eqx '[a-z0-9][a-z0-9._-]{0,63}' || continue; "
		+ "desc=$(head -n 60 \"$dir/SKILL.md\" | sed -n 's/^description:[[:space:]]*//p' | head -n 1 | sed 's/^[\\\"'\\'']//; s/[\\\"'\\'']$//' | tr -d '\\000-\\037' | sed 's/\\\\/\\\\\\\\/g; s/\"/\\\\\"/g'); "
		+ "files=$(find \"$dir\" -type f | wc -l | tr -d ' '); bytes=$(find \"$dir\" -type f -exec cat {} + | wc -c | tr -d ' '); "
		+ "[ $first -eq 1 ] || printf ','; first=0; printf '{\"name\":\"%s\",\"description\":\"%s\",\"files\":%s,\"bytes\":%s}' \"$name\" \"$desc\" \"$files\" \"$bytes\"; done; printf ']'",
	archive: SH_BASE + "printf '%s' \"$NAME\" | grep -Eqx '[a-z0-9][a-z0-9._-]{0,63}' || { echo 'invalid name' >&2; exit 1; }; printf '%s' \"$STAMP\" | grep -Eqx '[0-9]{8,16}' || { echo 'invalid name' >&2; exit 1; }; "
		+ "[ -d \"$s/$NAME\" ] || { echo 'skill missing' >&2; exit 1; }; mkdir -p \"$d/archive\"; id=\"$NAME-$STAMP\"; [ -e \"$d/archive/$id\" ] && { echo 'archive exists' >&2; exit 1; }; "
		+ "mv \"$s/$NAME\" \"$d/archive/$id\"; printf '%s' \"$id\"",
	unarchive: SH_BASE + "printf '%s' \"$ARCHIVE\" | grep -Eqx '[a-z0-9][a-z0-9._-]{0,63}-[0-9]{8,16}' || { echo 'invalid archive' >&2; exit 1; }; name=\"${ARCHIVE%-*}\"; "
		+ "[ -d \"$d/archive/$ARCHIVE\" ] || { echo 'archive missing' >&2; exit 1; }; [ -e \"$s/$name\" ] && { echo 'skill exists' >&2; exit 1; }; mv \"$d/archive/$ARCHIVE\" \"$s/$name\"; printf ok",
	drop: SH_BASE + "IFS=','; for id in $RUN_IDS; do printf '%s' \"$id\" | grep -Eqx '[a-z0-9-]{1,64}' && rm -rf \"$d/runs/$id\"; done; printf ok",
};

// Returns [reason, stdout]; reason is undefined on success.
async function run(process, op, env, stdin) {
	const windows = (await detectPlatform(process)) === "windows";
	const spec = windows
		? { program: "powershell", args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", WIN[op]], env: env ?? {}, timeout: 60 }
		: { program: "sh", args: ["-c", SH[op]], env: env ?? {}, timeout: 60 };
	if (stdin !== undefined) spec.stdin = stdin;
	let out;
	try {
		out = await process.RunAsync(spec);
	} catch (e) {
		return [String(e), ""];
	}
	if (out.ok) return [undefined, typeof out.stdout === "string" ? out.stdout : ""];
	let reason = out.error;
	if (reason === undefined || reason === null || reason === "") reason = String(out.stderr ?? "").slice(0, 300);
	return [reason === "" ? "process failed" : String(reason), ""];
}

function json(text) {
	try {
		return JSON.parse(String(text ?? "").trim());
	} catch (e) {
		return undefined;
	}
}

// [reason, { skills, agents, data }]
F.paths = async function paths(process) {
	const [err, out] = await run(process, "paths");
	if (err) return [err, undefined];
	const value = json(out);
	return value && typeof value.skills === "string" ? [undefined, value] : ["unreadable paths", undefined];
};

// [reason, "written" | "same"]
F.writeAgent = async function writeAgent(process, base64Content) {
	const [err, out] = await run(process, "agent", {}, base64Content);
	return [err, String(out).trim()];
};

// [reason, names]: the skills that are links to a folder elsewhere.
F.linked = async function linked(process) {
	const [err, out] = await run(process, "linked");
	if (err) return [err, undefined];
	const value = json(out);
	return Array.isArray(value) ? [undefined, value.filter((n) => typeof n === "string")] : ["unreadable links", undefined];
};

// Copies the skills folder for run `runId` and returns [reason, { rel: hash }].
F.snapshot = async function snapshot(process, runId) {
	if (!RUN_ID.test(runId)) return ["invalid run id", undefined];
	const [err, out] = await run(process, "snapshot", { RUN_ID: runId });
	if (err) return [err, undefined];
	const value = json(out);
	return value && typeof value === "object" ? [undefined, value] : ["unreadable snapshot", undefined];
};

F.hashes = async function hashes(process) {
	const [err, out] = await run(process, "hashes");
	if (err) return [err, undefined];
	const value = json(out);
	return value && typeof value === "object" ? [undefined, value] : ["unreadable hashes", undefined];
};

// The hashes of the copy taken for run `runId`: what the folder was before it.
F.baseline = async function baseline(process, runId) {
	if (!RUN_ID.test(runId)) return ["invalid run id", undefined];
	const [err, out] = await run(process, "baseline", { RUN_ID: runId });
	if (err) return [err, undefined];
	const value = json(out);
	return value && typeof value === "object" ? [undefined, value] : ["unreadable hashes", undefined];
};

const list = (rows) => core.base64(rows.join("\n") + "\n");

// The files of a run in one process: [reason, { rel: { before, after, large, saved } }], before and after as base64
// (null when the file is absent). large: after is over `limit` bytes and was not read. With `saved`, after is the
// version the run left when it was stored (then saved is true in the answer), else the file as it is now.
F.readMany = async function readMany(process, runId, rels, limit, saved) {
	if (!RUN_ID.test(runId) || !rels.every(F.validRel)) return ["invalid path", undefined];
	if (rels.length === 0) return [undefined, {}];
	const [err, out] = await run(process, "read", { RUN_ID: runId, LIMIT: String(limit), SAVED: saved ? "1" : "" }, list(rels));
	if (err) return [err, undefined];
	const rows = String(out).split("\n").filter((row) => row !== "").map((row) => row.trim().split(" "));
	if (rows.length !== rels.length || rows.some((row) => row.length !== 3)) return ["unreadable file", undefined];
	const text = (field) => (field.startsWith("=") ? field.slice(1) : null);
	const files = {};
	rels.forEach((rel, i) => {
		files[rel] = { before: text(rows[i][0]), after: text(rows[i][1]), large: rows[i][1] === "!", saved: rows[i][2] === "saved" };
	});
	return [undefined, files];
};

// ops: [{ op, rel }] in one process; op is "keep" (store the file as the run left it) or the change's kind (put the
// file back as it was before the run). Returns [reason, { rel: reason }] with only the ones that failed.
F.apply = async function apply(process, runId, ops) {
	if (!RUN_ID.test(runId) || !ops.every((o) => /^[a-z]+$/.test(o.op) && F.validRel(o.rel))) return ["invalid path", undefined];
	if (ops.length === 0) return [undefined, {}];
	const [err, out] = await run(process, "apply", { RUN_ID: runId, STAMP: String(Date.now()) }, list(ops.map((o) => o.op + "\t" + o.rel)));
	if (err) return [err, undefined];
	const rows = String(out).split("\n").filter((row) => row !== "").map((row) => row.trim());
	const failed = {};
	ops.forEach((o, i) => {
		if (rows[i] !== "ok") failed[o.rel] = rows[i] ?? "no answer";
	});
	return [undefined, failed];
};

// Puts one file back. kind is the change's kind: only a file the run added may be removed.
F.restore = async function restore(process, runId, rel, kind) {
	const [err, failed] = await F.apply(process, runId, [{ op: kind ?? "changed", rel }]);
	return err ?? failed[rel];
};

F.drop = async function drop(process, runIds) {
	const ids = (Array.isArray(runIds) ? runIds : []).filter((id) => RUN_ID.test(id));
	if (ids.length === 0) return undefined;
	const [err] = await run(process, "drop", { RUN_IDS: ids.join(",") });
	return err;
};

const NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const ARCHIVE = /^[a-z0-9][a-z0-9._-]{0,63}-[0-9]{8,16}$/;

// [reason, [{ name, description, files, bytes }]]
F.inventory = async function inventory(process) {
	const [err, out] = await run(process, "inventory");
	if (err) return [err, undefined];
	const value = json(out);
	return Array.isArray(value) ? [undefined, value.filter((r) => r && typeof r === "object" && NAME.test(r.name))] : ["unreadable inventory", undefined];
};

// Moves a skill folder out of the skills folder: [reason, archiveId].
F.archive = async function archive(process, name, stamp) {
	const s = String(stamp);
	if (!NAME.test(name) || !/^[0-9]{8,16}$/.test(s)) return ["invalid name", undefined];
	const [err, out] = await run(process, "archive", { NAME: name, STAMP: s });
	if (err) return [err, undefined];
	const id = String(out).trim();
	return ARCHIVE.test(id) ? [undefined, id] : ["unreadable archive id", undefined];
};

F.unarchive = async function unarchive(process, archiveId) {
	if (!ARCHIVE.test(archiveId)) return "invalid archive";
	const [err] = await run(process, "unarchive", { ARCHIVE: archiveId });
	return err;
};

F.classify = function classify(reason) {
	const text = String(reason ?? "");
	if (text.includes("no config folder")) return "noConfig";
	if (text.includes("skill exists")) return "exists";
	if (text.includes("copy missing")) return "noCopy";
	return "failed";
};

module.exports = F;
