English · [Español](README.es.md)

# Evolve

A self-improvement loop for OpenCode Rune agents, in the style of Hermes Agent: persistent memory and procedural
skills that the agent proposes from its own experience. New installations ask before saving. Existing explicit approval preferences are preserved.
Requires OpenCode Rune plugin contract 1.22 or newer.

> **Before reviewing a session**
> The review provider receives the full conversation. If your chosen models fail, Evolve can try free models from other providers and finally your session model, which may incur charges. Choose **Session model** to stay with that model. Automatic reviews are off by default. [Privacy details](PRIVACY.md)

## How it works

1. Run **Evolve: review current session** from the command palette (or turn on automatic review in
   Settings › Evolve: a session is reviewed when it goes idle after 15 or more tool calls, or after you state a rule
   or correct the agent).
2. Evolve forks the session into an archived reviewer and sends it a self-contained prompt: no tools, no skills, no
   file reads. The reviewer answers one JSON block with user-stated facts (each with a verbatim quote of you) and at
   most one `evo-*` skill to create or improve.
3. The answer is validated (secrets, formats, trigger, sections, sizes, evidence really said by you). Anything
   invalid is dropped silently.
4. The composer pill, the graduation-cap chip in the session header and the side panel (Ctrl+Alt+E) show pending
   proposals. **Approve** writes:
   - the skill to `<OpenCode config>/skills/<id>/SKILL.md` (only `evo-*` ids; a skill Evolve did not create is
     never overwritten; the previous version is kept in the Store for rollback);
   - the facts to a managed `<!-- evolve:memory -->` block of the global `AGENTS.md` (about 2200 characters, the
     rest of the file untouched, a backup next to it).
   If a folder cannot be resolved safely, the item stays in Evolve's Store and the popover says so.

**Composer strip and menus.** While the session has pending proposals (or a review of it is running), a compact strip
above the composer shows the proposal count with **Review** (opens the Evolve panel) and **Discard** (drops this
session's pending proposals with the same rejection record as the popover). Its switch in Settings › Evolve › Features
("Composer strip", on by default) hides it. **Evolve: review this session** is also in
the composer's + menu (using the route's current session) and in each session row's context menu (reviewing that
session without switching to it). The reviewer fork is marked as Evolve-owned and hidden from the sidebar list with
an "evolve" badge while it runs; that mark is cleared before it is archived.

**Lessons from errors come first.** The reviewer looks for tool calls that failed or got stuck and were solved later
in the session, and saves what fails and what works instead (both the failure and a later successful result must be quoted). They
go into the managed AGENTS.md block as "Pitfall" lines, so the agent goes straight to the fix next time.

**Memories by project.** The reviewer marks each lesson and memory as `project` (any path, port, command, script,
API or convention of this repository, even when it was learned on this machine) or `global` (only what would hold in
an unrelated repository too: your language, writing style and preferences, this machine, its shell and tools). Project ones go into a managed
block of `<project root>/AGENTS.md`, which OpenCode reads only in that project; global ones into the global
`AGENTS.md`. The project root is the nearest folder up with a `.git` (else the session folder); your home folder, a
drive root and sessions on a remote server have no project destination. The reviewer is asked to omit project-only facts there, and a `project` item without a destination is dropped, never saved as global. Before approving, the tag next to each item
("Project: name" / "All projects") switches it. Evolve never creates an `AGENTS.md` in a project that keeps its
instructions in `CLAUDE.md` or `CONTEXT.md` (OpenCode would stop reading them), and no backup file is left in the
repository. That `AGENTS.md` is part of the repository: commit it or leave it out as you prefer. Settings › Evolve ›
Memories by project shows how many are saved where.

**Skills only for repeated work.** A new skill needs a pattern id for its kind of task and is only offered once the
same pattern shows up in a second session; one-day tasks never become skills. Settings › Evolve › Skill maintenance
lists Evolve's skills with their last use (tracked from OpenCode's skill tool). One unused for 30 days can be
disabled (its SKILL.md is renamed, nothing is deleted, Enable brings it back) or kept.

