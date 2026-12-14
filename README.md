<div align="center">

# Evolve for OpenCode Rune

**A silent reviewer that proposes memories and skills from your sessions, and saves nothing until you approve it.**

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/anak1n-twelf/rune-evolve?label=release)](https://github.com/anak1n-twelf/rune-evolve/releases/latest)
[![OpenCode Rune](https://img.shields.io/badge/OpenCode%20Rune-JS%20contract%201.15-6f42c1)](https://github.com/anomalyco/opencode-rune)
[![Platform](https://img.shields.io/badge/platform-Windows%20%C2%B7%20Linux-2ea44f)](#requirements)

**English** · **[Español](README.es.md)**

[Feature tour](#feature-tour) · [Install](#install) · [Install with an agent](#install-with-an-agent) ·
[Updating](#updating) · [Repository](#repository-layout) · [Docs](#project-docs)

</div>

![Evolve for OpenCode Rune](evolve/docs/images/hero.png)

Evolve gives OpenCode Rune a self-improvement loop for agents. After a session, it forks the conversation into a
silent reviewer that looks for what is worth keeping: standing rules you stated, errors that were solved and tasks
you repeat. What it finds comes back as proposals in a pill above the composer and a side panel. You approve what should be
saved, to an `AGENTS.md` block or to an `evo-*` skill, and you can undo it afterwards.

- **Nothing is saved without you** by default. Every memory and skill waits for approval, and every saved item has
  an Undo.
- **Memories need your own words.** A memory is only proposed with a verbatim quote of a standing rule you stated.
- **Errors you solved are remembered.** A failed tool call that was fixed later in the session becomes a lesson.
- **You choose what a review costs.** The reviewer runs on an analysis model you pick, free models first.

## Feature tour

### The side panel

![The Evolve side panel: metrics, a pending proposal with its scope, and what was just learned](evolve/docs/images/side-panel.png)

A pill above the composer shows Evolve at a glance: a muted number with the memories the session reads, the count of
news when there is something to see, **Evolving…** while a review runs and **Evolved +N** for a few seconds when
something was learned. Clicking it, the graduation cap in the session header, the side panel's **+** menu or
**Ctrl+Alt+E** opens the side panel: pending proposals, what was just learned (with Undo), this project's memories
and your skills. Hover a skill to see what it does; the trash button deletes a memory or a skill, with a second press
to confirm.

### Your words become rules

A review starts by itself when you state a rule ("never…", "always…", "from now on…") or correct the agent ("no,
here it's pnpm test"), even in a chat with no tool calls. A correction is saved as a reusable rule with your quote and
marked **From your correction**. In the default mode Evolve asks first; with **Memories automatic** your rules and
corrections are saved at once, with Undo.

### Works with Bots

Messages from other bots, their replies, routines and calls never count as your words, and a bot's hidden
`<!-- remember -->` notes are never evidence. In a bot's session the bot keeps what is personal (your name, your
tastes); Evolve only proposes working rules for every agent, and marks a proposal the bot already remembers.

### How a review works

![The approval popover with a pending proposal](evolve/docs/images/popover.png)

Run **Evolve: review current session** from the command palette, or turn on automatic review in Settings (a session
is reviewed when it goes idle after a number of tool calls you choose, 15 by default, or after you state a rule). Evolve then:

1. **Forks** the session into an archived reviewer on the `plan` agent and sends it a self-contained prompt: no
   tools, no skills, no file reads.
2. The reviewer answers one JSON block with facts you stated (each with a verbatim quote of you) and at most one
   `evo-*` skill to create or improve.
3. Evolve **validates** the answer: secrets, formats, trigger, sections, sizes and evidence that you really said
   it. Anything invalid is dropped silently.
4. The valid items become **proposals** in the graduation-cap chip of the session header. Open **Details** to see
   the complete skill, your own words or the observed tool result, then **Approve** or discard.

### Memories, with a quote

A memory needs a quote where you state a standing rule ("always", "never", "from now on", "next time",
"remember", "I prefer"). A one-off request or an inference from tone or topic is never saved. Approved memories go
into a managed `<!-- evolve:memory -->` block of `AGENTS.md`; the rest of the file is untouched.

### Lessons from solved errors

The reviewer looks for tool calls that failed or got stuck and were solved later in the same session. It saves what
fails and what works instead; both the failure and a later successful result must be quoted. Lessons are written to
the same block as "Pitfall" lines, so the agent goes straight to the fix next time.

### Skills for repeated work

A new skill needs a pattern id for its kind of task and is only offered once the same pattern shows up in a second
session (1 to 4 sessions, 2 by default); one-day tasks never become skills. Skills are written to
`skills/<id>/SKILL.md` in the OpenCode config folder, and only with `evo-*` ids. Settings lists them with their
last use, and one that went unused for 30 days (14, 30, 60 or 90 days) can be disabled or kept.

### Per project or global

The reviewer tags each item as `project` (a path, port, command, script, API or convention of this repository) or
`global` (only what would hold in an unrelated repository too: your language, writing style, this machine, its
shell and tools). Project items go to a block in `<project root>/AGENTS.md`, global ones to the global
`AGENTS.md`. A tag next to each item lets you switch it before approving. Evolve never creates an `AGENTS.md` in a
project that keeps its instructions in `CLAUDE.md` or `CONTEXT.md`.

### Approval modes and Undo

Settings › Evolve › Approval has three modes: **Ask every time** (the default), **Memories automatic, skills
ask**, and **Everything automatic**. What is saved on its own shows under **Learned** in the chip, with an
**Undo** button that puts back what was there before, or deletes a skill Evolve created.

### Restated rules are reinforced

Known items are not proposed again, with one exception. A rule you restate in your own words is reinforced: it is
saved at once, even in Ask mode (with Undo), moved back to the top of the `AGENTS.md` block and counted.

### Rejections are remembered for 30 days

![Settings › Evolve: memories by project, learned so far, rejected recently and skill maintenance](evolve/docs/images/settings-learned.png)

Discarding a proposal, or undoing a new memory or lesson, is remembered for 30 days: its kind, topic, text or
skill pattern and a short description, never your quotes or a skill body. The reviewer is told not to propose it
again, and Evolve drops a memory or lesson with the same text in the same destination. **Rejected recently** in
Settings shows how many there are, and **Forget rejections** clears that list and nothing else.

### What a review costs

![Settings › Evolve: the feature switches and the analysis model](evolve/docs/images/settings-features.png)

Without a choice, the reviewer fork would run on the session's own model, which may be a paid plan. Settings ›
Evolve › **Analysis model** picks the model it runs on (free models are listed first), with **Fallback 1** and
**Fallback 2** behind it. If a chosen model disappears from the catalog or the server refuses it, Evolve tries the
next one, then any free model in the catalog, and only as a last resort the session's own model, so a review is
never skipped. Choosing **Session model** uses it on purpose. Automatic reviews are braked: after a session's
first automatic review, the next one needs at least 50 more tool calls. Manual reviews always run.

**The review sends the conversation to the provider of the analysis model.** See [PRIVACY](evolve/PRIVACY.md).

### Twelve feature switches

Settings › Evolve › **Features** turns each part on or off: automatic review, memories, lessons, skills, memories
by project, reinforcement of restated rules, the rejected-recently guard, loss warnings, skill maintenance, the
header chip, the composer pill and the side menu. All start on except automatic review. Turning one off only stops new proposals, warnings or panels; nothing stored
is deleted.

### Safety

- **Secret filter.** Memories, lessons, skills and quotes that look like credentials are dropped before anything
  is saved.
- **Evidence checks.** Quotes and their order are verified against the last 100 messages of the session.
- **Managed block, with a backup.** Only the `<!-- evolve:memory -->` block of `AGENTS.md` changes. The global
  file gets a backup next to it, and a write is refused if the file changed since Evolve read it.
- **`evo-*` ids only.** A skill Evolve did not create is never overwritten.

Details are in [SECURITY](SECURITY.md).

## Install

### Requirements

- **Windows or Linux.**
- **OpenCode Rune** with JavaScript plugins (contract 1.15 or later).
- The OpenCode config folder must exist (`%USERPROFILE%\.config\opencode` on Windows,
  `${XDG_CONFIG_HOME:-$HOME/.config}/opencode` on Linux); Evolve does not create it.

### Steps

1. Download `evolve-*.zip` from the [latest release](https://github.com/anak1n-twelf/rune-evolve/releases/latest)
   and extract the `evolve` folder to the Rune plugins folder. On Windows that is
   `%APPDATA%\rune-opencode\plugins\evolve`.
2. In Rune, open **Settings › Extensions › Plugins**, press **Reload** and accept the one-time **Enable plugin**
   prompt.
3. Open **Settings › Evolve** and choose the analysis model and its fallbacks.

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
   to choose the analysis model in Settings > Evolve.

If anything fails, stop and show me the error. Do not delete anything outside the target and the backup folder.
```

The agent needs PowerShell and network access; no admin rights. No keys are involved. Your memories and settings
stay in Rune's own store, and your `AGENTS.md` and skills stay as they are.

## Updating

Rune updates the app, not its plugins. Install a new release by replacing the `evolve` folder and reloading
(**Settings › Extensions › Plugins › Evolve › Reload**). Evolve's state is kept in Rune's plugin store, outside the
folder. The managed `AGENTS.md` blocks and the `evo-*` skills are files, so an update does not touch them.

## Repository layout

| Path | What it is |
| --- | --- |
| `evolve/` | The plugin: `plugin.toml`, `init.js`, `model.js`, `files.js`, locales, tests, screenshots, README (EN/ES), PRIVACY, CHANGELOG |
| `evolve/init.js` | Reviews, events, the header chip, the composer pill, the side panel, the popover and Settings |
| `evolve/model.js` | Pure logic: parsing, validation, rendering and state |
| `evolve/files.js` | The guarded PowerShell and `sh` writers for skills and `AGENTS.md` |
| `evolve/locales/` | English and Spanish strings |
| `evolve/test/` | Node tests (`node --test "test/*.test.js"` from `evolve/`) |
| `evolve/docs/images/` | Screenshots used in the READMEs |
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
