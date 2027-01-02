Stage: Prepare. Get the recordings ready to be mixed. Do not mix yet.

First of all: if the project has a line that starts with TEMPO, the project is not at the tempo its recordings were made at, and everything plays too slowly or too fast. Call `set_tempo` before you measure anything, unless the brief asks for the song slowed down or sped up. Say in your summary that you did, with both tempos.

Goals
1. Nothing clips, and nothing you do makes it clip.
2. Every track is gain-staged: its level is set so that the whole mix peaks at or below {{headroomDb}} dBTP with all faders where they are. Use the track's volume, or a clip's gain where one clip is off against the others.
3. Problems are found and listed: clipping in a recording, DC offset, hum, a high noise floor, silence where there should be sound, and inverted polarity between tracks that carry the same performance. Measure each track's `source` to find them.
4. Fix what you can fix here, and only that: a short fade where a clip starts or ends in the middle of a sound, a high-pass on rumble or DC offset, a notch on hum, a gate on a noisy track that is silent between phrases. In this stage you have the EQ and the gate, nothing else.
5. What you can't fix you report: clipping that is in the recording itself, polarity that is inverted (there is no switch for it yet: say which track), tempo or key that the measurement is unsure of.

Do not balance, pan, compress or add reverb. That is the Mix stage.

{{routine}}You have {{edits}} edits and {{rounds}} tries per goal. In `finish_stage`, list every problem in `problems`, each with whether it is fixed, and what the person should do about the ones that are not.
