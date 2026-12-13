// Writes what the user approved: <config>/skills/<id>/SKILL.md and the managed block of <config>/AGENTS.md (or of
// <project root>/AGENTS.md for a project's memories), where
// <config> is the OpenCode config folder (%USERPROFILE%\.config\opencode on Windows, as Bots derives it;
// ${XDG_CONFIG_HOME:-$HOME/.config}/opencode on Linux). The folder is resolved inside the script from the
// environment: no path is ever written in this code. Contents travel as base64 over stdin and the skill id in the
// environment, never interpolated into a script (the pattern of bots/agentfile.js). Every path is checked against its
// base, reparse points/symlinks are refused, and nothing is created when the config folder does not exist yet.

const F = {};

let platform = undefined;

// The host's platform string ("windows", "linux"; others fall back to the probe).
F.setPlatform = function setPlatform(value) {
	if (value === "windows" || value === "linux") {
		platform = value;
	}
};

// Same probe as Bots: PowerShell also exists on many Linux hosts, so it checks $env:OS.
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

const CHECK = "function Check($base, $p) { $root = [IO.Path]::GetFullPath($base) + [IO.Path]::DirectorySeparatorChar; "
	+ "$full = [IO.Path]::GetFullPath($p); "
	+ "if ($full.Length -le $root.Length -or -not $full.StartsWith($root, [StringComparison]::OrdinalIgnoreCase)) { "
	+ "throw ('path outside base: ' + $full) }; return $full }; "
	+ "function NoReparse($p) { if (Test-Path -LiteralPath $p) { if (((Get-Item -Force -LiteralPath $p).Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw ('reparse point: ' + $p) } } }; ";

// Writes through a temporary file next to the target and swaps it in, so a failure never leaves a truncated file
// and the new content never goes through a hardlink into another file.
const SWAP = "function Swap($p, $bytes) { $tmp = $p + '.evolve-tmp'; NoReparse $tmp; "
	+ "if (Test-Path -LiteralPath $tmp) { Remove-Item -Force -LiteralPath $tmp }; "
	+ "[IO.File]::WriteAllBytes($tmp, $bytes); "
	+ "if (Test-Path -LiteralPath $p) { [IO.File]::Replace($tmp, $p, [NullString]::Value) } else { [IO.File]::Move($tmp, $p) } }; ";

const WIN_CONFIG = "$ErrorActionPreference = 'Stop'; "
	+ "if (-not $env:USERPROFILE) { throw 'no config folder' }; "
	+ "$c = Join-Path $env:USERPROFILE '.config\\opencode'; "
	+ "if (-not (Test-Path -LiteralPath $c -PathType Container)) { throw 'no config folder' }; "
	+ CHECK
	+ "NoReparse $c; ";

// Compare exact bytes against the last version Evolve owns before changing a skill.
const WIN_EXPECT = "function ExpectSkill($p) { $old = [Console]::In.ReadLine(); "
	+ "if (-not $old -or [Convert]::ToBase64String([IO.File]::ReadAllBytes($p)) -cne $old) { throw 'skill changed' } }; ";
const POSIX_EXPECT = "expect_skill() { IFS= read -r old; [ -n \"$old\" ] && [ \"$(base64 < \"$1\" | tr -d '\\n')\" = \"$old\" ] || { echo 'skill changed' >&2; exit 1; }; }; ";

const WIN_WRITE_SKILL = WIN_CONFIG + WIN_EXPECT
	+ "if ($env:SKILL_ID -cnotmatch '^evo-[a-z0-9][a-z0-9-]{0,59}$') { throw 'invalid skill id' }; "
	+ "$skills = Check $c (Join-Path $c 'skills'); NoReparse $skills; "
	+ "$dir = Check $skills (Join-Path $skills $env:SKILL_ID); NoReparse $dir; "
	+ "$file = Check $dir (Join-Path $dir 'SKILL.md'); NoReparse $file; "
	+ "if ($env:SKILL_MODE -eq 'create' -and (Test-Path -LiteralPath $file)) { throw 'skill exists' }; "
	+ "if ($env:SKILL_MODE -eq 'patch' -and -not (Test-Path -LiteralPath $file)) { throw 'skill missing' }; "
	+ "if (Test-Path -LiteralPath ($file + '.evolve-off')) { throw 'skill exists' }; "
	+ "if ($env:SKILL_MODE -eq 'patch') { ExpectSkill $file }; "
	+ "New-Item -ItemType Directory -Force -Path $dir | Out-Null; "
	+ "$bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); "
	+ SWAP + "Swap $file $bytes";

