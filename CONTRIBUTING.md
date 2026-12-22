# Contributing

Evolve is licensed under the MIT License in `LICENSE`. By submitting a contribution you agree that it may be
distributed under that license, and that you have the rights needed to submit it.

## Changes

- Keep the diff small.
- Run the tests before you open a pull request, from the plugin folder: `cd evolve` and
  `node --test "test/*.test.js"`. CI runs them on Windows and Linux. The file tests use a temporary home; on Windows
  you can set `EVOLVE_TEST_SH` to Git Bash's `sh.exe` to exercise the POSIX writer too.
- Pure logic (when to review, prompts, change checks, state) goes in `evolve/core.js`, with a test in
  `evolve/test/core.test.js`. `evolve/init.js` and `evolve/files.js` stay thin.
- Add every user-facing string to both `evolve/locales/en.json` and `evolve/locales/es.json`. A test checks that the
  two files have the same keys.
- Every kept change must be reversible: files are copied before a review, checked after it, and restored only through the
  scripts in `evolve/files.js`.
- Do not commit session ids, quotes from real sessions, skill text from your own library, or personal
  absolute paths.

## Reports

Use the issue templates for bugs and feature requests. Report vulnerabilities through GitHub Security Advisories, as
described in `SECURITY.md`.
