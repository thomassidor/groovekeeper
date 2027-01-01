# Third-party material

Everything in this repository that someone else made. Add an entry before adding the thing (SPEC section 14). `npm run check` fails when a bundled font has no entry here or no licence file beside it, when the icon folder has no licence file, when an npm dependency or a git submodule has no entry here, and when any npm package's licence is not on the accepted list in `scripts/check-licences.mjs`.

## Code

Versions and licences were read at the npm registry and each project's repository on 2026-12-28. Those of react, react-dom, scheduler, vite, @vitejs/plugin-react, @types/react and @types/react-dom on 2026-12-29.

| Package | Version | Used for | Shipped in the app | Licence |
|---|---|---|---|---|
| typescript | 7.1.2 | Type checking | No | Apache-2.0 |
| vitest | 5.1.2 | Tests of the TypeScript packages | No | MIT |
| @anthropic-ai/sdk | 1.25.0 | The calls to the Claude API when the user runs the AI on their own API key instead of their Claude Code | Yes | Apache-2.0 |
| electron | 45.8.2 | The app's shell: Chromium and Node in one program | Yes | MIT. It ships Chromium and Node with their own notices (`LICENSES.chromium.html`), which go out with the app |
| playwright-core | 1.66.1 | Drives the app in tests | No | Apache-2.0 |
| keeperkit | 0.12.0 | The agent's tool loop, on the Claude Code CLI's own login. Installed from its release tarball on GitHub, pinned by the lock file's checksum. No dependencies of its own | Yes | MIT |
| @types/node | 24.19.5 | Type checking of code that uses Node's own modules | No | MIT |
| saxes | 6.0.0 | Reading the XML of a Live Set in `packages/ableton-import` | Yes | ISC |
| xmlchars | 2.2.0 | Comes with saxes: which characters XML allows | Yes | MIT |
| react | 19.3.1 | The window's interface (SPEC section 3) | Yes, built into the window's page | MIT |
| react-dom | 19.3.1 | Puts React's components on the page | Yes, built into the window's page | MIT |
| scheduler | 0.28.0 | Comes with react-dom: when it does its work | Yes, built into the window's page | MIT |
| vite | 8.4.6 | Builds the window's page from its sources. vitest already brought this same version | No | MIT. Its package carries the notices of what is bundled into it (`LICENSE.md`) |
| @vitejs/plugin-react | 6.4.0 | Lets Vite build React's JSX | No | MIT |
| @types/react | 19.3.4 | Type checking of the window's code | No | MIT |
| @types/react-dom | 19.3.0 | Type checking of the window's code | No | MIT |
| electron-builder | 26.18.0 | Makes the installers: puts the app, Electron and the engine together, as a Windows installer, an AppImage and a .deb. Read at the npm registry on 2026-12-31 | No. It is a build tool; what it puts around the app on Windows is NSIS (zlib/libpng licence), and on Linux the AppImage runtime (MIT) | MIT |

What these bring in themselves is under MIT, Apache-2.0, MPL-2.0, ISC, BSD-3-Clause BSD-2-Clause, Unlicense, 0BSD or CC0-1.0, or, for packages that only help to download Electron or to make the installers and are not shipped, the Blue Oak Model License 1.0.0 (graceful-fs and others), the Python Software Foundation's licence (argparse) or the WTFPL (truncate-utf8-bytes). The check reads each one's licence from `package-lock.json` and prints the count.