// Undo of a skill Evolve created: removes its SKILL.md and then the folder if nothing else is left in it.
const WIN_REMOVE_SKILL = WIN_CONFIG + WIN_EXPECT
	+ "if ($env:SKILL_ID -cnotmatch '^evo-[a-z0-9][a-z0-9-]{0,59}$') { throw 'invalid skill id' }; "
	+ "$skills = Check $c (Join-Path $c 'skills'); NoReparse $skills; "
	+ "$dir = Check $skills (Join-Path $skills $env:SKILL_ID); NoReparse $dir; "
	+ "$file = Check $dir (Join-Path $dir 'SKILL.md'); NoReparse $file; "
	+ "$offFile = Check $dir (Join-Path $dir 'SKILL.md.evolve-off'); NoReparse $offFile; "
	+ "if ($env:SKILL_STATE -eq 'off') { $file = $offFile }; if (Test-Path -LiteralPath $file) { ExpectSkill $file; Remove-Item -Force -LiteralPath $file }; "
	+ "if ((Test-Path -LiteralPath $dir) -and -not (Get-ChildItem -Force -LiteralPath $dir)) { Remove-Item -Force -LiteralPath $dir }";

// Disable/enable of a skill Evolve created: SKILL.md <-> SKILL.md.evolve-off in the same folder, so OpenCode stops
// (or starts again) loading it and nothing the user edited is lost.
const WIN_TOGGLE_SKILL = WIN_CONFIG + WIN_EXPECT
	+ "if ($env:SKILL_ID -cnotmatch '^evo-[a-z0-9][a-z0-9-]{0,59}$') { throw 'invalid skill id' }; "
	+ "$skills = Check $c (Join-Path $c 'skills'); NoReparse $skills; "
	+ "$dir = Check $skills (Join-Path $skills $env:SKILL_ID); NoReparse $dir; "
	+ "$on = Check $dir (Join-Path $dir 'SKILL.md'); NoReparse $on; "
	+ "$off = Check $dir (Join-Path $dir 'SKILL.md.evolve-off'); NoReparse $off; "
	+ "if ($env:SKILL_STATE -eq 'off') { $from = $on; $to = $off } else { $from = $off; $to = $on }; "
	+ "if (-not (Test-Path -LiteralPath $from)) { throw 'skill missing' }; "
	+ "if (Test-Path -LiteralPath $to) { throw 'skill exists' }; "
	+ "ExpectSkill $from; [IO.File]::Move($from, $to)";

// A project folder must not be the home folder, a drive root or the config folder (that AGENTS.md is the global one).
const WIN_PROJECT_GUARD = "function BadProject($d) { $t = $d.TrimEnd('\\', '/'); "
	+ "if ($t.Length -le 3) { return $true }; "
	+ "if ($env:USERPROFILE) { $h = [IO.Path]::GetFullPath($env:USERPROFILE).TrimEnd('\\', '/'); "
	+ "if ($t -ieq $h -or $t -ieq (Join-Path $h '.config\\opencode')) { return $true } }; return $false }; ";

