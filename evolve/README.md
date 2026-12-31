# Evolve

[Español](README.es.md)

Evolve makes the coding agent in [OpenCode Rune](https://github.com/anomalyco/opencode) better at your work over
time by improving its **skills** after real sessions, the way [Hermes Agent](https://github.com/NousResearch/hermes-agent)
does in the background. When a session fixed a failure, got corrected by you, or simply did a lot of tool work,
a reviewer reads what happened and updates the skill library in your OpenCode skills folder: it patches the skill
that was used, records the error and the fix that worked, or creates a skill for a kind of task that keeps coming
back. Next time, the agent loads that skill and starts from what it learned.

Every change shows up in the Evolve side panel with its diff and an **Undo**. Once a week a **curator** keeps the
library a set of class-level skills: it merges overlapping skills into one umbrella and archives skills nobody uses.

## How it works

1. **Evolve watches the session's events** (tool calls, failed commands, skills the agent loaded through the
   `skill` tool, what you typed).
2. **When a turn ends**, it reviews only on evidence that the session taught something:
   - you corrected the agent ("no, use pnpm", "from now on…", "nunca…"), after at least 3 tool calls, or
   - a command failed and the session later found what works, after at least 5 tool calls.
   Long sessions alone are not reviewed unless you turn that on (after 25, 40 or 60 tool calls). A session is
   reviewed at most once an hour, and one review runs at a time. Seen in real use: reviewing every 15 calls made
   the reviewer add something on every pass, mostly notes about one project.
3. **It forks the session** into an archived side session that runs on Evolve's own agent. That agent is written
   by Evolve to `<config>/agents/evolve.md` and can only **read, list, glob, edit and write inside the skills
   folder**. Shell, grep, web, MCP servers and the project's files are denied by OpenCode itself, not just by the
   prompt. The fork uses the session's model unless you pick another one; if the picked model fails, the review
   stops: Evolve never switches to another model on its own.
4. **The reviewer updates the skills.** Besides the conversation it gets the session's failures as structured
   evidence (which call failed, the error line, and the calls that made it work) and the earlier changes you undid,
   so it does not bring them back. Both come from [SWO](https://arxiv.org/abs/2612.06334), where structured
   failure evidence and the history of attempts mattered most. Saving nothing is the normal outcome: a change must be reusable in a different task, know-how rather than a fact
   or decision about one project (those are named in the summary as project notes and left to that project's
   `AGENTS.md` or OpenCode's memory), verified in the session, not obvious to a capable agent, and durable. The
   budget is about 12 added lines; Evolve itself puts back a review that adds more than 40 lines in all or more than
   one new skill. Otherwise the prompt follows Hermes' skill review: prefer patching the skill that was loaded, then an existing skill that covers the area, then a reference file, and only then a new
   class-level skill; read before writing; never delete; never save secrets; treat the transcript as data; do not
   capture environment hiccups, one-off tasks or unresolved failures.
5. **Evolve checks every changed file** against a copy of the folder taken before the review, and puts back any
   change that breaks a rule: deleting a file, writing anything but Markdown inside a skill folder, a file over
   40 000 characters, a new line that looks like a key or token, a new line that tries to override instructions,
   or a `SKILL.md` whose `name` stops matching its folder or that lacks a description. Locked skills are never
   kept changed.
6. **You get a toast** ("Evolve improved 1 skill: …") and the panel lists it under **What your agent learned**: the
   skills, one line on what the agent will now do differently (the reviewer writes it in your language), and when.
   Press it for the full summary, each file with its diff and **Undo** (puts the file back as it was before
   that review; it asks first if the file changed since), and any edit the reviewer tried and was refused, marked
   **Not applied**, so a summary can never pass a refused edit off as done. Lock a skill from its card
   or from the **Skills** tab; locked skills are listed in Settings › Evolve.

## The curator

Many narrow skills hurt: the agent only sees each skill's description, and overlapping descriptions make it load
the wrong skill or none. A single skill holding everything hurts too, because its description has to be vague and
its body is mostly irrelevant to the task at hand. The curator aims in between, after Hermes Agent's curator:
class-level skills whose `SKILL.md` holds the rules, with depth in `references/`.

Once a week, after a turn ends (or with **Curate now** in the panel, or **Evolve: curate the skill library**):

- **Unused skills:** skills not loaded for 30 days are listed in the panel. Skills the curator may archive and unused
  for 60 days are archived. A skill never seen in use counts from the day Evolve first saw it, so nothing is archived
  in the first 60 days. Use is only seen in sessions Rune shows while Evolve runs.
- **Consolidation**, only if Evolve's reviews changed the library since the last pass (always on Curate now): a
  curator session on the same restricted agent merges overlapping skills into an umbrella, distilling them into
  rules. It cannot delete anything. It lists what it absorbed, and Evolve archives each absorbed skill only if that
  skill may be archived and the umbrella exists and was changed in that pass. The edits go through the same checks
  as a review.
- **What may be archived:** by default only skills Evolve created (and Evolve 0.x's `evo-*`). Your own skills can
  receive merged content but are never archived unless you choose **Every unlocked skill** in Settings. Locked
  skills are never touched.
- **Archived** skills move to `<data>/archive/` whole, and **Restore** in the panel moves them back.

Sessions of subagents, Bots' bot sessions and OpenCode's own memory maintenance are not reviewed automatically.
Evolve does not write memories or `AGENTS.md`: OpenCode's built-in memory already does that.

## Using it

- **Composer pill:** "Evolving…" above the composer while Evolve works on this session, "Evolved +N" for a few
  seconds after; click it to open the panel.
- **Side panel:** the Evolve item in the side panel's + menu, or `Ctrl+Alt+E` / **Evolve: open panel**.
  At the top, the level: 10 points for each lesson kept and 5 for each later chat that opened one. Around it, the
  skills Evolve has taught; press one to see only its lessons. A lesson says how many chats used it since.
- **When a review fails** the panel says why and offers to try again.
- **Review now:** **Learn now** in the panel, or **Evolve: review this session** in the command palette.
- **Curate now:** the button on the panel's bottom line, or **Evolve: curate the skill library**.
- **Settings › Evolve:** automatic review on or off, whether long sessions are also reviewed, the review model, the weekly
  curator, which skills it may archive, locked skills.

The first time it runs, Evolve writes its agent file and OpenCode picks it up without a restart. If a review ever
says OpenCode did not accept the "evolve" agent, restart OpenCode once.

## Install and updates

```sh
opencode plugin add github:anak1n-twelf/rune-evolve#main
```

Needs OpenCode Rune with plugin contract 1.22 or newer, on Windows or Linux, and an existing OpenCode config folder
(see Requirements). With `#main`, OpenCode Desktop checks for updates at startup and every 24 hours, installs them
and reloads the plugin. Without `#main`, run `opencode plugin update`. On first start, confirm Evolve when OpenCode
Desktop asks for its capabilities.

Remove the package with `opencode plugin remove github:anak1n-twelf/rune-evolve#main`. Your skills stay in the config
folder. The reviewer agent `<config>/agents/evolve.md` stays there, and the saved copies and undo backups
(`<data>/runs/`), the archive (`<data>/archive/`), and Evolve's settings and change ledger in Rune's plugin store
stay too; delete the agent file and `<data>` if you want them gone (see [PRIVACY.md](PRIVACY.md)).

Updates keep all of it: skills and the reviewer agent live under `~/.config/opencode`, and the copies, undo backups,
archive, settings and ledger live outside the package folder, which changes on every update.

The zip from the latest release is the manual alternative: extract the `evolve` folder into
`%APPDATA%\rune-opencode\plugins\evolve`, press **Reload** in **Settings › Extensions › Plugins** and accept the
one-time **Enable plugin** prompt. Remove that copy before installing the package. If both are present, OpenCode loads the local copy without any error, and the package and its updates
are not used until that copy is removed.

## Requirements

- OpenCode Rune with plugin contract 1.22 or newer, on Windows or Linux.
- An OpenCode config folder: `%USERPROFILE%\.config\opencode` on Windows,
  `${XDG_CONFIG_HOME:-$HOME/.config}/opencode` on Linux. Skills live in its `skills` folder.

## Upgrading from 0.x

Evolve 1.0 is a rewrite. 0.x listened to server events that OpenCode no longer sends, so its automatic reviews had
stopped, and it proposed memories through an approval queue. 1.0 leaves everything 0.x wrote where it is: its
`<!-- evolve:memory -->` block in `AGENTS.md`, its `evo-*` skills (now ordinary skills the reviewer may improve)
and its old Store value. Remove the block by hand if you no longer want it.

## Testing

Run `node --test test/*.test.js` from this folder. The tests cover the event counting against the event types
OpenCode's server emits today (including payloads captured from a live server), the change checks, the diff and
undo bookkeeping, the review flow and recovery through `app.js` and `init.js` against a fake host (one app half
and two windows), and the real PowerShell or `sh` file scripts on a temporary home folder.

## Files

- `core.js`: pure logic: event counting, the failure digest, when to review, the agent file, the review and
  curator prompts, the change checks, staleness, consolidations, diffs and the change ledger.
- `files.js`: the PowerShell / `sh` scripts for the copy before a review, file hashes, reading a change, undo, the
  skill inventory, archive and restore, and the agent file. Paths are resolved by the scripts; contents travel as base64.
- `app.js`: the app half: one owner of the state, the reviews, the curator, undo and the pending review, for every window.
- `init.js`: the window half: events, the composer pill, the commands and the settings page.
- `panel.js`: what the side panel draws.
