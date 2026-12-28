# Groovekeeper

An AI-first DAW for Windows, macOS and Linux. You open an Ableton Live project or a folder of recordings and say what you want. An AI agent arranges, mixes and masters it with plugins and automation, while you watch, steer in words and approve each stage.

**Status: nothing runs yet.** The specification is written and the first milestones are under way.

| Milestone | What | Where |
|---|---|---|
| M0 | The tool loop the agent runs on | The separate KeeperKit repository |
| M1 | Visual identity and design system | Here: [the rules](docs/design.md), [the page that shows them, with every screen](docs/identity.html), [the plan](docs/plans/M1-identity.md). Done: approved by the owner on 2026-12-28 |

## Where things are

- [docs/SPEC.md](docs/SPEC.md): the build specification. It is the authority.
- [docs/design.md](docs/design.md): the design system's rules and decisions. [docs/identity.html](docs/identity.html) shows them; open it in a browser, it needs no network.
- [packages/design/](packages/design/): the design tokens (one JSON file, with generated CSS variables and TypeScript constants), the fonts and the icons.
- [packages/ableton-import/](packages/ableton-import/): reads an Ableton Live Set and reports what it holds. A probe for M2, not the importer.
- [assets/brand/](assets/brand/): the mark, the wordmark and the app icons.
- [docs/plans/](docs/plans/): one plan per milestone.
- [docs/decisions/](docs/decisions/): choices that were made, with reasons.
- [THIRD_PARTY.md](THIRD_PARTY.md): everything in this repository that someone else made, with its licence.

## Checks

The checks need Node 22.13 or later and nothing else.

```
npm run check
```

This rebuilds nothing. It confirms that the generated files match their sources, that the identity page loads nothing from the network and uses only the tokens, that colours meet the contrast rules, and that the track colours stay apart under colour blindness. What each check covers is listed in [docs/design.md](docs/design.md).

`npm run build` regenerates the tokens, the brand files and `docs/identity.html` from their sources. Edit the sources, never the generated files.

The TypeScript packages need `npm ci` first. Then:

```
npm run typecheck
npm test
```

## Licence

AGPL-3.0. See [LICENSE](LICENSE). Bundled fonts and icons keep their own licences, listed in [THIRD_PARTY.md](THIRD_PARTY.md).

Groovekeeper is not affiliated with or endorsed by Ableton, Anthropic or Steinberg.