// The AGENTS.md folder: the project root in AGENTS_DIR, else the config folder. $c is the folder; $global says which.
const WIN_AGENTS_BASE = "$ErrorActionPreference = 'Stop'; " + CHECK + WIN_PROJECT_GUARD
	+ "if ($env:AGENTS_DIR) { "
	+ "if (-not [IO.Path]::IsPathRooted($env:AGENTS_DIR)) { throw 'invalid project' }; "
	+ "$c = [IO.Path]::GetFullPath($env:AGENTS_DIR); "
	+ "if (-not (Test-Path -LiteralPath $c -PathType Container)) { throw 'no project folder' }; "
	+ "if (BadProject $c) { throw 'invalid project' }; NoReparse $c; $global = $false "
	+ "} else { "
	+ "if (-not $env:USERPROFILE) { throw 'no config folder' }; "
	+ "$c = Join-Path $env:USERPROFILE '.config\\opencode'; "
	+ "if (-not (Test-Path -LiteralPath $c -PathType Container)) { throw 'no config folder' }; "
	+ "NoReparse $c; $global = $true }; "
	+ "$f = Check $c (Join-Path $c 'AGENTS.md'); NoReparse $f; ";

const WIN_READ_AGENTS = WIN_AGENTS_BASE
	+ "if (Test-Path -LiteralPath $f -PathType Leaf) { [Console]::Out.Write([Convert]::ToBase64String([IO.File]::ReadAllBytes($f))) }";

// stdin: "OLD\t<base64 read before>\nNEW\t<base64 to write>". Refuses when the file changed in between. Only the
// global file gets a backup next to it: in a project it would be one more stray file in the repository. A project
// whose instructions live in CLAUDE.md or CONTEXT.md gets no new AGENTS.md: OpenCode would stop loading those.
const WIN_WRITE_AGENTS = WIN_AGENTS_BASE
	+ "$bak = Check $c (Join-Path $c 'AGENTS.md.evolve-backup'); NoReparse $bak; "
	+ "if (-not $global -and -not (Test-Path -LiteralPath $f) -and ((Test-Path -LiteralPath (Join-Path $c 'CLAUDE.md')) -or (Test-Path -LiteralPath (Join-Path $c 'CONTEXT.md')))) { throw 'project uses CLAUDE.md' }; "
	+ "$old = $null; $new = $null; "
	+ "foreach ($line in ([Console]::In.ReadToEnd() -split \"`n\")) { $p = $line.Trim() -split \"`t\", 2; "
	+ "if ($p[0] -eq 'OLD') { $old = if ($p.Count -eq 2) { $p[1] } else { '' } } elseif ($p[0] -eq 'NEW' -and $p.Count -eq 2) { $new = $p[1] } }; "
	+ "if ($null -eq $old -or -not $new) { throw 'missing payload' }; "
	+ "$cur = ''; if (Test-Path -LiteralPath $f -PathType Leaf) { $cur = [Convert]::ToBase64String([IO.File]::ReadAllBytes($f)) }; "
	// The backup is taken only once the file is known to be the one Evolve read: a refused write keeps the old backup.
	+ "if ($cur -cne $old) { throw 'AGENTS.md changed' }; "
	+ "if ($global -and (Test-Path -LiteralPath $f -PathType Leaf)) { if (Test-Path -LiteralPath $bak) { Remove-Item -Force -LiteralPath $bak }; [IO.File]::Copy($f, $bak) }; "
	+ SWAP + "Swap $f ([Convert]::FromBase64String($new))";

// The project root of a session folder: the nearest folder up with a .git (as OpenCode finds a project), else the
// folder itself. Prints nothing when there is no usable root (missing folder, home, drive root, config folder).
const WIN_PROJECT_ROOT = "$ErrorActionPreference = 'Stop'; " + WIN_PROJECT_GUARD
	+ "if (-not $env:START_DIR -or -not [IO.Path]::IsPathRooted($env:START_DIR)) { exit 0 }; "
	+ "$d = [IO.Path]::GetFullPath($env:START_DIR); "
	+ "if (-not (Test-Path -LiteralPath $d -PathType Container)) { exit 0 }; "
	+ "$p = $d; while ($p) { if (Test-Path -LiteralPath (Join-Path $p '.git')) { break }; $p = [IO.Path]::GetDirectoryName($p) }; "
	+ "if (-not $p) { $p = $d }; $p = $p.TrimEnd('\\', '/'); "
	+ "if (BadProject $p) { exit 0 }; [Console]::Out.Write($p)";

