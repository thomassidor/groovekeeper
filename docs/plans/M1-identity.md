# M1 plan: visual identity and design system

Status: **M1 is done.** The owner approved the finished system on 2026-12-28 ("Approve the system"; local tag `m1-approved`). No interface code was written in M1; it may begin now, in its own milestone.
Covers SPEC section 15 (M1) and Appendix B. Follows `M1-identity-outline.md`, which the owner has seen.

M1 produces designs, documents, tokens and icons. It produces no interface code.

## Where things stand

| # | Step | Result | State |
|---|---|---|---|
| 0 | Set up this repository | Local git repository on `main`, licence, README, `THIRD_PARTY.md`, first decision record, check scripts | Done |
| 1 | Directions | Three directions on one page, with a recommendation | Done. The owner chose **B, Offbeat**, as it stands |
| 2 | The system | [`docs/design.md`](../design.md), [`docs/identity.html`](../identity.html), `assets/brand/`, `packages/design/` | Done |
| 3 | Mock-ups | 14 screens, each at 1280 x 800 and 1920 x 1080, in `docs/identity.html` | Done. **Approved by the owner, 2026-12-28** |

## What I read and checked first

- `docs/SPEC.md` in full, and `docs/design.md` in `thomassidor/panelkeeper` (current `main`) for the way of working. Its look is not reused: no teal, no mint, neither of its typefaces.
- Typeface and icon licences at their own repositories, on 2026-12-28 (tables below). Nothing is taken from memory.
- Tool versions here: Node 24.22, git 2.56. The scripts need Node 22.13 or later, the same floor as KeeperKit.

## Step 0: repository (done)

Decisions and their reasons are in [`docs/decisions/0001-repository-setup.md`](../decisions/0001-repository-setup.md). In short: a local repository with no remote; `Ableton Projects/` ignored as the first entry of `.gitignore`; LF line endings everywhere; checks as dependency-free Node scripts behind `npm run check`.

**CI is not set up**, because there is no remote to run it on. When there is one, the workflow runs `npm run check` on Windows, macOS and Linux. Nothing else needs writing.

## Step 1: directions (done)

Three directions, one for each starting point in Appendix B: A, Lacquer (the groove as a line); B, Offbeat (the groove as rhythm: nine beats on a grid, one of them late; lime on graphite; Space Grotesk and Space Mono); C, Keeper (lines meeting in one). Each had its idea, mark, colours, typefaces, AI state signs and the same mock-up of the main window during a mix.

**The owner chose B on 2026-12-28:** "Let's go with b. Go for next phase." B as it stands, not a mix.

The directions page and the other directions' typefaces were then removed, as planned. They are in git history at the local tag `m1-directions` (`git show m1-directions:docs/identity-directions.html`). How that page was made is in [decision 2](../decisions/0002-directions-page.md).

## Step 2: the system (done)

The rules and 19 numbered decisions are in [`docs/design.md`](../design.md). What was made:

| Part | Where | Made by |
|---|---|---|
| Tokens: 110 of them, each with a sentence saying what it is for | `packages/design/tokens.json`, with generated `tokens.css` and `tokens.ts` | `packages/design/build.mjs` |
| Track colours: 12 and a neutral | In the tokens | A seeded search, `scripts/tracks/find.mjs`; the rule for colours from Ableton is `scripts/tracks/nearest.mjs` |
| The mark in five variants, the wordmark, the lockup | `assets/brand/` | `scripts/brand/`, from numbers |
| App icons: `.icns`, `.ico`, PNG from 16 to 512, SVG | `assets/brand/app-icon/` | `scripts/brand/build.mjs`, with a PNG, ICO and ICNS writer in `scripts/lib/png.mjs`. No rasteriser was added: the mark is squares, so the script draws it itself |
| Typefaces: Space Grotesk and Space Mono, SIL OFL 1.1 | `packages/design/fonts/` | Bundled with their licence texts |
| Icons: 57 from Lucide 1.96.0, as published, and eight AI state signs of our own | `packages/design/icons/` | |
| The page | `docs/identity.html`, one file of about 1.2 MB that needs no network | `scripts/identity/` |

`npm run build` regenerates all generated files. They are committed, and `npm run check` fails if one is stale.

## Step 3: mock-ups (done)

Fourteen screens, each at 1280 x 800 and 1920 x 1080, with one made-up song ("Harbour Lights", 14 tracks, 92 bars) used throughout so they read as one session:

1. Welcome, and first run without a signed-in Claude CLI.
2. Import from Ableton, the check table, the import report.
3. Brief and mode.
4. The main window: idle, AI working, waiting for approval, A/B, after a plugin crash, at a plan limit.
5. Export.
6. Settings.

In the page, each screen has a link that opens it alone at its real size.

The mock-ups are built from the same component drawings as the gallery in the page. They are HTML and CSS for looking at, not code the app imports.

### What was checked, and how

