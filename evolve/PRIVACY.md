# Privacy

Evolve runs on your computer and has no server of its own. It sends no analytics and no telemetry, and it makes no
network request of its own: everything goes through the OpenCode server that Rune is connected to.

## What leaves your computer

| What | Where it goes | When |
|---|---|---|
| The conversation of the session being reviewed | The model provider of the review model | Only when a review runs |
| The skill files the reviewer reads | The same provider | During that review |
| The list of skills (names, descriptions, sizes, use counts) and the skills the curator reads | The review model's provider, or the server's default model if none is chosen | During a curator pass |

A review forks the session. The fork carries the whole conversation of the original session and runs on the
session's own model, unless you picked a **Review model** in Settings › Evolve. **That model's provider receives
the conversation and the skills the reviewer opens.** If you pick a model from a provider other than the one you
normally use, you share the conversation with that provider, under its terms. Turn automatic review off if you
do not want sessions reviewed without you asking.

The reviewer fork stays in OpenCode's session list as an archived session.

## Stored on your computer

- **Rune's plugin store**:
  - `state`: per-session counters (tool calls, failures, corrections, skills loaded, call ids already counted),
    the last tool calls' names with a short summary of their input (a command, a file name; anything that looks
    like a key is replaced by "[redacted]"), up to six failures per session with their error line, cleared at each
    review, skill use counts and when Evolve first saw each skill, the names of skills Evolve created, the
    curator's last run, the last 30 reviews and curator passes that changed something (file paths, line counts,
    the summary, archived skills, the parent session's id and title), totals, and the ids of reviewer sessions.
  - `prefs`: your settings.
  - `evolve`: Evolve 0.x's state, if you used it. 1.x never reads or writes it.
- **`<config>/agents/evolve.md`**: the reviewer's agent, with the path of your skills folder in its permissions.
- **`<config>/skills/`**: the skills the reviewer edits or creates. They are ordinary OpenCode skills.
- **`<data>/runs/<id>/before/`**: a copy of the skills folder taken before each review, kept while that review is
  in the panel so Undo can put files back (the 30 most recent), and deleted at once when a review changes nothing.
  - **`<data>/archive/<name>-<n>/`**: skills the curator archived, whole, until you restore or delete them.

`<data>` is `%USERPROFILE%\.local\share\opencode\evolve` on Windows and
  `${XDG_DATA_HOME:-$HOME/.local/share}/opencode/evolve` on Linux.

`<config>` is `%USERPROFILE%\.config\opencode` on Windows and `${XDG_CONFIG_HOME:-$HOME/.config}/opencode` on Linux.

## Removing it

- **Undo** in the panel puts a file back as it was before that review.
- **Locked skills** (Settings › Evolve) keep the reviewer and the curator away from a skill.
- **Restore** in the panel moves an archived skill back. Turn the weekly curator off in Settings › Evolve.
- **Uninstall**: delete the `evolve` plugin folder and reload, then delete `<config>/agents/evolve.md` and
  `<data>` if you want them gone. The skills stay: they are yours.
