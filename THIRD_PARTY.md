# Third-party material

Everything in this repository that someone else made. Add an entry before adding the thing (SPEC section 14). `npm run check` fails when a bundled font has no entry here or no licence file beside it.

There are no code dependencies yet: the check and build scripts use only Node's standard library.

## Fonts

All are under the SIL Open Font License 1.1, which allows bundling and redistribution. None declares a Reserved Font Name. Each folder holds the licence text copied from the typeface's own repository.

These are **candidates** for the identity directions (M1 step 1). When the owner has chosen a direction, the chosen ones move to `packages/design/` and the rest are removed.

Files are the latin subsets published by [Fontsource](https://fontsource.org), fetched from jsDelivr at the pinned package version on 2026-12-28. Licences were read at the source repositories on the same day.

| Typeface | File in `docs/identity-directions/fonts/` | Package and version | Source repository | SHA-256 (first 16) |
|---|---|---|---|---|
| Fraunces | `fraunces/fraunces-latin-opsz-normal.woff2` | `@fontsource-variable/fraunces` 6.0.2 | [undercasetype/Fraunces](https://github.com/undercasetype/Fraunces) | `3b28c4757f906874` |
| Hanken Grotesk | `hanken-grotesk/hanken-grotesk-latin-wght-normal.woff2` | `@fontsource-variable/hanken-grotesk` 6.0.1 | [marcologous/hanken-grotesk](https://github.com/marcologous/hanken-grotesk) | `d13336905b9d4300` |
| Space Grotesk | `space-grotesk/space-grotesk-latin-wght-normal.woff2` | `@fontsource-variable/space-grotesk` 6.0.1 | [floriankarsten/space-grotesk](https://github.com/floriankarsten/space-grotesk) | `c30bc6cc905be174` |
| Space Mono | `space-mono/space-mono-latin-400-normal.woff2` | `@fontsource/space-mono` 6.0.1 | [googlefonts/spacemono](https://github.com/googlefonts/spacemono) | `2b687c676afbfec1` |
| Space Mono | `space-mono/space-mono-latin-700-normal.woff2` | `@fontsource/space-mono` 6.0.1 | [googlefonts/spacemono](https://github.com/googlefonts/spacemono) | `271ed97e8756a058` |
| Atkinson Hyperlegible Next | `atkinson-hyperlegible-next/atkinson-hyperlegible-next-latin-wght-normal.woff2` | `@fontsource-variable/atkinson-hyperlegible-next` 6.0.0 | [googlefonts/atkinson-hyperlegible-next](https://github.com/googlefonts/atkinson-hyperlegible-next) | `0a86f2809c02d36f` |
| Atkinson Hyperlegible Mono | `atkinson-hyperlegible-mono/atkinson-hyperlegible-mono-latin-wght-normal.woff2` | `@fontsource-variable/atkinson-hyperlegible-mono` 6.0.0 | [googlefonts/atkinson-hyperlegible-next-mono](https://github.com/googlefonts/atkinson-hyperlegible-next-mono) | `98129880b10eb55d` |
| Inter | `inter/inter-latin-wght-normal.woff2` | `@fontsource-variable/inter` 6.0.1 | [rsms/inter](https://github.com/rsms/inter) | `547e20084dd8c790` |

Inter is the text face of the directions page itself, so that the page's own words don't favour a direction. It is also a candidate.

## Licence texts

| Text | File | Source |
|---|---|---|
| GNU Affero General Public License 3.0 | `LICENSE` | https://www.gnu.org/licenses/agpl-3.0.txt, fetched 2026-12-28 |