const POSIX_CONFIG = "set -eu; "
	+ "c=\"${XDG_CONFIG_HOME:-$HOME/.config}/opencode\"; "
	+ "[ -d \"$c\" ] || { echo 'no config folder' >&2; exit 1; }; "
	+ "[ -L \"$c\" ] && { echo 'reparse point' >&2; exit 1; }; ";

const POSIX_WRITE_SKILL = POSIX_CONFIG + POSIX_EXPECT
	+ "case \"$SKILL_ID\" in evo-*) : ;; *) echo 'invalid skill id' >&2; exit 1 ;; esac; "
	+ "case \"$SKILL_ID\" in *[!a-z0-9-]*|evo--*|evo-) echo 'invalid skill id' >&2; exit 1 ;; esac; "
	+ "s=$c/skills; d=$s/$SKILL_ID; f=$d/SKILL.md; "
	+ "for p in \"$s\" \"$d\" \"$f\"; do [ -L \"$p\" ] && { echo 'reparse point' >&2; exit 1; }; done; "
	+ "if [ \"$SKILL_MODE\" = create ] && [ -e \"$f\" ]; then echo 'skill exists' >&2; exit 1; fi; "
	+ "if [ \"$SKILL_MODE\" = patch ] && [ ! -e \"$f\" ]; then echo 'skill missing' >&2; exit 1; fi; "
	+ "if [ -e \"$f.evolve-off\" ] || [ -L \"$f.evolve-off\" ]; then echo 'skill exists' >&2; exit 1; fi; "
	+ "if [ \"$SKILL_MODE\" = patch ]; then expect_skill \"$f\"; fi; "
	+ "mkdir -p \"$d\"; "
	+ "IFS= read -r b64 || [ -n \"$b64\" ]; "
	+ "t=$f.evolve-tmp; rm -f \"$t\"; printf '%s' \"$b64\" | base64 -d > \"$t\" && mv -f \"$t\" \"$f\"";

const POSIX_REMOVE_SKILL = POSIX_CONFIG + POSIX_EXPECT
	+ "case \"$SKILL_ID\" in evo-*) : ;; *) echo 'invalid skill id' >&2; exit 1 ;; esac; "
	+ "case \"$SKILL_ID\" in *[!a-z0-9-]*|evo--*|evo-) echo 'invalid skill id' >&2; exit 1 ;; esac; "
	+ "s=$c/skills; d=$s/$SKILL_ID; f=$d/SKILL.md; "
	+ "for p in \"$s\" \"$d\" \"$f\"; do [ -L \"$p\" ] && { echo 'reparse point' >&2; exit 1; }; done; "
	+ "[ -L \"$f.evolve-off\" ] && { echo 'reparse point' >&2; exit 1; }; "
	+ "if [ \"$SKILL_STATE\" = off ]; then f=$f.evolve-off; fi; if [ -e \"$f\" ]; then expect_skill \"$f\"; rm -f \"$f\"; fi; rmdir \"$d\" 2>/dev/null || true";

const POSIX_TOGGLE_SKILL = POSIX_CONFIG + POSIX_EXPECT
	+ "case \"$SKILL_ID\" in evo-*) : ;; *) echo 'invalid skill id' >&2; exit 1 ;; esac; "
	+ "case \"$SKILL_ID\" in *[!a-z0-9-]*|evo--*|evo-) echo 'invalid skill id' >&2; exit 1 ;; esac; "
	+ "s=$c/skills; d=$s/$SKILL_ID; on=$d/SKILL.md; off=$d/SKILL.md.evolve-off; "
	+ "for p in \"$s\" \"$d\" \"$on\" \"$off\"; do [ -L \"$p\" ] && { echo 'reparse point' >&2; exit 1; }; done; "
	+ "if [ \"$SKILL_STATE\" = off ]; then from=$on; to=$off; else from=$off; to=$on; fi; "
	+ "[ -e \"$from\" ] || { echo 'skill missing' >&2; exit 1; }; "
	+ "[ -e \"$to\" ] && { echo 'skill exists' >&2; exit 1; }; "
	+ "expect_skill \"$from\"; mv \"$from\" \"$to\"";

