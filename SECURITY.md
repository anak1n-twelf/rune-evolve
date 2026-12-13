# Security

Evolve is local code. It runs inside OpenCode Rune with the privileges of the user who launched the app.

- **It can write files.** To save an approved item it starts PowerShell (Windows) or `sh` (Linux) with a fixed
  script from `evolve/files.js`. The file contents travel as base64 over stdin and the skill id or folder in
  environment variables; nothing from a session is ever interpolated into a script. On Windows the process is
  started with `-ExecutionPolicy Bypass` for that one command only.
- **It writes in two places only.** The managed `<!-- evolve:memory -->` block of an `AGENTS.md` (the global one
  in the OpenCode config folder, or `<project root>/AGENTS.md` for a project's memories), and
  `skills/evo-*/SKILL.md` under the OpenCode config folder. The rest of `AGENTS.md` is left as it was. Only ids
  that match `evo-` followed by lowercase letters, digits and hyphens are accepted, and a skill Evolve did not
  create is never overwritten.
- **Guarded writes.** Every path is checked against its base folder, symlinks and reparse points are refused, and
  a file is replaced through a temporary file next to it. A write is refused when `AGENTS.md` or a `SKILL.md`
  changed since Evolve read it, so edits you made in the meantime are not lost. The global `AGENTS.md` gets a
  backup (`AGENTS.md.evolve-backup`) before each write, taken only after the file is known to be unchanged.
  Nothing is created when the OpenCode config folder does not exist yet.
- **Projects.** Evolve never creates an `AGENTS.md` in a project that keeps its instructions in `CLAUDE.md` or
  `CONTEXT.md`, and it does not write into your home folder, a drive root or the config folder as if they were a
  project. No backup file is left in a repository.
- **Secrets.** Before anything is queued or saved, memories, lessons, skills and quotes are checked for
  credentials: words such as password, token, API key, secret and private key (whole words, any case), common key
  formats, bare 40-character keys, credentials in URLs and JSON Web Tokens. Session ids and personal home paths
  are refused too. An item that fails the check is dropped.
- **Approval and Undo.** New installations ask before saving anything. Even in the automatic modes, every saved
  item has an **Undo** that puts back what was there before (or deletes a skill Evolve created).
- **The reviewer cannot act.** A review forks the session into an archived reviewer on the `plan` agent and sends
  it a self-contained prompt that forbids tools, skills and file reads. Its answer is only parsed as one JSON
  block; text in it is never run.
- **Evidence checks.** A memory needs a quote that the user really wrote; a lesson needs the failing result and a
  later success; both are verified against the last 100 messages before they are offered. This does not prove that
  a fix works, so read **Details** before you approve.

Review the source before you install it.

## Reporting a vulnerability

Report vulnerabilities privately with a GitHub Security Advisory on this repository. Please do not file a public
issue for a problem that is still unfixed. We will acknowledge a report within 7 days.

Include the plugin version, the Rune version and a minimal way to reproduce the issue. Never include session
transcripts, memory text from your own store or personal paths.
