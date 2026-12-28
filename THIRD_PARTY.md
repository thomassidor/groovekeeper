# Third-party material

Everything in this repository that someone else made. Add an entry before adding the thing (SPEC section 14). `npm run check` fails when a bundled font has no entry here or no licence file beside it, when the icon folder has no licence file, when an npm dependency or a git submodule has no entry here, and when any npm package's licence is not on the accepted list in `scripts/check-licences.mjs`.

## Code

Versions and licences were read at the npm registry and each project's repository on 2026-12-28.

| Package | Version | Used for | Shipped in the app | Licence |
|---|---|---|---|---|
| typescript | 7.1.2 | Type checking | No | Apache-2.0 |
| vitest | 5.1.2 | Tests of the TypeScript packages | No | MIT |
| @types/node | 24.19.5 | Type checking of code that uses Node's own modules | No | MIT |
| saxes | 6.0.0 | Reading the XML of a Live Set in `packages/ableton-import` | Yes | ISC |
| xmlchars | 2.2.0 | Comes with saxes: which characters XML allows | Yes | MIT |

typescript, vitest and @types/node, with what they bring in themselves, are 86 packages on 2026-12-28, under MIT, Apache-2.0, MPL-2.0, ISC or BSD-3-Clause. None of them is shipped. The check reads each one's licence from `package-lock.json`.

saxes brings in xmlchars and nothing else. The saxes package on npm holds no licence file. Its licence text is the `LICENSE` file of [lddubeau/saxes](https://github.com/lddubeau/saxes) at the tag `v6.0.0`: ISC for saxes, and ISC for sax, which it was forked from. That text and the one in xmlchars' package must go into the app's licence notices when the app is packaged.

## Fonts

Both are under the SIL Open Font License 1.1, which allows bundling and redistribution. Neither declares a Reserved Font Name. Each folder holds the licence text copied from the typeface's own repository.

Files are the latin subsets published by [Fontsource](https://fontsource.org), fetched from jsDelivr at the pinned package version on 2026-12-28. Licences were read at the source repositories on the same day.

| Typeface | File in `packages/design/fonts/` | Package and version | Source repository | SHA-256 (first 16) |
|---|---|---|---|---|
| Space Grotesk | `space-grotesk/space-grotesk-latin-wght-normal.woff2` | `@fontsource-variable/space-grotesk` 6.0.1 | [floriankarsten/space-grotesk](https://github.com/floriankarsten/space-grotesk) | `c30bc6cc905be174` |
| Space Mono | `space-mono/space-mono-latin-400-normal.woff2` | `@fontsource/space-mono` 6.0.1 | [googlefonts/spacemono](https://github.com/googlefonts/spacemono) | `2b687c676afbfec1` |
| Space Mono | `space-mono/space-mono-latin-700-normal.woff2` | `@fontsource/space-mono` 6.0.1 | [googlefonts/spacemono](https://github.com/googlefonts/spacemono) | `271ed97e8756a058` |

The wordmark in `assets/brand/` is the word "Groovekeeper" set in Space Grotesk at weight 600 and turned into outlines by `scripts/brand/wordmark.py`. The outlines are a drawing made with the font, not the font itself.

The five other typefaces that were bundled for the directions page (Fraunces, Hanken Grotesk, Atkinson Hyperlegible Next and Mono, Inter) were removed when direction B was chosen. They are still in the history, at the tag `m1-directions`.

## Icons

| Set | Files | Version | Source | Licence |
|---|---|---|---|---|
| Lucide | `packages/design/icons/lucide/*.svg` (57 icons, unchanged) | `lucide-static` 1.96.0, fetched from jsDelivr on 2026-12-28 | [lucide-icons/lucide](https://github.com/lucide-icons/lucide) | ISC; the icons that come from Feather are MIT. Full text in `packages/design/icons/lucide/LICENSE` |

The files are kept as published. Where an icon is shown, it is drawn with square line ends and mitred joins, and rectangles lose their rounded corners (`docs/design.md`, Icons); that is a change to how it is drawn, which both licences allow.

The icons in `packages/design/icons/groovekeeper/` were drawn for this project and are under the project's licence.

## Tools used to make files, not bundled

| Tool | Used for | Licence |
|---|---|---|
| fontTools 4.69.1, with brotli | Reading the bundled Space Grotesk and writing the wordmark outlines (`scripts/brand/wordmark.py`, run once), and listing the characters the bundled fonts can draw (`scripts/fonts/glyphs.py`, run when a font file changes) | MIT |
| uharfbuzz 0.57.0 (HarfBuzz) | Placing the letters of the wordmark with the font's own kerning | Apache-2.0 for the binding, MIT-style for HarfBuzz |

They were installed in a temporary Python environment outside the repository. Nothing of them is in the repository or in the product.

## Methods and numbers taken from published work

| What | Where it is used | Source |
|---|---|---|
| Colour blindness simulation matrices (protanopia, deuteranopia, tritanopia at full severity) | `scripts/lib/color.mjs` | G. M. Machado, M. M. Oliveira, L. A. F. Fernandes, "A Physiologically-based Model for Simulation of Color Vision Deficiency", IEEE TVCG 15(6), 2009. Numbers read from the authors' page on 2026-12-28 |
| OKLab colour space | `scripts/lib/color.mjs` | Björn Ottosson, "A perceptual color space for image processing", 2020. Published by its author under the MIT licence and in the public domain |
| WCAG 2 contrast ratio | `scripts/lib/color.mjs` | W3C, Web Content Accessibility Guidelines 2.2 |
| Apple Icon Image format (element types, the run-length packing of small icons) | `scripts/lib/png.mjs` | Wikipedia, "Apple Icon Image format", read 2026-12-28. Not checked on a Mac yet |

## Licence texts

| Text | File | Source |
|---|---|---|
| GNU Affero General Public License 3.0 | `LICENSE` | https://www.gnu.org/licenses/agpl-3.0.txt, fetched 2026-12-28 |
