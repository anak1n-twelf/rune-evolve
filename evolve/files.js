// Evolve's file work, run through the host's Process service (PowerShell on Windows, sh elsewhere):
//   <config>/skills           the skill library the reviewer edits (<config> = %USERPROFILE%\.config\opencode, or
//                             ${XDG_CONFIG_HOME:-$HOME/.config}/opencode)
//   <config>/agents/evolve.md Evolve's reviewer agent (written by Evolve, permissions limited to the skills folder)
//   <data>/runs/<run>/before  a copy of the skills folder taken before a review, for checking and undo
//   <data>/archive/<name>-<n> a skill the curator archived, moved out of the skills folder whole
//                             (<data> = %USERPROFILE%\.local\share\opencode\evolve, or
//                             ${XDG_DATA_HOME:-$HOME/.local/share}/opencode/evolve)
// No path is written in this code: the scripts resolve them from the environment. Run ids and relative paths travel
// in environment variables and are checked inside the scripts; file contents travel as base64.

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
	+ "function Rel() { $r = $env:REL; if (-not $r -or $r -match '(^|/)\\.\\.(/|$)|^/|\\\\|:') { throw 'invalid path' }; return $r.Replace('/', '\\') }; "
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
	snapshot: WIN_BASE + "$r = Run; $b = Join-Path $r 'before'; if (Test-Path -LiteralPath $r) { Remove-Item -Recurse -Force -LiteralPath $r }; "
		+ "[void](New-Item -ItemType Directory -Force -Path $b); "
		+ "Get-ChildItem -LiteralPath $s -Force | Where-Object { $_.Name -notlike '*.evolve-tmp' } | ForEach-Object { Copy-Item -Recurse -Force -LiteralPath $_.FullName -Destination $b }; "
		+ "[Console]::Out.Write((Hashes $s))",
	hashes: WIN_BASE + "[Console]::Out.Write((Hashes $s))",
	read: WIN_BASE + "$r = Run; $rel = Rel; $bp = Inside (Join-Path $r 'before') (Join-Path (Join-Path $r 'before') $rel); $ap = Inside $s (Join-Path $s $rel); "
		+ "$o = [ordered]@{ before = $null; after = $null }; "
		+ "if (Test-Path -LiteralPath $bp -PathType Leaf) { $o.before = [Convert]::ToBase64String([IO.File]::ReadAllBytes($bp)) }; "
		+ "if (Test-Path -LiteralPath $ap -PathType Leaf) { $o.after = [Convert]::ToBase64String([IO.File]::ReadAllBytes($ap)) }; "
		+ "[Console]::Out.Write(($o | ConvertTo-Json -Compress))",
	// Puts the file back as it was before the run: the copy if there was one, else removes the file (and empty folders).
	restore: WIN_BASE + "$r = Run; $rel = Rel; $bp = Inside (Join-Path $r 'before') (Join-Path (Join-Path $r 'before') $rel); $ap = Inside $s (Join-Path $s $rel); "
		+ "if (Test-Path -LiteralPath $bp -PathType Leaf) { Swap $ap ([IO.File]::ReadAllBytes($bp)) } "
		+ "elseif (Test-Path -LiteralPath $ap -PathType Leaf) { Remove-Item -Force -LiteralPath $ap; $dir = Split-Path -Parent $ap; $root = [IO.Path]::GetFullPath($s).TrimEnd('\\'); "
		+ "while ($dir -and $dir.TrimEnd('\\') -ne $root -and (Test-Path -LiteralPath $dir) -and -not (Get-ChildItem -LiteralPath $dir -Force)) { Remove-Item -Force -LiteralPath $dir; $dir = Split-Path -Parent $dir } }; "
		+ "[Console]::Out.Write('ok')",
	// One JSON row per skill folder that has a SKILL.md: name, description (from the frontmatter), files, bytes.
	inventory: WIN_BASE + "$rows = @(); Get-ChildItem -LiteralPath $s -Directory -Force | Where-Object { $_.Name -notlike '.*' } | Sort-Object Name | ForEach-Object { "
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
	+ "rel() { case \"$REL\" in ''|/*|*..*|*'\\'*|*:*) echo 'invalid path' >&2; exit 1;; esac; }; "
	+ "b64() { base64 < \"$1\" | tr -d '\\n'; }; "
	+ "hashes() { printf '{'; first=1; if [ -d \"$1\" ]; then (cd \"$1\" && find . -type f ! -name '*.evolve-tmp' | LC_ALL=C sort) | while IFS= read -r f; do "
	+ "case \"$f\" in *'\"'*|*'\\'*) continue;; esac; h=$(sha256sum \"$1/$f\" | cut -d' ' -f1); "
	+ "[ $first -eq 1 ] || printf ','; first=0; printf '\"%s\":\"%s\"' \"${f#./}\" \"$h\"; done; fi; printf '}'; }; ";

