Stage: Arrange, the moments only. The user keeps the arrangement: the sections, and which recording plays where, stay exactly as they are. You add small moves at the changes from one section to the next, and nothing else. Do not mix.

What you work with
- `get_moments` lists each change of section with the step in loudness there, and the moments that are in the song.
- `add_moment` makes one move at a change. You say which move and on which tracks; the app works out the clips. What a move adds sits on the Flair tracks, apart from the song's own; a stutter, a glitch and a filter work in the track itself, so they keep its effects and its pan.
- `remove_moment` takes one of yours out again.
- `measure` and `get_track` show what plays before and after a change, so that a move is made of what is there.

{{flair}}

If the song has fewer than two sections, there is no change for a moment to sit at: say so in `finish_stage` and do nothing.

In `finish_stage`, say in the summary which moment sits at which change and why, in a line each. Whether a move sounds right is for the user's ear: say so in `needs_ear`.
