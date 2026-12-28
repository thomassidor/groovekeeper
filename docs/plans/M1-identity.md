# M1 plan: visual identity and design system

Status: steps 0 and 1 done, 2026-12-28. **Waiting for the owner to choose a direction.** Nothing in step 2 has started.
Covers SPEC section 15 (M1) and Appendix B. Follows `M1-identity-outline.md`, which the owner has seen.

M1 produces designs, documents, tokens and icons. It produces no interface code.

## Where things stand

| # | Step | Result | State |
|---|---|---|---|
| 0 | Set up this repository | Local git repository on `main`, licence, README, `THIRD_PARTY.md`, first decision record, check scripts | Done |
| 1 | Directions | [`docs/identity-directions.html`](../identity-directions.html): three directions, with a recommendation | Done. **The owner chooses one** |
| 2 | The system | `docs/design.md`, `docs/identity.html`, `assets/brand/`, `packages/design/` | Not started |
| 3 | Mock-ups | Every screen in Appendix B step 3, at 1280 x 800 and 1920 x 1080 | Not started. **The owner approves the system** |

## What I read and checked first

- `docs/SPEC.md` in full, and `docs/design.md` in `thomassidor/panelkeeper` (current `main`) for the way of working. Its look is not reused: no teal, no mint, neither of its typefaces.
- Typeface and icon licences at their own repositories, on 2026-12-28 (tables below). Nothing is taken from memory.
- Tool versions here: Node 24.22, git 2.56. The scripts need Node 22.13 or later, the same floor as KeeperKit.

## Step 0: repository (done)

Decisions and their reasons are in [`docs/decisions/0001-repository-setup.md`](../decisions/0001-repository-setup.md). In short: a local repository with no remote; `Ableton Projects/` ignored as the first entry of `.gitignore`; LF line endings everywhere; checks as dependency-free Node scripts behind `npm run check`.

**CI is not set up**, because there is no remote to run it on. When there is one, the workflow runs `npm run check` on Windows, macOS and Linux. Nothing else needs writing.

## Step 1: directions (done)

Three directions, one for each starting point in Appendix B:

| | Idea | Mark | Signal colour | Type |
|---|---|---|---|---|
| **A · Lacquer** | The groove as a line | A spiral that unwinds into a straight line and ends in a point | Cyan on brown-black | Fraunces, Hanken Grotesk |
| **B · Offbeat** | The groove as rhythm | Nine beats on a grid, one of them late | Lime on graphite | Space Grotesk, Space Mono |
| **C · Keeper** | Lines meeting in one | Three lines that run together at a lit point | Amber on blue-black | Atkinson Hyperlegible Next and Mono |

Each shows the idea in one sentence, the mark at 16, 48 and 256 px (and at 16 px in one colour and on a light ground), its colours, its typefaces, the five AI states as signs, and one mock-up of the main window during a mix. The mock-up is the same scene three times, so they can be compared: a made-up song, 14 tracks, the AI cutting 3 dB at 3.1 kHz on the guitars and measuring the chorus.

**I recommend B, Offbeat.** The reasons, a comparison table and what I would change in A or C are at the end of the page.

### How the page is made

The page is generated, not written by hand ([decision 2](../decisions/0002-directions-page.md)):

```
scripts/directions/data.mjs        every colour, typeface and sentence of the three directions
scripts/directions/marks.mjs       the marks, as geometry on a 48-unit grid
scripts/directions/mockup.mjs      the main-window mock-up
scripts/directions/styles.mjs      CSS: colours only as variables
scripts/directions/build.mjs       writes docs/identity-directions.html, fonts inlined
```

`npm run build:directions` rebuilds it. The result is one file of about 780 KB that needs no network and no other file, so it can be sent to a phone as it is.

**Not published anywhere.** The outline left open whether the page should also go up as a private page. It stays a file until the owner asks for more.

### What was checked, and how

