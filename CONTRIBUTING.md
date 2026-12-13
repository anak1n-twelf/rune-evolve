# Contributing

Evolve is licensed under the MIT License in `LICENSE`. By submitting a contribution you agree that it may be
distributed under that license, and that you have the rights needed to submit it.

## Changes

- Keep the diff small.
- Run the tests before you open a pull request, from the plugin folder: `cd evolve` and
  `node --test "test/*.test.js"`. CI runs them on Windows and Linux. The file tests use a temporary home; on Windows
  you can set `EVOLVE_TEST_SH` to Git Bash's `sh.exe` to exercise the POSIX writer too.
- Pure logic (parsing, validation, rendering, state) goes in `evolve/model.js`, with a test in
  `evolve/test/model.test.js`. `evolve/init.js` and `evolve/files.js` stay thin.
- Add every user-facing string to both `evolve/locales/en.json` and `evolve/locales/es.json`. A test checks that the
  two files have the same keys.
- Nothing may write a file without approval and an Undo: skills and AGENTS.md blocks are written only through the
  guarded writers in `evolve/files.js`, and every write must be reversible.
- Do not commit session ids, quotes from real sessions, memory or lesson text from your own store, or personal
  absolute paths.

## Reports

Use the issue templates for bugs and feature requests. Report vulnerabilities through GitHub Security Advisories, as
described in `SECURITY.md`.
