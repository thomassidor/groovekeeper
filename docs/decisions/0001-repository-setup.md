# 1. Repository set-up

Date: 2026-12-28. Status: decided, with two questions left for the owner.

## What was there

A folder with `docs/` (the specification and two plans) and `Ableton Projects/` (the owner's own Live Sets and recordings, some with third-party audio). No git repository, and no `thomassidor/groovekeeper` on GitHub.

## Decided

1. **A local repository on `main`, with no remote.** Creating the GitHub repository, and whether it is public, is the owner's call. Nothing is pushed until then.
2. **`Ableton Projects/` is ignored, as the first entry in `.gitignore`.** It can never be committed by accident. M2 reads one of the Sets from where it lies. Audio and Live Sets used in tests go in `fixtures/` and must be freely licensed (SPEC section 3).
3. **Text files use LF on every system** (`.gitattributes`). Some checks compare a generated file with what the generator would write now, and that only works if the bytes are the same on Windows, macOS and Linux.
4. **Checks are plain Node scripts in `scripts/`, run by `npm run check`, with no dependencies.** SPEC asks for CI on three systems from the first commit. There is no remote to run it on yet, so the workflow file waits. When it comes, it calls `npm run check` and nothing else has to be written. No dependencies also means nothing to list in `THIRD_PARTY.md` for the scripts.
5. **Decision records are numbered files in this folder**: what was there, what was decided and why, and what is left open. Decisions about the look get their own numbered list in `docs/design.md` once M1 step 2 starts, as in the owner's other apps.
6. **The specification and the plans written by other sessions were not committed by this session.** `docs/SPEC.md`, `docs/plans/M0-keeperkit-tool-loop.md` and `docs/plans/M1-identity-outline.md` are someone else's files, and one of them is still being worked on. They are in the folder, untracked, for the owner or their author to commit.

## Open, for the owner

- **"AGPL-3.0" only, or "or any later version"?** SPEC section 14 says AGPL-3.0. The licence text is the same either way. The difference is the notice in each source file and the `license` field in `package.json`, which has to be `AGPL-3.0-only` or `AGPL-3.0-or-later`. JUCE 8 is offered under "AGPLv3" and Tracktion Engine under "GPLv3", both without "or later" as far as the specification says, so `AGPL-3.0-only` looks like the safe reading. Until this is answered, `package.json` points at the `LICENSE` file and no source file carries a notice.
- **Developer Certificate of Origin sign-off.** SPEC section 14 asks for it on contributions. A sign-off is a statement by the person named in it, so this session has not added the owner's sign-off to commits on their behalf. Say if commits made for you should carry it.
