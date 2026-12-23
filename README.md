<div align="center">

# Evolve for OpenCode Rune

**Your agent improves its own skills after real work, with a diff and an Undo for every change.**

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/anak1n-twelf/rune-evolve?label=release)](https://github.com/anak1n-twelf/rune-evolve/releases/latest)
[![OpenCode Rune](https://img.shields.io/badge/OpenCode%20Rune-JS%20contract%201.22-6f42c1)](https://github.com/anomalyco/opencode-rune)
[![Platform](https://img.shields.io/badge/platform-Windows%20%C2%B7%20Linux-2ea44f)](#requirements)

**English** · **[Español](README.es.md)**

[Feature tour](#feature-tour) · [Install](#install) · [Install with an agent](#install-with-an-agent) ·
[Updating](#updating) · [Repository](#repository-layout) · [Docs](#project-docs)

</div>

When a session fixed a failure or got corrected by you, Evolve reads what happened and updates the skills in your OpenCode
skills folder. Next time, the agent loads that skill and starts from what it learned. The idea follows
[Hermes Agent](https://github.com/NousResearch/hermes-agent)'s background skill review.

> **Evolve 1.0 works differently from 0.x.** It edits skills **without asking first**: automatic review is on by
> default, and every change can be undone from the panel. It no longer saves memories or touches `AGENTS.md`. To review only
> when you ask, turn automatic review off in **Settings › Evolve**. See [Upgrading from 0.x](evolve/README.md#upgrading-from-0x).

- **Only on evidence.** A session is reviewed when you corrected the agent, or when a command failed and the session found
  what works. At most once an hour per session, and saving nothing is the normal outcome.
- **Fenced in.** The reviewer runs on its own agent, which OpenCode limits to reading and editing the skills folder: no
  shell, no web, no project files.
- **Every change is checked and reversible.** You see the diff of each file, with **Undo**. Lock any skill you want left alone.
- **A tidy library.** A weekly curator merges overlapping skills and archives unused ones; **Restore** brings them back.

## Feature tour

### Reviews

When a turn ends and there is something to learn, Evolve forks the session into an archived side session. The reviewer
prefers to patch the skill that was used, then an existing one, and only then creates a new one (one at most per
review). A toast says which skills improved.

### The panel

**Ctrl+Alt+E** opens it. **What your agent learned** lists each review with one line on what the agent will now do
differently. **Details** shows the summary, a diff per file, **Undo**, and any edit that was refused, marked **Not applied**.

### The curator

Once a week, or with **Curate now**, it merges overlapping skills into broader ones and archives skills unused for 60 days.
By default it only archives skills Evolve created, never yours.

### Safety

Evolve compares every changed file with a copy taken before the review and puts back deletions, non-Markdown files,
oversized files, lines that look like keys, lines that try to override instructions, reviews over 40 added lines and any
change to a locked skill. Details are in [SECURITY](SECURITY.md).

### What a review costs

The review runs on the session's own model unless you pick a **Review model** in Settings › Evolve, and it uses that
model's quota. **It sends the conversation to that model's provider.** See [PRIVACY](evolve/PRIVACY.md).

## Install

### Requirements

- **Windows or Linux.**
- **OpenCode Rune** with JavaScript plugins (contract 1.22 or later).
- The OpenCode config folder must exist (`%USERPROFILE%\.config\opencode` on Windows,
  `${XDG_CONFIG_HOME:-$HOME/.config}/opencode` on Linux); Evolve does not create it.

### Steps

1. Download `evolve-*.zip` from the [latest release](https://github.com/anak1n-twelf/rune-evolve/releases/latest)
   and extract the `evolve` folder to the Rune plugins folder. On Windows that is
   `%APPDATA%\rune-opencode\plugins\evolve`.
2. In Rune, open **Settings › Extensions › Plugins**, press **Reload** and accept the one-time **Enable plugin**
   prompt.
3. Open **Settings › Evolve** to choose the review model or turn automatic review off. Lock a skill from its card under **Details** in the panel.

The full guide is in [`evolve/README.md`](evolve/README.md).

## Install with an agent

Copy this prompt into OpenCode (or any agent with shell access) on the Windows machine. GitHub adds a copy button
to the block.

```text
Install the Evolve plugin for OpenCode Rune on this Windows machine.

Source: https://github.com/anak1n-twelf/rune-evolve (latest release)
Target: %APPDATA%\rune-opencode\plugins\evolve

1. Read the latest release with the GitHub API. Download the asset named evolve-*.zip to a temp folder.
2. Check that the zip contains evolve/plugin.toml and evolve/init.js, and read the version from plugin.toml.
3. If the target exists and is a junction or reparse point, stop and tell me: that is a development checkout and
   I should update it with git pull instead. Do not replace it.
4. If the target exists as a normal folder, copy it to %APPDATA%\rune-opencode\plugin-backups\evolve-<timestamp>
   first.
5. Replace the target with the evolve/ folder from the zip.
6. Do not start, restart or reconfigure Rune.
7. Report the installed version and tell me to reload: Settings > Extensions > Plugins > Evolve > Reload, then
   that Evolve 1.0 edits my skills automatically (with Undo) unless I turn automatic review off in Settings > Evolve.

If anything fails, stop and show me the error. Do not delete anything outside the target and the backup folder.
```

The agent needs PowerShell and network access; no admin rights. No keys are involved. Your settings
stay in Rune's own store, and installing changes neither your `AGENTS.md` nor your skills.

## Updating

Rune updates the app, not its plugins. Install a new release by replacing the `evolve` folder and reloading
(**Settings › Extensions › Plugins › Evolve › Reload**). Evolve's state is kept in Rune's plugin store, outside the
folder. What 0.x wrote (its `AGENTS.md` block and `evo-*` skills) stays where it is.

## Repository layout

| Path | What it is |
| --- | --- |
| `evolve/` | The plugin: `plugin.toml`, `app.js`, `init.js`, `core.js`, `files.js`, locales, tests, README (EN/ES), PRIVACY, CHANGELOG |
| `evolve/app.js` | The app half: one owner of the state, reviews, the curator and undo for every window |
| `evolve/init.js` | The window half: events, the side panel, the composer pill, the commands and Settings |
| `evolve/core.js` | Pure logic: when to review, prompts, change checks, diffs and state |
| `evolve/files.js` | The PowerShell and `sh` scripts for copies, undo, archive and the agent file |
| `evolve/locales/` | English and Spanish strings |
| `evolve/test/` | Node tests (`node --test "test/*.test.js"` from `evolve/`) |
| `.github/` | CI workflows, issue templates and the pull request template |

## Project docs

- [Plugin guide and reference](evolve/README.md) · [README en español](README.es.md)
- [Privacy](evolve/PRIVACY.md): what is stored, where, and what a review sends
- [Changelog](evolve/CHANGELOG.md)
- [Security policy](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [Code of conduct](CODE_OF_CONDUCT.md)

## Development

No build step and no npm install. Run the tests with Node 22 or later, from the plugin folder:

```sh
cd evolve
node --test "test/*.test.js"
```

To try a change in Rune, link the `evolve` folder into the Rune plugins folder and press **Reload** in
Settings › Extensions › Plugins.

## License

[MIT](LICENSE). Evolve is an independent plugin and is not affiliated with the OpenCode project.
