# Security

Evolve is local code. It runs inside OpenCode Rune with the privileges of the user who launched the app.

- **It changes skills without asking first.** Automatic review is on by default. Every kept change is listed in the panel
  with its diff and **Undo**. Turn automatic review off in Settings › Evolve, or lock a skill from its card in the panel.
- **The reviewer is limited by OpenCode, not only by its prompt.** It runs on an agent Evolve writes to
  `<config>/agents/evolve.md`, which may only read, list, glob, edit and write inside the skills folder. Shell, web, MCP
  servers and project files are denied. If the session cannot be switched to that agent, the review stops.
- **Every change is checked.** Files are compared with a copy taken before the review. Deletions, non-Markdown files, files
  over 40 000 characters, new lines that look like credentials or that try to override instructions, a broken `SKILL.md`,
  edits to locked skills, more than 40 added lines or more than one new skill are put back. These are pattern checks: they
  reduce the risk that a hostile transcript plants a bad skill, but do not remove it, so read the diffs.
- **Where it writes.** `<config>/skills/`, `<config>/agents/evolve.md`, and its own data folder for copies and archived skills
  (see [PRIVACY](evolve/PRIVACY.md)). It does not write `AGENTS.md` or project files.
- **File scripts.** `evolve/files.js` starts PowerShell (Windows) or `sh` (Linux) with fixed scripts; contents travel as
  base64 and are never interpolated into a script.
- **Archiving.** The curator cannot delete. It moves whole skills to the archive, by default only those Evolve created.

Review the source before you install it.

## Reporting a vulnerability

Report vulnerabilities privately with a GitHub Security Advisory on this repository. Please do not file a public
issue for a problem that is still unfixed. We will acknowledge a report within 7 days.

Include the plugin version, the Rune version and a minimal way to reproduce the issue. Never include session
transcripts, skill text you want to keep private or personal paths.