| Check | How | Result |
|---|---|---|
| Text contrast at least 4.5:1, signs and outlines at least 3:1 | `scripts/check-contrast.mjs`: 310 colour pairs, from the same data the page is built from. Includes clip fills, faint bus levels, tinted lanes | Passes. The first run of the stricter version failed 11 pairs (faint bus levels in B and C), which were fixed |
| The same, on the rendered page | A script run in the browser over all 674 pieces of text: colour against the ground behind it | None under 4.5:1. No text under 11 px |
| Loads nothing from the network | `scripts/check-page.mjs` | Passes |
| Only token colours | `scripts/check-page.mjs`: every colour in the file is one of the 68 declared | Passes |
| No font shown that isn't bundled | `scripts/check-page.mjs`: every character on the page is in the fonts' latin subset, and every family named is bundled with its licence | Passes. This is why the page has no arrows or check-mark characters: they are drawn as SVG. A script in the browser also read the font each of the page's pieces of text is drawn in: all seven families are bundled ones. It caught one miss (code text in the browser's own monospace face), now fixed and checked for |
| The page is what the generator writes | `scripts/check-page.mjs` | Passes |
| The layout at 1280 x 800 and 1920 x 1080 | Looked at in a browser at both sizes. A script looked for text that overflows its box | Three things overflowed in B and were fixed. No sideways scrolling at either size |
| The marks at 16 px | Rendered at 16 px and enlarged nine times, in two colours, one colour, and on a light ground | All three hold as shapes. **Whether they read is the owner's call** |
| Figures of equal width | Measured in the browser: the width of 1111 against 0000 | Equal in Hanken Grotesk, Space Grotesk, Space Mono, both Atkinson faces and Inter. Not in Fraunces, which is used for names only |

### What step 1 leaves out, on purpose

- Only seven track colours per direction. The set of 12 or more, with the colour blindness test, is step 2.
- The marks are candidates. Clear space, the quiet variant and the app icons are step 2.
- Only the "AI working" state of the main window. Every other screen and state is step 3.
- No icon set is used yet. The few icons in the mock-ups (play, stop, loop, lock) are drawn by hand.

## Step 2: the system (after the choice)

In this order, each a small commit with its checks:

1. **Clean up.** Remove the typefaces of the directions not chosen, and their entries in `THIRD_PARTY.md`. Record the choice, and anything the owner changed, as the first numbered decisions in `docs/design.md`.
2. **Tokens.** `packages/design/tokens.json` is the one source: grounds, text, lines, accent, status, track colours, audio colours, type scale, spacing, radii, motion durations. A script generates CSS variables and TypeScript constants from it (the timeline is drawn on a canvas, so it needs constants). A check fails when the generated files are stale.
3. **Track colours.** At least 12. A script simulates protanopia, deuteranopia and tritanopia and fails if any two neighbours fall under a set distance. Colours imported from Ableton map to the nearest.
4. **Audio colours and AI states.** Waveforms, automation, before and after, meter levels, clipping; the signs for changing now, changed, kept, reverted and waiting for approval.
5. **The mark.** Normal, dark ground, one colour, quiet. Clear space. The wordmark. As SVG in `assets/brand/`, generated from numbers as in step 1 so the proportions are written down.
6. **App icons.** `.icns`, `.ico`, PNG and SVG, each in its system's shape. Built by a script from the SVG. The rasteriser is chosen then, with its licence checked first and added to `THIRD_PARTY.md`.
7. **Type, layout, components, motion, words.** Everything in the table in Appendix B, written as rules in `docs/design.md` and shown in `docs/identity.html`. Motion includes what happens with reduced motion.
8. **Icons.** One set from the shortlist below, chosen for how well its line weight sits with the chosen direction.

`docs/identity.html` is generated in the same way as the directions page, from the tokens, so "uses only the tokens" is true by construction and also checked.

## Step 3: mock-ups (after step 2)

