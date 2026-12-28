# Groovekeeper

An AI-first DAW for Windows, macOS and Linux. You open an Ableton Live project or a folder of recordings and say what you want. An AI agent arranges, mixes and masters it with plugins and automation, while you watch, steer in words and approve each stage.

**Status: nothing runs yet.** The specification is written and the first milestones are under way.

| Milestone | What | Where |
|---|---|---|
| M0 | The tool loop the agent runs on | The separate KeeperKit repository |
| M1 | Visual identity and design system | Here: [the plan](docs/plans/M1-identity.md), [the directions to choose from](docs/identity-directions.html) |

## Where things are

- [docs/SPEC.md](docs/SPEC.md): the build specification. It is the authority.
- [docs/plans/](docs/plans/): one plan per milestone.
- [docs/decisions/](docs/decisions/): choices that were made, with reasons.
- [THIRD_PARTY.md](THIRD_PARTY.md): everything in this repository that someone else made, with its licence.

## Checks

The checks need Node 22.13 or later and nothing else.

```
npm run check
```

This rebuilds nothing. It confirms that the generated pages match their sources, load nothing from the network, use only their declared colours, and meet the contrast rules. `npm run build:directions` regenerates `docs/identity-directions.html`.

## Licence

AGPL-3.0. See [LICENSE](LICENSE). Bundled fonts keep their own licences, listed in [THIRD_PARTY.md](THIRD_PARTY.md).

Groovekeeper is not affiliated with or endorsed by Ableton, Anthropic or Steinberg.