**Everything is adjustable in Settings › Evolve.** At the top, a grid of **Features** switches turns each part on or
off: automatic review, memories, lessons (learn from errors), skills, memories by project (off: only general rules are
requested), reinforcement of restated rules, the rejected-recently guard, loss warnings (memories that do not fit,
a full queue), skill maintenance, the header chip, the composer pill, the composer strip and the side menu. All start on except automatic review. Turning one off only stops new proposals,
warnings or panels; nothing stored is deleted. Below: how many tool calls trigger an automatic review (5–40, default
15); approval mode; memory block size (1200/2200/4000 characters); sessions before a new skill (1–4, default 2); days
before a skill counts as unused (14/30/60/90, default 30); and a reset to defaults that keeps everything learned.

**What a review costs.** The reviewer fork would otherwise run on the session's own model, which may be a paid plan
such as OpenCode Go. Settings › Evolve › **Analysis model** picks the model it runs on (free models are listed first),
with **Fallback 1–2** behind it. If a chosen model disappears from the catalog or the server refuses it, Evolve tries
the next one, then any free model in the catalog, and only as a last resort the session's own model. The popover notes when the review fell back or ran on the session's model. Choosing **Session model**
uses it on purpose. Automatic reviews are braked too: after a session's first automatic review, the next one needs at
least 50 more tool calls. Manual reviews always run.

Settings › Evolve › Approval has three modes: **Ask every time** (default), **Memories automatic, skills ask**, and
**Everything automatic** (like Hermes Agent). Whatever is saved on its own shows under **Learned** in the chip, with an
**Undo** button that puts back what was there before (or deletes a skill Evolve created).

The reviewer follows Hermes Agent's rules and is conservative: a memory needs a quote where the user states a standing
rule ("always", "never", "from now on", "next time", "remember", "I prefer"), never a one-off request or an inference
from tone or topic; known items are not proposed again, except a memory you restate in your own words, which is
reinforced: saved at once even in Ask mode (with Undo), moved back to the top of the AGENTS.md block and counted;
skill names that only fit one task (fix-, debug-, PR or issue numbers) are refused. Evolve does not need gptui.

**What you turn down stays down.** Discarding a proposal, or undoing a new memory or lesson, is remembered for 30 days
(only its kind, topic, text or skill pattern and a short description; never your quotes or a skill body). The reviewer
is told not to propose it again, and Evolve drops a memory or lesson with the same text in the same destination; a new
skill is refused once its pattern was discarded twice. A rule you restate in your own words is still reinforced.
Settings › Evolve › Rejected recently shows how many there are; **Forget rejections** clears that list and nothing
else.

## Reviewing a proposal

Open Details to see the complete skill, the user's own words or the observed tool result. Check that the result
actually demonstrates the proposed fix. Evolve verifies the quotes and their order, but cannot prove causality.
Only the latest 100 messages are checked. A long session or an unrecognized tool format can leave a real fix unverified.
A patch needs a successful load of the existing skill and a later result. Edits to SKILL.md outside Evolve block
replacement, disabling and removal. To resolve a conflict, preserve your edits and discard the outdated suggestion.
Undo works newest first for each topic and skill.

The repetition threshold counts distinct sessions. A pattern expires after 60 days of inactivity. New patterns
retain a description instead of the entire draft. A manual review with only a waiting pattern reports its progress.

## Evaluation

Run `node --test test/*.test.js` from this directory. File tests use a temporary home. On Windows, optionally set
`EVOLVE_TEST_SH` to Git Bash's sh.exe to exercise the POSIX writer too.

Before relying on a generated skill, compare the same task with and without it in clean sessions. Try a direct
request, a paraphrase and a similar task that should skip it. Record activation, whether the output passes an
independent check, and unnecessary steps. Disable a skill that adds work without improving results.

The evaluation approach draws on [OpenAI's skill evals](https://developers.openai.com/blog/eval-skills),
[Claude's authoring guide](https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices)
and [Hermes skills](https://hermesagent.com/docs/user-guide/features/skills).
[SkillsBench](https://arxiv.org/abs/2602.12670) and [Evaluating AGENTS.md](https://arxiv.org/abs/2602.11988)
motivate reviewing generated instructions and keeping always-loaded context short.

## Files

- `model.js` — pure logic (parsing, validation, rendering, state); tested with node.
- `files.js` — the guarded PowerShell / sh writers, contents as base64 over stdin.
- `init.js` — reviews, events, chip, popover and settings.