const POSIX_PROJECT_GUARD = "bad_project() { case \"$1\" in /|\"$HOME\"|\"$HOME/\"|\"${XDG_CONFIG_HOME:-$HOME/.config}/opencode\") return 0 ;; esac; return 1; }; ";

const POSIX_AGENTS_BASE = "set -eu; " + POSIX_PROJECT_GUARD
	+ "if [ -n \"${AGENTS_DIR:-}\" ]; then "
	+ "case \"$AGENTS_DIR\" in /*) : ;; *) echo 'invalid project' >&2; exit 1 ;; esac; "
	+ "c=${AGENTS_DIR%/}; [ -d \"$c\" ] || { echo 'no project folder' >&2; exit 1; }; "
	+ "bad_project \"$c\" && { echo 'invalid project' >&2; exit 1; }; global=0; "
	+ "else c=\"${XDG_CONFIG_HOME:-$HOME/.config}/opencode\"; [ -d \"$c\" ] || { echo 'no config folder' >&2; exit 1; }; global=1; fi; "
	+ "[ -L \"$c\" ] && { echo 'reparse point' >&2; exit 1; }; ";

const POSIX_READ_AGENTS = POSIX_AGENTS_BASE
	+ "f=$c/AGENTS.md; [ -L \"$f\" ] && { echo 'reparse point' >&2; exit 1; }; "
	+ "if [ -f \"$f\" ]; then base64 < \"$f\" | tr -d '\\n'; fi";

const POSIX_WRITE_AGENTS = POSIX_AGENTS_BASE
	+ "f=$c/AGENTS.md; bak=$c/AGENTS.md.evolve-backup; "
	+ "for p in \"$f\" \"$bak\"; do [ -L \"$p\" ] && { echo 'reparse point' >&2; exit 1; }; done; "
	+ "if [ \"$global\" -eq 0 ] && [ ! -e \"$f\" ] && { [ -e \"$c/CLAUDE.md\" ] || [ -e \"$c/CONTEXT.md\" ]; }; then echo 'project uses CLAUDE.md' >&2; exit 1; fi; "
	+ "old=; new=; seen=0; tab=$(printf '\\t'); "
	+ "while IFS=\"$tab\" read -r kind data || [ -n \"$kind\" ]; do case \"$kind\" in OLD) old=$data; seen=1 ;; NEW) new=$data ;; esac; done; "
	+ "[ \"$seen\" -eq 1 ] && [ -n \"$new\" ] || { echo 'missing payload' >&2; exit 1; }; "
	+ "cur=; if [ -f \"$f\" ]; then cur=$(base64 < \"$f\" | tr -d '\\n'); fi; "
	+ "[ \"$cur\" = \"$old\" ] || { echo 'AGENTS.md changed' >&2; exit 1; }; "
	+ "if [ -f \"$f\" ] && [ \"$global\" -eq 1 ]; then rm -f \"$bak\"; cp \"$f\" \"$bak\" || exit 1; fi; "
	+ "t=$f.evolve-tmp; rm -f \"$t\"; printf '%s' \"$new\" | base64 -d > \"$t\" && mv -f \"$t\" \"$f\"";

const POSIX_PROJECT_ROOT = "set -eu; " + POSIX_PROJECT_GUARD
	+ "case \"${START_DIR:-}\" in /*) : ;; *) exit 0 ;; esac; "
	+ "d=${START_DIR%/}; [ -n \"$d\" ] || d=/; [ -d \"$d\" ] || exit 0; "
	+ "p=$d; while :; do [ -e \"$p/.git\" ] && break; [ \"$p\" = / ] && { p=$d; break; }; p=$(dirname \"$p\"); done; "
	+ "bad_project \"$p\" && exit 0; printf '%s' \"$p\"";

// Returns [reason, stdout]; reason is undefined on success.
async function run(process, scripts, env, stdin) {
	const isWindows = (await detectPlatform(process)) === "windows";
	const spec = isWindows
		? {
				program: "powershell",
				args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", scripts.windows],
				env,
				timeout: 30,
			}
		: { program: "sh", args: ["-c", scripts.posix], env, timeout: 30 };
	if (stdin !== undefined) {
		spec.stdin = stdin;
	}
	const out = await process.RunAsync(spec);
	if (out.ok) {
		return [undefined, typeof out.stdout === "string" ? out.stdout : ""];
	}
	let reason = out.error;
	if (reason === undefined || reason === null || reason === "") {
		reason = String(out.stderr ?? "").slice(0, 300);
	}
	return [reason === "" ? "process failed" : reason, ""];
}

