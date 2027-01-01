// The colour each track of a project is shown in: the name of one of the design's track colours, "01" to "12" or
// "neutral" (packages/design/src/track-colour.ts).
//
// A colour the project keeps for a track (from Ableton, or set by a command) is shown as the nearest of the
// twelve. A track without one is shown in the colour of what it is, so that everything of the drums is one colour
// and the bass another: by the role of its part, and where that says nothing, by what its name says. An audio
// track of which nothing is known takes the next of the colours kept for those. The master is the sum of
// everything and stays neutral, as do a return (a room is not an instrument) and a bus whose name says nothing.
// Nothing here changes the project: it is how the window shows it.
import { roleOfName } from '../../../../packages/file-import/src/roles.ts';
import { roleColour, spareColour, trackColour } from '../../../../packages/design/src/track-colour.ts';
import type { Project } from '../../../../packages/protocol/src/generated.ts';

const memo = new WeakMap<Project, Map<string, string>>();

/** The colour name of every track of the project, by track id. */
export function trackColours(project: Project): Map<string, string> {
  const before = memo.get(project);
  if (before) return before;

  const roles = new Map(project.parts.map((part) => [part.id, part.role]));
  const colours = new Map<string, string>();
  let unknown = 0;
  for (const track of project.tracks) {
    let colour: string | null = null;
    if (track.colour !== null) colour = trackColour(track.colour);
    else if (track.kind !== 'master' && track.kind !== 'return') {
      const said = track.partId ? roleColour(roles.get(track.partId) ?? '') : null;
      colour = said ?? roleColour(roleOfName(track.name) ?? '');
      if (colour === null && track.kind === 'audio') colour = spareColour(unknown++);
    }
    colours.set(track.id, colour ?? 'neutral');
  }
  memo.set(project, colours);
  return colours;
}
