# Privacy

Evolve runs on your computer and has no server of its own. It sends no analytics and no telemetry, and it makes no
network request of its own: everything goes through the OpenCode server that Rune is connected to.

## What leaves your computer

| What | Where it goes | When |
|---|---|---|
| The conversation of the session being reviewed | The model provider of the **review model** | Only when a review runs |

A review forks the session. The fork carries the whole conversation of the original session, and Evolve sends it
a prompt with the user's messages, a trace of the tool calls and the already-known memories, lessons and skills.
The fork runs on the model you chose as **Analysis model**, or on one of its two fallbacks, or on another free
model of the catalog, or, only as a last resort, on the session's own model. **That model's provider receives the
conversation.** If you pick a free model of a provider other than the one you normally use, you are sharing the
conversation with that provider, under its terms. Choose the review model with that in mind, and keep automatic
review off if you do not want sessions to be reviewed without you asking.

The reviewer fork stays in OpenCode's own session list as an archived session.

What the model provider does with the conversation is governed by that provider's own privacy policy.

## Stored on your computer

- **Rune's plugin store** (the Store keys of this plugin):
  - `evolve`: the whole state, as one JSON value: memories (with the user quote that justified each), lessons
    (with the quoted error, fix and result), the queue of pending proposals, skill records (the current SKILL.md
    and the previous version kept for Undo, last use, use count), the patterns seen across sessions, per-session
    counts, the list of what was learned, notices, the ids of reviewer sessions, and the rejected list (kind,
    topic, text or skill pattern and description, destination and a count; never quotes or skill bodies),
    which is kept for 30 days and at most 50 items.
  - `prefs`: your settings.
  - `evolve.corrupt-backup` and `evolve.corrupt-backup.<timestamp>`: a copy of the `evolve` value, made only if it
    could not be read, before Evolve starts empty.
- **`AGENTS.md`**: the managed `<!-- evolve:memory -->` block, in the global file in the OpenCode config folder
  (`%USERPROFILE%\.config\opencode` on Windows, `${XDG_CONFIG_HOME:-$HOME/.config}/opencode` on Linux) and, for
  project memories, in the `AGENTS.md` at the project root. A project's file is part of its repository.
- **`AGENTS.md.evolve-backup`**: next to the global `AGENTS.md`, the file as it was before the last write. None is
  left in projects.
- **`skills/evo-*/SKILL.md`**: the skills you approved, in the same config folder (`SKILL.md.evolve-off` while
  disabled).

## Removing it

- **Undo** on an item in the header chip puts back what was there before, or deletes a skill Evolve created.
- **Settings › Evolve › Rejected recently › Forget rejections** clears the rejected list and nothing else.
- **Settings › Evolve › Skill maintenance** disables a skill (its `SKILL.md` is renamed, nothing is deleted).
- To remove memories by hand, delete the block between `<!-- evolve:memory -->` and `<!-- /evolve:memory -->` in
  the `AGENTS.md`, and delete any `skills/evo-*` folder you do not want.
- **Uninstall**: delete the `evolve` plugin folder and reload. Rune's plugin store, the `AGENTS.md` blocks and the
  `evo-*` skills are files and values outside the folder, so remove them as above if you want them gone.