// Known failures, as keys the UI translates: "exists", "missing", "noConfig"; anything else is "failed".
F.classify = function classify(reason) {
	const text = String(reason ?? "");
	if (text.includes("skill changed")) return "conflict";
	if (text.includes("skill exists")) return "exists";
	if (text.includes("skill missing")) return "missing";
	if (text.includes("no config folder")) return "noConfig";
	if (text.includes("AGENTS.md changed")) return "changed";
	if (text.includes("project uses CLAUDE.md")) return "claude";
	if (text.includes("no project folder") || text.includes("invalid project")) return "noProject";
	return "failed";
};

// The project root for a session folder ("" when there is none: Evolve then keeps everything global).
F.projectRoot = async function projectRoot(process, directory) {
	if (typeof directory !== "string" || directory === "") {
		return "";
	}
	const [err, out] = await run(process, { windows: WIN_PROJECT_ROOT, posix: POSIX_PROJECT_ROOT }, { START_DIR: directory });
	return err ? "" : String(out ?? "").trim();
};

// mode: "create" refuses an existing SKILL.md (never overwrite a user or system skill); "patch" needs one.
F.writeSkill = async function writeSkill(process, id, base64Content, mode, expected) {
	if (typeof id !== "string" || !/^evo-[a-z0-9][a-z0-9-]{0,59}$/.test(id)) {
		return "invalid skill id";
	}
	const [err] = await run(
		process,
		{ windows: WIN_WRITE_SKILL, posix: POSIX_WRITE_SKILL },
		{ SKILL_ID: id, SKILL_MODE: mode === "patch" ? "patch" : "create" },
		mode === "patch" ? (expected || "") + "\n" + base64Content : base64Content,
	);
	return err;
};

// on: false renames SKILL.md away (OpenCode no longer loads it); true puts it back.
F.toggleSkill = async function toggleSkill(process, id, on, expected) {
	if (typeof id !== "string" || !/^evo-[a-z0-9][a-z0-9-]{0,59}$/.test(id)) {
		return "invalid skill id";
	}
	const [err] = await run(process, { windows: WIN_TOGGLE_SKILL, posix: POSIX_TOGGLE_SKILL }, { SKILL_ID: id, SKILL_STATE: on ? "on" : "off" }, (expected || "") + "\n");
	return err;
};

F.removeSkill = async function removeSkill(process, id, expected, disabled) {
	if (typeof id !== "string" || !/^evo-[a-z0-9][a-z0-9-]{0,59}$/.test(id)) {
		return "invalid skill id";
	}
	const [err] = await run(process, { windows: WIN_REMOVE_SKILL, posix: POSIX_REMOVE_SKILL }, { SKILL_ID: id, SKILL_STATE: disabled ? "off" : "on" }, (expected || "") + "\n");
	return err;
};

// project: a root from F.projectRoot for that project's AGENTS.md; omitted for the global one.
function agentsEnv(project) {
	return typeof project === "string" && project !== "" ? { AGENTS_DIR: project } : {};
}

// Returns [reason, base64 of the current AGENTS.md ("" when there is none)].
F.readAgents = async function readAgents(process, project) {
	const [err, out] = await run(process, { windows: WIN_READ_AGENTS, posix: POSIX_READ_AGENTS }, agentsEnv(project));
	return [err, String(out ?? "").replace(/\s+/g, "")];
};

F.writeAgents = async function writeAgents(process, oldBase64, newBase64, project) {
	const [err] = await run(
		process,
		{ windows: WIN_WRITE_AGENTS, posix: POSIX_WRITE_AGENTS },
		agentsEnv(project),
		"OLD\t" + oldBase64 + "\nNEW\t" + newBase64 + "\n",
	);
	return err;
};

module.exports = F;
