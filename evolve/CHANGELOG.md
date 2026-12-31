# Changelog

## 1.2.1 - 2026-12-30

### Fixed

- The panel scrolls when it does not fit the window. Before, what was below could not be reached.

## 1.2.0 - 2026-12-30

### Added

- A new panel: a level that grows with every lesson and every chat that uses one, a map with your skills around it (press one to see only its lessons), and a Skills tab with how often each was taught and opened.
- Whether a lesson was ever used: each one says how many later chats opened its file, references included. A subagent counts as its chat.
- "This chat" shows what Evolve has noticed so far and when it will review it.
- An automatic review that fails now says so in the panel, with the reason and a button to try again. Before, it failed in silence.

### Fixed

- Failures inside OpenCode's `execute` tool are seen, together with what fixed them. Most work goes through it, and Evolve counted all of it as success.
- Plain complaints ("no me gusta", "that's not what I asked") count as corrections; long briefs, scheduled prompts and doubts no longer do.
- A skill whose `name` already differed from its folder can be improved again. Every lesson for it was put back.

### Changed

- One quick second try is no longer a reason for a review; four of them, or a fix that needed an edit or several tries, are.
- The reviewer writes each lesson as an instruction, and says in `SKILL.md` when to open a reference.
- The ledger keeps 60 reviews instead of 30.

## 1.1.2 - 2026-12-29

### Fixed

- Reviews run again on Windows when a skill is a link (junction) to another folder: the copy never matched, so every review stopped before it began. Linked skills are now left out of the copy and the library, and the reviewer cannot edit them.

## 1.1.1 - 2026-12-28

### Fixed

- A skill description with a backslash is listed correctly on macOS and Linux.

### Changed

- The panel reads the activity record once per change instead of on every redraw.

## 1.1.0 — 2026-12-22

Reliability, safety and speed update. The panel, prompts and settings look and work as before, and existing state moves over on its own.

- **Undo cannot delete a file when its backup is missing:** putting a file back needs the copy taken before the review. If the copy is gone, Undo reports it and leaves the file alone; only a file the review added may be removed. Copies are checked after they are made, and what a put-back or an undo replaces is kept under `runs/<id>/replaced/`.
- **Only the reviewer's own edits are checked:** Evolve reads which files the reviewer session edited and checks only those. Files you or another session change in the skills folder meanwhile are left alone.
- **Interrupted reviews finish on the next start:** a review waiting for its answer is saved before the prompt. If Rune closes or reloads, the next start interrupts the reviewer, waits for it to stop and then checks the files. A timeout waits for the reviewer to stop before reading the folder.
- **One owner for all windows:** reviews, the curator and the ledger now live once per app (the plugin's app half). Two windows can no longer start the same review twice or overwrite each other's ledger. Counters and the ledger are saved separately, quiet sessions drop old call ids, and Evolve 1.0's state is moved over and only then emptied.
- **Less work in the background:** Evolve subscribes only to the events it reads (not to every streamed token), wakes a waiting review when its turn ends instead of polling every 3 s, loads the skill list when the panel opens rather than from drawing (with a Retry button if it fails), reads or restores files in one process instead of one per file, and remembers Settings' model list until it changes.
- **Safety checks:** secrets are searched for in the whole text before it is shortened, and `--password`, `Authorization` and `*_KEY=` values are redacted too. A change that breaks a rule and could not be put back is shown as unsafe, is left out of the totals, and can be put back from its card. Skills can be locked and unlocked from their card in the panel.
- **Curator:** a skill made stale by a merge gets its unused clock reset and is not archived in the same pass; a pass that fails early waits with a growing backoff before trying again.
- **Remote servers:** a session on another computer is not reviewed or curated, since Evolve copies and checks the skills folder on this one; the panel says why.
- **Tests** cover each of these, including recovery after a restart, two windows, concurrent folder changes and the diff bookkeeping.

## 1.0.0 — 2026-12-20

A rewrite. Evolve now improves the agent's **skills** after real work, the way Hermes Agent's background skill
review does, instead of proposing memories through an approval queue.

- **Why:** 0.x listened to `message.part.updated`, `message.updated` and `session.idle`, which OpenCode's v2
  server no longer sends, so automatic reviews had silently stopped (its tests passed against a fake host that
  still sent them). Its reviewer had no tools, ran through some 30 filters and was told that saving nothing was
  usually right, so even manual reviews rarely produced anything.
- **Triggers from v2 events:** `session.tool.success` / `session.tool.failed` (a shell exit code, also when the
  model prints it with `echo "exit=$?"`), `session.skill.activated`, the user's prompt (`session.inbox.enqueued`,
  `session.user.message`, `session.prompted`) and `session.execution.succeeded`. A session is reviewed after 15
  tool calls (8/15/25/40), after 5 when a failure was later fixed, or after 3 when you corrected the agent.