saxes brings in xmlchars and nothing else. The saxes package on npm holds no licence file. Its licence text is the `LICENSE` file of [lddubeau/saxes](https://github.com/lddubeau/saxes) at the tag `v6.0.0`: ISC for saxes, and ISC for sax, which it was forked from. That text and the one in xmlchars' package must go into the app's licence notices when the app is packaged.

## Engine

Built into the engine program. Licences were read in each project's own files at the pinned commit on 2026-12-28.

| What | Version | Where | Licence used |
|---|---|---|---|
| Tracktion Engine | v3.2.0 | git submodule `engine/external/tracktion_engine` | GPL-3.0-or-later (it is also offered commercially) |
| JUCE | 8.0.6, commit `19edd53`, the one Tracktion Engine v3.2.0 pins | its submodule `modules/juce` | AGPL-3.0 (it is also offered commercially) |
| Steinberg VST3 SDK | 3.7.12 | bundled inside JUCE, `modules/juce_audio_processors/format_types/VST3_SDK` | GPL-3.0, one of the two it offers. From 3.8 the SDK is MIT; JUCE 8.0.6 doesn't have that one yet |
| Boost (Beast and Asio, and the Boost headers they use) | 1.93.0 | fetched by CMake as `boost_headers`, checksum pinned; headers only, built into the program | BSL-1.0 |
| JSON for Modern C++ (nlohmann) | 3.12.0 | fetched by CMake as `nlohmann_json`, checksum pinned; built into the program | MIT |
| JSON schema validator (pboettch) | 2.4.1, commit `9abddfa` | fetched by CMake as `json_schema_validator`, pinned by its commit; built into the program | MIT |
| Rubber Band Library (Particular Programs) | 4.0.0, commit `1d95888` | fetched by CMake as `rubberband`, pinned by the commit of its tag v4.0.0; built into the program from its single source file | GPL-2.0-or-later |
| Catch2 | 3.16.1 | fetched by CMake as `Catch2` when the tests are built; not in the program | BSL-1.0 |

AGPL-3.0 section 13 allows combining with GPL-3.0 code, so the three fit the project's licence.

### Changes to JUCE and Tracktion Engine

The build applies the patch files in `engine/patches` to the pinned JUCE (`juce-*.patch`) and the pinned Tracktion Engine (`tracktion-*.patch`) before compiling them. Their source in the submodules is otherwise as their makers published it.

| Patch | What it changes | Where it comes from |
|---|---|---|
| `juce-8.0.6-vst3-run-loop-linux.patch` | On Linux, the VST3 host's callback for a plugin's file descriptor no longer touches its table of handlers after that table is gone. Without it the engine crashed when a plugin was taken away while two of its descriptors were ready. | The same fix is in later JUCE (read in JUCE 9.0.7, `juce_VST3PluginFormatImpl.h`, on 2026-12-29). Written here against 8.0.6. To be dropped when Tracktion Engine pins a JUCE that has it. |
| `tracktion-3.2.0-render-latency-offset.patch` | When a render holds an effect that is late (such as our saturation, 76 samples), Tracktion drops that many samples at the start of the file. It dropped them from the wrong end of the first block: the file began with the first block's start, which is silence, and lost that many samples at the block's end. One line in `tracktion_NodeRenderContext.cpp`: the buffer that is written now starts where the block that was asked for starts. Found by a test that renders a late effect and compares every sample. | Ours, written against 3.2.0. The same line was in Tracktion Engine's `develop` branch on 2026-12-29, so it has not been fixed there. Not yet reported to its makers. To be dropped when a pinned Tracktion Engine has a fix. |

### Libraries bundled inside Tracktion Engine and JUCE

Read one by one on 2026-12-28, each in its own licence file or the licence lines at the top of its source, at the pinned commits. "In the engine" says whether this build compiles it in.

Inside Tracktion Engine v3.2.0 (`modules/3rd_party`, `modules/tracktion_graph/3rd_party`, `modules/tracktion_engine/3rd_party`):

| Library | Licence as read | In the engine |
|---|---|---|
| choc | ISC | Yes |
| crill | BSL-1.0 | Yes |
| expected (tl::expected) | CC0-1.0 (public domain dedication) | Yes |
| libsamplerate | BSD-2-Clause | Yes |
| magic_enum | MIT | Yes |
| nanorange | BSL-1.0 | Yes |
| MPMCQueue (rigtorp) | MIT | Yes |
| rpmalloc | Public domain | Yes |
| concurrentqueue (moodycamel) | BSD-2-Clause | Yes |
| lightweightsemaphore | zlib | Yes |
| farbot | MIT | Yes |
| doctest | MIT | No: only in Tracktion's own tests |
| SoundTouch | LGPL-2.1-or-later | No: `TRACKTION_ENABLE_TIMESTRETCH_SOUNDTOUCH=0` |
| Airwindows plugins | Not read: the folder holds no licence file | No: `TRACKTION_AIR_WINDOWS` is 0. To be read if it is ever switched on |

Inside JUCE 8.0.6, as listed in JUCE's own `LICENSE.md` and read in each folder. Only what the engine's modules use is built in:

| Library | Licence as read | In the engine |
|---|---|---|
| zlib | zlib | Yes (`juce_core`) |
| FLAC | BSD-3-Clause (Xiph.Org) | Yes (`juce_audio_formats`) |
| Ogg Vorbis | BSD-3-Clause (Xiph.Org) | Yes (`juce_audio_formats`) |
| jpeglib | Independent JPEG Group licence: use is free, the documentation has to say the IJG code is used | Yes (`juce_graphics`) |
| pnglib | PNG Reference Library License version 2 | Yes (`juce_graphics`) |
| HarfBuzz | "Old MIT" | Yes (`juce_graphics`) |
| SheenBidi | Apache-2.0 | Yes (`juce_graphics`) |
| PreSonus extensions (`pslextensions`) | Public domain | Yes (`juce_audio_processors`) |
| LV2, AAX, AudioUnitSDK, Oboe, Box2D, GLEW, CHOC with QuickJS (in `juce_javascript`) | ISC, Avid or GPL-3.0, Apache-2.0, Apache-2.0, zlib, BSD and MIT, ISC and MIT | No: those formats and modules are not built |

All of the licences in the "Yes" rows can be combined with AGPL-3.0. Three things follow for a release:

- The app's "about" text and this file have to carry the notices these licences ask for: the copyright lines of the BSD, MIT, ISC, zlib, Apache and BSL libraries, and the sentence the IJG licence asks for.
- Apache-2.0 code (SheenBidi) fits GPL-3.0 and AGPL-3.0, not GPL-2.0. The project is AGPL-3.0, so that is fine.
- JUCE's own MP3 decoder and its LAME writer are switched off by default and stay off.
- MP3 files are read by the decoder that Windows (Windows Media) and macOS (Core Audio) bring along. Nothing of it is bundled. On Linux, and on a Windows "N" edition without the media pack, MP3 files are refused.

Time stretch is done with the Rubber Band Library, called by the engine itself (`engine/src/stretch.cpp`). Tracktion's own time stretch stays off in this build (`TRACKTION_ENABLE_TIMESTRETCH_*=0`), and Elastique, which is proprietary, with it.

- Rubber Band is under GPL-2.0-or-later, which can be combined with AGPL-3.0. Its makers also sell it under a commercial licence, and say that it may not go through an Apple App Store without one. Groovekeeper uses the GPL, and is not planned for an app store.
- It is built from `single/RubberBandSingle.cpp` with its own FFT and its own resampler, on all three systems alike. The code it carries from others (KissFFT, Speex, the Pommier maths functions, getopt) is not built, and neither are the libraries it can be linked to (FFTW, libsamplerate, Intel IPP, vDSP).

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
| The 70 colours of Ableton Live's track palette, by Live's number | `packages/ableton-import/src/live-colours.ts` | Measured from a picture of Live 10's palette and listed in github.com/danhemerlein/ableton-colors (`colors.json`, read 2027-01-01; that repository names no licence). Only the 70 colour values were taken, as facts about Live, in Live's own order; none of its code, names or layout. Live itself does not publish the values |

## Licence texts

| Text | File | Source |
|---|---|---|
| GNU Affero General Public License 3.0 | `LICENSE` | https://www.gnu.org/licenses/agpl-3.0.txt, fetched 2026-12-28 |