| Check | How | Result |
|---|---|---|
| Text at least 4.5 : 1, signs and outlines at least 3 : 1 | `check-contrast`: 174 colour pairs from the tokens, including clips on tinted lanes | Passes. The closest is a bus waveform on a measured lane at 3.24 (needs 3). Two pairs failed at first and the bus waveform was made stronger |
| The same, on the rendered page | A script in the browser over all 3,453 pieces of text: its colour against the ground behind it | None under 4.5 : 1, including text that is switched off |
| Track colours under colour blindness | `check-tracks`: OKLab distance between every pair, for normal sight and three simulations | Closest pairs: normal 0.099, protanopia 0.060, deuteranopia 0.060, tritanopia 0.075 (limits 0.09 and 0.05). A simulation, not a test with people |
| The mark at 16 px, in one colour, on light and dark | `check-brand`: at 16 px the squares sit on whole pixels with gaps of at least a pixel, the late square is further away than the others, the picture is three flat colours, and the mark has 3 : 1 on dark and on light | Passes. **Whether it reads is a person's call** |
| `identity.html` uses only the tokens | `check-identity`: every colour in the file is a token; every font size and family is a token variable | Passes: 41 colours, 7 sizes, 2 families. The colour-blindness figure shows computed colours and is the one region left out |
| The same, on the rendered page | A script in the browser read the size and family of every piece of text | Seven sizes (11, 12, 13, 16, 20, 28, 40), two families, all fonts loaded |
| Every component and state in a screen is in the system | `check-identity` compares the classes used in the screens with those in the gallery | Passes: 135 components and states. It caught the timeline missing from the gallery, which was added |
| The signal colour only where the AI works | `check-identity`: no screen but "AI working" may contain it | Passes. It led to one change: the mark in the top bar is one colour, and its late square lights up only while the AI works |
| The page loads nothing and shows no font that isn't bundled | `check-identity`: no outside address; every character is one both typefaces can draw | Passes |
| Each check can fail | The page's source was given one mistake of each kind for a moment (a colour, a font size, a family, the font shorthand, an outside address, a character the fonts lack, a state the gallery lacks, the signal colour on the welcome screen, a stale file) and `check-identity` was run | All nine were reported. The source was then restored |
| Layout at both sizes | All 14 screens looked at in a browser at 1280 x 800; at 1920 x 1080 the main window in five of its six states, settings and import. A script looked for anything that overflows or is cut off, in all 28 | Several things were cut off and were fixed. None left. No sideways scrolling |
| Generated files are up to date | All five checks regenerate and compare | Passes |

### Not done, or not verified

- **The `.icns` has not been opened on a Mac**, and no icon has been seen in a real Dock, taskbar or launcher. The files were read back by the script that wrote them.
- **The stranger test has not been done.** It needs a person who has not seen the project.
- **The rule for Ableton's colours has not been tried on a real Live Set.** Nothing in `Ableton Projects/` was read.
- At 1920 x 1080, the welcome, first run, check, report, brief, export and A/B screens were checked by script for overflow but not looked at one by one.
- Motion is specified in words and durations. Only the pulsing sign is animated in the page.
- No CI: there is still no remote.

## Shortlists

### Typefaces

All SIL Open Font License 1.1, with no Reserved Font Name declared. Licence text read at each repository on 2026-12-28. **Only the two typefaces of direction B are still in the repository**; files and versions are in `THIRD_PARTY.md`.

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

Licences read at each repository on 2026-12-28. **Lucide was chosen** ([design.md](../design.md), decision 13).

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

1. ~~Approval of the finished system.~~ Given on 2026-12-28. The points below stay open and do not block the next milestone.
2. **Whether the mark reads at 16 px.**
3. **The stranger test** in Appendix B: someone who hasn't seen the project says, from the "AI working" screen, what is being changed and why.
4. **App icons on real systems**: the Dock, the Windows taskbar and a Linux launcher.
5. **Two questions in decision 1**, still open: "AGPL-3.0 only" or "or later", and whether commits made for the owner carry a sign-off.
6. **Committing the specification.** `docs/SPEC.md` and the two plans from other sessions are in the folder but not committed by this session.
7. **A GitHub repository.** Everything is local. Creating a remote is the owner's decision.

## Risks

| Risk | Response |
|---|---|
| The signal colour is too close to a status colour | Checked in `check-tracks` for normal sight and three simulations. The closest is the signal against amber under deuteranopia, 0.077 (limit 0.05). A status colour also always has a sign and a word |
| 12 track colours that stay distinct and all stay duller than the signal | Done by a search; the check holds the limits. A track is also always a name and a row |
| A mock-up drawn in HTML drifts from what the canvas timeline will draw | Tokens are generated as constants for the canvas from the same source, and M4's screenshot tests compare against these mock-ups |
| A typeface is dropped or relicensed upstream | Fonts are bundled at a pinned version with their licence text, so the copy in the repository stays valid |