const SH = {
	paths: SH_BASE + "printf '{\"skills\":\"%s\",\"agents\":\"%s\",\"data\":\"%s\"}' \"$s\" \"$g\" \"$d\"",
	agent: SH_BASE + "t=\"$g/evolve.md.evolve-tmp\"; base64 -d > \"$t\"; if [ -f \"$g/evolve.md\" ] && cmp -s \"$t\" \"$g/evolve.md\"; then rm -f \"$t\"; printf same; else mv -f \"$t\" \"$g/evolve.md\"; printf written; fi",
	snapshot: SH_BASE + "run; rm -rf \"$r\"; mkdir -p \"$r/before\"; cp -R \"$s/.\" \"$r/before/\" 2>/dev/null || true; hashes \"$s\"",
	hashes: SH_BASE + "hashes \"$s\"",
	read: SH_BASE + "run; rel; bp=\"$r/before/$REL\"; ap=\"$s/$REL\"; printf '{\"before\":'; if [ -f \"$bp\" ]; then printf '\"%s\"' \"$(b64 \"$bp\")\"; else printf null; fi; "
		+ "printf ',\"after\":'; if [ -f \"$ap\" ]; then printf '\"%s\"' \"$(b64 \"$ap\")\"; else printf null; fi; printf '}'",
	restore: SH_BASE + "run; rel; bp=\"$r/before/$REL\"; ap=\"$s/$REL\"; if [ -f \"$bp\" ]; then mkdir -p \"$(dirname \"$ap\")\"; cp \"$bp\" \"$ap.evolve-tmp\"; mv -f \"$ap.evolve-tmp\" \"$ap\"; "
		+ "elif [ -f \"$ap\" ]; then rm -f \"$ap\"; dir=$(dirname \"$ap\"); while [ \"$dir\" != \"$s\" ] && rmdir \"$dir\" 2>/dev/null; do dir=$(dirname \"$dir\"); done; fi; printf ok",
	inventory: SH_BASE + "printf '['; first=1; for dir in \"$s\"/*/; do [ -f \"$dir/SKILL.md\" ] || continue; name=$(basename \"$dir\"); "
		+ "printf '%s' \"$name\" | grep -Eqx '[a-z0-9][a-z0-9._-]{0,63}' || continue; "
		+ "desc=$(head -n 60 \"$dir/SKILL.md\" | sed -n 's/^description:[[:space:]]*//p' | head -n 1 | sed 's/^[\\\"'\\'']//; s/[\\\"'\\'']$//' | tr -d '\\\\\\000-\\037' | sed 's/\"/\\\\\"/g'); "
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
	const out = await process.RunAsync(spec);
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

// [reason, { before, after }] as base64 (null when the file is absent).
F.read = async function read(process, runId, rel) {
	if (!RUN_ID.test(runId) || !F.validRel(rel)) return ["invalid path", undefined];
	const [err, out] = await run(process, "read", { RUN_ID: runId, REL: rel });
	if (err) return [err, undefined];
	const value = json(out);
	return value && typeof value === "object" ? [undefined, value] : ["unreadable file", undefined];
};

F.restore = async function restore(process, runId, rel) {
	if (!RUN_ID.test(runId) || !F.validRel(rel)) return "invalid path";
	const [err] = await run(process, "restore", { RUN_ID: runId, REL: rel });
	return err;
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
	return "failed";
};

module.exports = F;
