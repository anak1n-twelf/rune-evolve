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

![You correct the agent in a chat, Evolve reviews it in the background, and the release-notes skill gains one rule, shown with its diff](docs/images/demo.gif)

<p align="center"><sub>A real review in a demo project, with the waiting sped up.</sub></p>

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

**Ctrl+Alt+E** opens it. At the top, a level that grows with every lesson and every later chat that uses one, with your
skills around it. Below, each lesson says what the agent will now do differently and how many chats have opened it. Press
one for the summary, a diff per file, **Undo**, and any edit that was refused, marked **Not applied**. If an automatic
review fails, the panel says why and offers to try again.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/images/panel-light.png">
    <img src="docs/images/panel-dark.png" width="520" alt="The Evolve panel: level 3, a map of eight skills, and the newest lesson at the top of the list">
  </picture>
</p>

<p align="center"><img src="docs/images/diff.png" width="620" alt="An opened lesson, with its summary and the line added to the skill"></p>

The **Skills** tab shows how many lessons each skill holds and how many chats opened it since. Its lock keeps a skill as
it is.

<p align="center"><img src="docs/images/skills.png" width="620" alt="The Skills tab: each skill with its lessons, the chats that opened it and a lock"></p>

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

```sh
opencode plugin add github:anak1n-twelf/rune-evolve#main
```

### Requirements

- **Windows or Linux.**
- **OpenCode Rune** with JavaScript plugins (contract 1.22 or later).
- The OpenCode config folder must exist (`%USERPROFILE%\.config\opencode` on Windows,
  `${XDG_CONFIG_HOME:-$HOME/.config}/opencode` on Linux); Evolve does not create it. Skills live in its `skills` folder.

With `#main`, OpenCode Desktop checks for updates at startup and every 24 hours, installs them and reloads the plugin.
On first start, confirm Evolve when OpenCode Desktop asks for its capabilities. Open **Settings › Evolve** to choose the
review model or turn automatic review off; lock a skill from its card or from the panel's **Skills** tab.

Remove the package with `opencode plugin remove github:anak1n-twelf/rune-evolve#main`. Your skills stay in their folder.
The reviewer agent `<config>/agents/evolve.md`, the saved copies and undo backups under `<data>/runs/`, the archived
skills under `<data>/archive/`, and Evolve's settings and change ledger in Rune's plugin store all stay too; see
[PRIVACY](evolve/PRIVACY.md) to remove them.

**Coming from the zip or a manual copy?** Remove `%APPDATA%\rune-opencode\plugins\evolve` before installing the
package. If both are present, OpenCode loads the local copy without any error, and the package and its updates
are not used until that copy is removed.

### Manual install (zip)

1. Download `evolve-*.zip` from the [latest release](https://github.com/anak1n-twelf/rune-evolve/releases/latest)
   and extract the `evolve` folder to the Rune plugins folder. On Windows that is
   `%APPDATA%\rune-opencode\plugins\evolve`.
2. In Rune, open **Settings › Extensions › Plugins**, press **Reload** and accept the one-time **Enable plugin**
   prompt.
3. Open **Settings › Evolve** to choose the review model or turn automatic review off. Lock a skill from its card or from the panel's **Skills** tab.

The full guide is in [`evolve/README.md`](evolve/README.md).

## Install with an agent

Copy this prompt into OpenCode (or any agent with shell access) on the Windows machine. GitHub adds a copy button
to the block.

```text
Install the Evolve plugin for OpenCode Rune on this Windows machine.

1. Check for an older manual copy at %APPDATA%\rune-opencode\plugins\evolve. If it is a junction or reparse point,
   stop and tell me: it is a development checkout. If it is a normal folder, stop and ask me before removing it; while both exist,
   OpenCode loads that folder instead of the package.
2. Run: opencode plugin add github:anak1n-twelf/rune-evolve#main
   If opencode is not on PATH, use the opencode CLI shipped with OpenCode Rune.
3. Do not edit other plugins or other entries in opencode.json, and do not change anything under
   %USERPROFILE%\.config\opencode (skills, agents, AGENTS.md); Evolve writes its own reviewer agent file there.
4. Do not start, restart or reconfigure Rune. Report the installed version and tell me to confirm Evolve when
   OpenCode Desktop asks for its capabilities, and to reload it in Settings > Extensions > Plugins or restart Rune
   if it does not appear. Also tell me that Evolve edits my skills automatically (with Undo) unless I turn automatic
   review off in Settings > Evolve.

If anything fails, stop and show me the error.
```

The agent needs network access; no admin rights and no keys are involved. Your skills, the agent file and Evolve's
state stay outside the package. Installing changes neither your `AGENTS.md` nor your skills.

## Updating

With `#main`, OpenCode Desktop checks for updates at startup and every 24 hours, installs them and reloads the plugin.
Without `#main`, run `opencode plugin update`.

Updates keep everything: your skills and `<config>/agents/evolve.md` live under `~/.config/opencode`, the saved copies,
undo backups and archived skills under `<data>` (`%USERPROFILE%\.local\share\opencode\evolve` on Windows,
`${XDG_DATA_HOME:-$HOME/.local/share}/opencode/evolve` on Linux), and Evolve's settings and change ledger in Rune's
plugin store. All of it is outside the package folder, which changes on each update. What 0.x wrote (its `AGENTS.md`
block and `evo-*` skills) stays where it is.

## Repository layout

| Path | What it is |
| --- | --- |
| `evolve/` | The plugin: `plugin.toml`, `app.js`, `init.js`, `panel.js`, `core.js`, `files.js`, locales, tests, README (EN/ES), PRIVACY, CHANGELOG |
| `evolve/app.js` | The app half: one owner of the state, reviews, the curator and undo for every window |
| `evolve/init.js` | The window half: events, the composer pill, the commands and Settings |
| `evolve/panel.js` | What the side panel draws |
| `evolve/core.js` | Pure logic: when to review, prompts, change checks, diffs and state |
| `evolve/files.js` | The PowerShell and `sh` scripts for copies, undo, archive and the agent file |
| `evolve/locales/` | English and Spanish strings |
| `evolve/test/` | Node tests (`node --test "test/*.test.js"` from `evolve/`) |
| `docs/images/` | The clip and the screenshots of this page |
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