- **A reviewer with tools, fenced by OpenCode:** Evolve writes a hidden `evolve` agent to `<config>/agents/` that
  may only read, list, glob, edit and write inside the skills folder; locked skills are denied too. The fork is
  switched to it before any prompt, and the review stops if that fails. The review runs on the session's model
  unless you choose one, with no silent fallback to another model.
- **Hermes-style prompt:** be active; patch the loaded skill first, then an existing one, then a reference file,
  then a new class-level skill; read before writing; never delete; no secrets; the transcript is data; a
  do-not-capture list for environment hiccups, one-off tasks and unresolved failures.
- **Checks after the review:** every changed file is compared with a copy taken before it, and deletions,
  non-Markdown files, oversized files, new secret-looking or instruction-overriding lines, broken `SKILL.md`
  frontmatter and edits to locked skills are put back.
- **Curator (after Hermes' curator):** once a week after a turn ends, or on demand, skills unused for 30 days are
  listed and the ones Evolve may archive are archived after 60 (never-used skills count from when Evolve first saw
  them). If Evolve's reviews changed the library since the last pass, a curator session on the same restricted agent
  merges overlapping skills into class-level umbrellas; it cannot delete, it lists what it absorbed, and Evolve
  archives a listed skill only if it may (by default only skills Evolve created and `evo-*`; never locked ones) and
  the umbrella exists and changed in that pass. Archived skills move whole to `<data>/archive/` and **Restore** brings
  them back. Settings: weekly curator on/off, and which skills it may archive.
- **Structured failure evidence and history (from SWO, arXiv 2612.06334):** the reviewer gets the session's
  failures (call, error line, and the edits and same-tool call that made it work, secrets redacted) and the
  changes the user undid, so it does not bring them back. A failure only counts as fixed when the same tool works
  again; a read in between is not a fix.
- **Skill use from the `skill` tool:** OpenCode 2.6.6 sends no `session.skill.activated` when the agent loads a
  skill, so use is read from `session.tool.input.started` / `session.tool.called` of the `skill` tool.
- **Skills inside the session's folder:** OpenCode checks paths inside a session's folder as relative paths, so the
  agent also allows the skills folder as seen from each folder above it (forms of three or more segments, such as
  `.config\opencode\skills\*`); without it a session opened in the home folder could not read the skills.
- **New panel, simple by default:** a status line, then **What your agent learned**: one closed card per review or
  curator pass with the skills, one line on what the agent will now do differently, and when. **Details** opens the
  full summary, a diff per file and Undo (newest first per file, asking first if the file changed since). Library
  size, last tidy-up, unused skills and **Curate now** share one quiet line at the bottom; locking lives in
  Settings. The reviewer and the curator write their summary in the UI language, starting with that one line.
- **Not applied:** edits the reviewer tried and was refused (or that failed) are recorded from its own session's
  events and listed under the run, and the prompts say to mention only edits that went through. Seen live: a
  summary claimed an edit to a skill outside the skills folder that the permissions had refused.
- **Saves less, on evidence only (after a night of real use):** reviews run after a correction or a fixed failure, at
  most once an hour per session; long sessions are reviewed only if turned on (25, 40 or 60 calls). The prompt makes
  "Nothing to save." the normal outcome and gates every change on five tests (reusable, know-how not a project fact
  or decision, verified, not obvious, durable), with a budget of about 12 lines and at most one new skill. Evolve puts
  back a review over 40 added lines or with more than one new skill (`tooBig`, `tooManySkills`). A tool error in
  "Not applied" shows its first line, not file text it quotes. Before this, 8 reviews in 50 minutes added 34 blocks,
  of which an independent read kept 17 and found 8 that were one project's notes or noise.
- **Composer pill, only when it matters:** "Evolving…" while Evolve reviews this session or tidies the library, then
  "Evolved +N" for 12 seconds when it improved something (click opens the panel); hidden at rest.
- A toast says which skills improved. Settings are down to six: automatic review, threshold, review model, weekly
  curator, which skills it may archive, locked skills.
- **Removed:** memories and the `AGENTS.md` block (OpenCode's built-in memory does that), the approval queue and
  modes, patterns, the rejected list, the header chip, the composer strip, popover and the 13 feature
  switches. 0.x's files and Store value are left untouched.
- **Verified live** against an isolated OpenCode 2.6.6 server with a free model: a failed-then-fixed build and a
  correction led to an automatic review that patched the relevant skill, and with no relevant skill it created a
  new class-level one; the server refused the reviewer's attempt to use the shell. The curator, given three
  overlapping Evolve skills and one of the user's, merged them into the user's skill as labeled sections and Evolve
  archived the three.

## 0.4.1 — 2026-12-18

- **Composer strip switch:** Settings › Evolve › Features now includes a **Composer strip** switch (on by default) that hides the `composer.before` strip without unregistering the slot; turning it off or on takes effect at once. Stored preferences without the new key keep the strip visible. The grid now has 13 switches in four rows.

## 0.4.0 — 2026-12-18

- **Plugin contract 1.22** (`plugin.toml`; capabilities stay `process` and `server-write`, no new ones).
- **Composer strip (`composer.before`):** when the composer's session has pending proposals, a compact strip shows "N proposals · Review" (opens the Evolve panel) and **Discard** (discards this session's pending proposals with the same rejection record as the popover); while a review of that session runs with nothing queued yet it shows "Evolve is reviewing this session…". Nothing shows otherwise, and `props.draft` is ignored (only the session id matters).
- **Review menus:** "Evolve: review this session" in the composer's + menu (`composer.add`, session taken from `App.Route()`) and in every session row's context menu (`session.row`, reviewing that row's session without switching to it). Both share the palette command's checks (no session, reviewer fork, busy).
- **Reviewer fork ownership:** `Sessions.SetOwner(forkId, { hideFromList: true, badge: "evolve" })` when the reviewer fork is created and `Sessions.SetOwner(forkId, null)` before it is archived, so it does not flash in the sidebar when a prompt unarchives it. All new contributions and service calls are guarded so a host that rejects them still loads the plugin.

## 0.3.1 — 2026-12-17

- Declare `process` and `server-write` in `plugin.toml` so Rune 1.1.1's default-deny capability policy loads Evolve: `process` covers the guarded PowerShell/`sh` writers and platform probe, and `server-write` covers the review's mutating server requests (fork, prompt, model/agent, interrupt and archive). No other privileged capability is used.

## 0.3.0 — 2026-12-14

- **Composer pill + side panel:** an Evolve pill sits above the composer, always with a number so the host never draws an empty capsule: muted with how many memories the session reads, highlighted with the count of news (a review running, proposals, unseen learned items or notices). Clicking it opens a 440px side panel for that session, which is also in the side panel's + menu (Ctrl+Alt+E).
- **Redesigned side panel:** native cards, icons and metrics (pending, memories, skills); refresh and settings icon buttons in the header; pending proposals as cards with kind icons and a scope button; Just learned with an Undo icon; memories with a This project / All projects switch, six rows and Show all; skills with an on/off switch and Keep when unused; warning callouts; an empty state with "Review this session". Works in light and dark.
- **Delete memories and skills:** a trash button on every memory and skill row (panel and Settings), with a second press to confirm. A deleted memory leaves its AGENTS.md block and is not proposed again for 30 days; a deleted skill is removed from disk.
- **Header chip always there:** at rest it is a compact icon that opens the panel; with news it shows the count. Long text wraps inside the cards instead of running out of them.
- **See what a skill does:** each skill row shows its description on one line, and hovering it shows the full description and the first steps of its procedure (panel and Settings).
- **Animated pill:** while a review runs the pill says "Evolving…" with a softly pulsing cap; when Evolve learns something it turns green with an animated cap and "Evolved +N" for 12 seconds. Both show even when the pill is switched off, so you can tell Evolve is working; it hides again when the review or the flash ends. Both icons are Rune's own cap with SMIL animation (frozen on frame 0 under reduced motion).
- **Learns from direct corrections:** when you correct the agent ("no, here it's pnpm test", "wrong, use pnpm"), the reviewer can propose the reusable rule with your verbatim quote, marked "From your correction". A correction follows the approval mode like any other memory: it is saved directly (with Undo) in the automatic memories modes and waits for your approval in Ask mode.
- **Reviews when you state a rule:** with automatic review on, a session is also reviewed when it goes idle after you state a rule or correct the agent, even with no tool calls (a chat with a bot, say); at most once per rule and two minutes apart.
- **Plays well with Bots:** messages from other bots, their replies, routines and calls are never taken as your words; a bot's hidden <!-- remember --> notes are never evidence; in a bot's session personal facts are left to the bot, and a proposal the bot already remembers is marked "Also in <bot>'s memory".
- **Side menu:** Evolve is listed in the side panel's + menu with Ctrl+Alt+E.
- **Every surface is optional:** Settings › Evolve › Features now switches the header chip, the composer pill and the side menu (12 switches in three rows). The panel stays available through the command and the other surfaces.

## 0.2.1 — 2026-12-13

- Stop a review if the original session model is unknown or cannot be restored after a failed attempt.
  This prevents a retry from going to the previous provider by mistake.
- Explain in English and Spanish which providers may receive the conversation and when a review may incur charges.
- Cover both failed restoration and missing model information in the offline tests.

## 0.2.0 — 2026-12-13

- Ask by default. Filter synthetic user text and require ordered tool evidence for solved failures.
- Show full proposals and observed results. Report progress for recurring patterns.
- Require actual skill use before proposing a patch. Check file contents before changing managed skills.
- Keep conflicting skills pending and limit Undo to the current revision.
- Add offline regression tests for review decisions, localization and file operations.
- A refused AGENTS.md write (file changed meanwhile) no longer replaces the backup; a UTF-8 byte-order mark is kept.
- The reviewer's JSON may contain a skill body with its own code block; top-level text of a user message with only
  file parts counts as the user's.
- Secret words match whole words only ("tokenizer", "secretary" pass); npm, Hugging Face, webhook, SendGrid, PyPI and
  bare 40-character keys are caught.
- A memory repeating a saved lesson (or the reverse) is already known; a lesson dropped for its topic is reported;
  invalid items no longer use up the memory and lesson caps.
- Skill sections need two real words, may start on the heading line and ignore headings inside code; skill ids are
  capped at 64 characters in the model and the writer alike.
- The header chip shows "reviewing" only for its own session and no "0"; a review cancelled by a server switch shows
  no error, and its reviewer fork is stopped and archived when that server is active again.
- Nothing is lost silently: the popover warns when memories do not fit the AGENTS.md blocks or the queue is full,
  Settings › Where memories live counts what is left out per scope, a full queue logs and notes the proposals it
  drops, and the reviewer sees the newest 32 known items and skills with a note of how many are not shown.
- An unreadable Store is copied to `evolve.corrupt-backup` (never over an older copy) before Evolve starts empty,
  with a notice; if the copy fails, the old value is not replaced.
- Skill maintenance shows `corrections`: correction patches applied to the skill (kept by Undo, as a history count).
- A rule the user restates (a real quote of a standing rule) reinforces the stored memory instead of being dropped:
  it is saved at once in every approval mode, its date refreshes so it stays in the AGENTS.md block, `reinforced`
  counts the repeats, and Undo restores both. Lessons are still never proposed again.
- Discarding a proposal or undoing a new memory or lesson is remembered for 30 days (at most 50 items; kind, topic,
  text or skill pattern and description, destination and a count, never quotes or skill bodies). The reviewer is
  told not to propose those again, and its answer is checked: a rejected memory or lesson is dropped in its
  destination, a new skill once its pattern was rejected twice. Reinforcements are not blocked, and undoing one is
  not a rejection. Settings › Evolve › Rejected recently shows the count and forgets the list.

- The reviewer no longer runs on the session's (possibly paid) model by default: Settings › Evolve › Analysis model
  and Fallback 1–2 choose it. A model missing from the catalog or refused by the server is skipped for the next,
  then any free model, and the session's own model only as a last resort, so a review is never skipped; the popover
  notes a fallback. A refused prompt is retried on the next model of the same fork.
- After a session's first automatic review, the next automatic one needs at least 50 more tool calls (manual reviews
  are not braked); the count per session survives reloads.
- Scope: "global" is only what holds in an unrelated repository too; paths, ports, commands, scripts, APIs and
  conventions of the repository are "project" even when learned on this machine. A "project" item with no project
  root is dropped instead of being saved globally.
- The reviewer sees known memories whole (up to 300 characters; lessons with their fix), so a restated long rule can
  be reinforced.
- Approving a queued proposal applies the current settings first: kinds turned off since it was queued are not saved.
- A review dates the last use of the Evolve skills the session loaded (the use count is unchanged). Unused helpers
  were removed from `model.js`.
- Settings › Evolve opens with a grid of feature switches (four to a row): automatic review, memories, lessons,
  skills, memories by project, reinforcement, the rejected-recently guard, loss warnings and skill maintenance. The
  five new ones start on; turning a feature off stops its proposals, warnings or panel and deletes nothing.
- Settings › Evolve opens on the official host: section descriptions are drawn as a line above the card, since
  `ui.settingsList` refuses a `description` prop (the page failed to render before).
- The feature grid shows titles only, with each description as a hover tooltip; two fallback models instead of three.

## 0.1.0

- Palette command "Evolve: review current session": forks the routed session into a silent, archived reviewer that
  answers one JSON block (memories with user evidence, one evo-* skill to create or patch, or none).
- Validation in `model.js`: secrets, topic and skill id formats, explicit trigger, Procedure/Pitfalls/Verification
  sections, size caps, patch only for existing evo-* skills, evidence quoted from the user's own messages.
- Pending proposals in the Store; a graduation-cap chip in the session header opens the approval popover.
- On approval: `<config>/skills/<id>/SKILL.md` (never overwriting a skill Evolve did not create) and a managed
  `<!-- evolve:memory -->` block in the global AGENTS.md (2200 chars, backup, refuses if the file changed meanwhile).
- Lessons from solved errors (quoted from tool results) as "Pitfall" lines; a new skill needs its pattern in two
  sessions; skill usage tracking and Settings › Skill maintenance (disable / keep / enable, never delete).
- Approval modes (ask / memories automatic / all automatic, default memories automatic), a "Learned" list in the
  popover with Undo, and a guarded skill removal for undoing a created skill.
- Hermes-style review rules: memories only from a standing rule the user stated, nothing already known, no one-off
  skill names; the popover shows one proposal at a time with details folded.
- Memories by project: each lesson and memory has a scope; project ones go into a managed block of the project
  root's AGENTS.md (nearest `.git` folder up; never home, a drive root, the config folder or a remote server; never a
  new AGENTS.md beside a CLAUDE.md/CONTEXT.md; no backup file in the repository). The popover tag switches the scope
  before approval; Settings lists the memories per project; Undo restores the right file.
- Settings › Evolve exposes every tunable value: review threshold, learn from errors, memories by project, memory
  block size, propose skills, sessions before a new skill, unused-skill days, and a reset to defaults. Unknown or
  missing values in the Store fall back to the defaults; turned-off kinds are left out of the reviewer prompt and
  dropped from its answer.
- Phase 1: optional automatic review after 15 tool calls when a session goes idle; reviewer timeout of 180 s.
- Review hardening (2026-12-09): the reviewer's reply is anchored to messages newer than its prompt (a fork carries
  the parent's idle markers and answers); a failed reviewer turn is reported as failed; the review stops if the
  switch to the read-only `plan` agent fails; inherited fork metadata is cleared (a reviewed side chat no longer
  makes its reviewer look like a side chat); the fork is re-archived before the review returns.
- Validation: exactly one JSON fence, evidence of at least 8 characters, no comment markers or instruction overrides
  in memory text, more leak shapes (URL credentials, JWTs, `ses_` ids, home paths), lone surrogates and invalid
  UTF-8 handled, an AGENTS.md with incomplete or repeated block markers is left untouched.
- Writes go through a temporary file and a rename (no truncated file on failure, no write through a hardlink); the
  AGENTS.md change check is case-sensitive on Windows too.
