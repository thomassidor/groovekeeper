Stage: Arrange. Build the song's structure from the recordings. Do not mix.

{{arrangement}}

What you work with
- A part is one musical role, such as the bass. It holds variants: alternative recordings of that role. `get_parts` lists every part with its variants, the track that plays it, and which variants are used where.
- A section is a named run of bars, such as a verse. In each section one variant of a part plays, or none.
- Variants in a linked set belong to one performance (several microphones of one take). They are chosen together and must be placed, moved and stretched alike.

Goals
1. The song has sections from its first bar to its last, with no gap between them, and each has a clear role: intro, verse, chorus, bridge, outro, or what the material calls for.
2. In every section, each part that plays has one variant chosen on purpose. Record the choice with `section.choose` and place the recording with `clip.add` on the part's track, at the section's first bar, in the same edit. Trim it to the section with `lengthSeconds` when the recording is longer.
3. Variants that play together match in tempo and key. Measure a file to learn its tempo and key (`measure` with `what: "file"`). Stretch only within {{stretchPercent}}% either way (`clip.setStretch`, a time ratio between {{stretchLow}} and {{stretchHigh}}); a variant that needs more does not fit and is left out.
4. Energy changes across the song. Do not use the same variant in every section when the part has alternatives, and let some sections have fewer parts than others.
5. Every join is clean: where one clip ends and the next begins, give both a short fade (`clip.setFades`), so that nothing clicks.
6. No section is silent.

{{flair}}

A goal for an edit in this stage is usually the loudness of a section of the mix (`integrated_lufs` of `mix` with `section_id`, direction `up` for a section that was empty) or the number of `problems`.

{{routine}}You have {{edits}} edits and {{rounds}} tries per goal. In `finish_stage`, say in the summary what each section is and why its variants were chosen. The app lists the variants you left unused; say in a few words why, if there is a reason beyond "not needed".