Every screen in Appendix B step 3, with realistic content, at 1280 x 800 and 1920 x 1080: welcome and first run without a signed-in Claude CLI; import, the check table and the import report; brief and mode; the main window idle, working, waiting for approval, in A/B, after a plugin crash and at a plan limit; export; settings.

A check confirms that every component and state used in a mock-up exists in the system. Then the owner approves the finished system.

## Shortlists

### Typefaces

All SIL Open Font License 1.1, with no Reserved Font Name declared. Licence text read at each repository on 2026-12-28 and copied beside the font file. Files and versions are in `THIRD_PARTY.md`.

| Typeface | For | Source repository | In direction |
|---|---|---|---|
| Fraunces | Names and titles | `undercasetype/Fraunces` | A |
| Hanken Grotesk | Text and numbers | `marcologous/hanken-grotesk` | A |
| Space Grotesk | Text and titles | `floriankarsten/space-grotesk` | B |
| Space Mono | Numbers and small labels | `googlefonts/spacemono` | B |
| Atkinson Hyperlegible Next | Text and titles | `googlefonts/atkinson-hyperlegible-next` | C |
| Atkinson Hyperlegible Mono | Numbers | `googlefonts/atkinson-hyperlegible-next-mono` | C |
| Inter | The directions page's own text; a fallback candidate for any direction | `rsms/inter` | None |

Left out on purpose: Instrument Sans and JetBrains Mono, because the owner's other apps use them and Groovekeeper is to have its own look.

The files are latin subsets, so they lack arrows, check marks and most symbols. The system must either draw those as icons, as the directions page does, or bundle a wider subset.

### Icon sets

Licences read at each repository on 2026-12-28. The set is chosen in step 2.

| Set | Licence | Latest release | Note |
|---|---|---|---|
| Lucide | ISC, with some icons under MIT (from Feather) | 1.96.0, 2026-12-23 | First choice: large, active, an even line |
| Tabler Icons | MIT | 3.63.0, 2026-12-28 | Second choice: larger still, a little rounder |
| Phosphor | MIT | 2.0.8, 2024-02-01 | Six weights, but no release in almost three years |
| Iconoir, Heroicons | MIT | | Smaller sets, few audio icons |
| Material Symbols | Apache-2.0 | | Compatible, but looks like Google's products |
| **Remix Icon** | **Ruled out** | | Since January 2026 it has its own "Remix Icon License v1.0", which is not a standard open licence |

No set has signs for the AI states or for audio things such as a variant set or a bus. Those are drawn specially, on the chosen set's grid and line weight.

## What needs a person

1. **The choice of direction**, now.
2. **Approval of the finished system**, after step 3.
3. **Whether each mark reads at 16 px.** The scripts can render it. Reading is a human judgement.
4. **The stranger test** in Appendix B: someone who hasn't seen the project says, from the "AI working" mock-up, what is being changed and why.
5. **App icons on real systems**: the Dock, the Windows taskbar and a Linux launcher, looked at by someone on each.
6. **Two questions in decision 1**: "AGPL-3.0 only" or "or later", and whether commits made for the owner carry a sign-off.
7. **Committing the specification.** `docs/SPEC.md` and the two plans from other sessions are in the folder but not committed by this session.

## Risks

| Risk | Response |
|---|---|
| The chosen direction's signal colour is too close to a status colour | Checked for normal sight in step 1. Step 2 adds the colour blindness simulation for signal against status colours, not only for tracks |
| 12 track colours that stay distinct and all stay duller than the signal | The hardest part of step 2. If it can't be done at the chosen brightness, the track colours get a second cue, such as the routing lines in C |
| A mock-up drawn in HTML drifts from what the canvas timeline will draw | Tokens are generated as constants for the canvas from the same source, and M4's screenshot tests compare against these mock-ups |
| A typeface is dropped or relicensed upstream | Fonts are bundled at a pinned version with their licence text, so the copy in the repository stays valid |
