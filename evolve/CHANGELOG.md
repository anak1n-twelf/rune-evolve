# Changelog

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
