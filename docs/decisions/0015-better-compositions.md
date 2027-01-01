# 15. Better compositions: what the owner chose, and the energy line

2027-01-01. The owner went through how the app could make a song more than a balanced copy of its recordings: risers, small touches at the right moments, sections that differ. This is what they chose, in the order it is to be built, and how the first part was built.

## What the owner chose

1. **An energy line.** A thin band under the section names, always there: one line, the loudness of the whole song bar by bar.
2. **Transitions, as the second half of the Arrange stage.** At each change of section the AI measures how the energy shifts and proposes one move, from the song's own material first: a drop-out, a delay or reverb throw, a filter that opens or closes, a lift, a fill from a take that is not used, a reverse swell, a stutter. What it adds is on tracks of its own ("Flair"), so that one mute gives the song with and without. Each moment has a mark on the energy line and a card: play that spot, keep, drop, or try another.
3. **A pick in the brief for how much of this there is**: none, a little, plenty. A little to begin with; none when the arrangement is kept. With the arrangement kept and the pick not at none, Arrange does the transitions only.
4. **More in Arrange**, by the same pick: repeats that differ, a second take doubled left and right, a breakdown, intro or ending built from what is there.
5. **The owner's own folder of sounds** for risers and impacts, measured and sorted without a model. The app ships none of its own.
6. **Sounds the app makes**: a riser maker, then a glitch device, then a reverse swell. **This changes the SPEC's scope**, which kept sound sources out of version 1 (sections 1 and 13): the owner said yes to it, knowing that.

Still to be asked before they are built, since nobody has said yes to them: a command that reverses a clip; Arrange setting up effects, on the Flair tracks only; made sounds kept as a recipe and not as audio; the glitch device following the Flair mute; no sample used twice in a song; what "a little" and "plenty" are in numbers.

The owner added a move the same day, while the energy line was being built: **a tail**. Where the song goes from a loud section to a quiet one, a delay or a reverb rings on over the change and fades, so that the step down is not harsh. It is the throw's counterpart for a step down, used only where the step needs it, and it waits on the same question as the throw: whether Arrange may put a reverb or a delay on the Flair tracks.

## The energy line, as built

- **Where.** The ruler is now the sections with a band of 24 pixels under them, at both window sizes. The rows keep their height, so the smallest window shows 18 pixels less of the last track. The playhead runs over the band.
- **What is measured.** The engine's measurement of the mix says how loud each bar is (`bars` in the answer of `analyze.mix`): K-weighted as the integrated loudness is, but of the bar as it is, without the gate, which says little of two seconds. The window had the mix measured a moment after every change already; the line comes with that, and costs no render of its own.
- **The scale follows the song.** The loudest bar is at the top of the band, the quietest that sounds at its foot, and the band never spans less than 9 LU or more than 24: a flat song is drawn flat, and a quiet intro does not press the rest against the top. What is read off it is the shape, and the numbers are a section's loudness, said in its box where the pointer is.
- **As it was.** While the AI is at a stage, and until the user has given their word on it, the mix where that stage began is drawn dashed behind the line. It is the mix at the stage's checkpoint, which the engine has most often measured already. While the AI works the line is in its colour, as every other thing it is changing.
- **A field in an answer was added to the command layer** (`Analysis.bars`), and a comparison's two mixes are measured with it. No command was added or changed.

## The flair pick, as built so far

- **In the brief**: none, a little, plenty, under the arrangement's choice. It starts at a little when the AI makes or improves the arrangement. With the arrangement kept it starts at none; picked there, Arrange runs for the moments only.
- **What it switches on today** is the part of "more in Arrange" that needs only rules: a section that comes back differs from the time before, and an intro, an ending or (with plenty) a breakdown is built from what is there. Doubling a take left and right is not in it yet: it needs a track for the second take and a measure of how tight two takes are.
- **The model is told** what the pick means in the Arrange stage's instructions (`prompts/v3`), and the stage's check names each section that plays just what the one before it of its kind played: the same recordings at the same places, for as long. The check is said and not held against the stage.
- **In numbers**, until the owner says otherwise: a little is one change to a section that comes back, plenty is one or two.

## The moments, as built

The owner's answers of 2027-01-01 to eight questions: a new engine command to reverse a clip, yes; a reverb or delay on the Flair tracks only, yes; sounds the app makes kept as a recipe (no opinion: mine); samples may be used more than once in a song; a little is at most three moments at the biggest changes, plenty one at every change; the order of the work; and the sketch of the card, the marks and the pick, "ok".

- **The model says which move goes where; the app works out the commands.** `add_moment` takes a move, the section it leads into and the tracks. `packages/agent/src/moments.ts` builds the clips from the project as it stands, with the commands that take the move out again. So a moment is the same every time, and Keep, Drop and Bring back need no model.
- **Six moves**: drop-out, throw (echo or reverb), tail, fill, stutter, lift. The reverse swell waits for the engine's reverse command, and the filter sweep for automation written by a move.
- **A seventh, since 2027-01-01: the swell.** The owner said yes to the engine's reverse command ("1 yes"). `clip.setReversed` turns a clip round: it plays its piece of the file from the end to the start, keeps its place, length and stretch, and its fades are of what is heard. The clip holds `reversed: true`; a clip that plays the right way round does not have the field, so projects made before read as they did. This is an addition to the project format and to the command layer (SPEC section 18), made on the owner's word.
  - The reversed audio is made the way stretched audio is: once, from the clip's own recipe, into the project's cache folder, which can be deleted. Nothing is baked into the project. Turned round and not stretched, the samples are the file's own, in the other order.
  - A reversed clip is not cut or trimmed: which end a cut takes would have to be counted from the other end of its piece. The engine refuses with what to do instead (put it the right way round, cut, reverse again).
  - The swell takes what one track plays first in the section (a bar if nothing else is said, one to eight beats), puts it turned round on a Flair track so that it ends on the section's first beat, 3 dB under the sound itself, fading in over four fifths of its length. With "reverb" it sits on the Flair track with the long reverb. It is on the Flair tracks only, so the Flair mute covers it.
  - In the timeline a reversed clip's outline is drawn turned round, as it sounds.
- **An eighth: the double.** A second recording of a part is laid beside the one that plays in a section, on a track "Flair left" or "Flair right" (0.7 to its side), and the part's own track is panned as far to the other side for the section, with an eighth of a beat to get there and back.
  - **Tight enough is measured, not guessed.** The engine's outline of each recording (a level for every fiftieth of a second) gives where its sounds start: the level jumps up. The jumps of the two recordings are laid over each other. At least 0.5 alike (1 is the same) and at most 30 ms apart, or the double is refused with the numbers. A recording with no sound that starts (silence, a held note) can't be told, and is refused.
  - **The pan of the part's own track** is the one thing a double changes of the song's own, and the Flair mute does not cover it: muted, the part is heard alone on its side for that section. Dropping the moment puts it back. A track has one line of points for its pan, so the steps are worked out against that line when the moment goes in or out (`panSteps`), and two doubled sections on one track can be dropped in either order; when nothing of the line is off the track's own pan, the line goes.
  - **Known limit:** while a track has a doubled section its plain pan can't be set (the engine says so, and that the line's points are to be changed instead). A Mix stage that wants the part elsewhere has to write the line. A track the user leaves as it is is not doubled.
- **The user's sample folder, and a ninth move: the sample.** One folder, chosen in Settings under Sounds. The owner's words on it: no starter set, and a sound may be used more than once ("no, you can reuse").
  - **Measured by the engine, sorted without a model.** `sample.measure` reads a sound file anywhere on the computer and says how its level and its brightness move (twenty values a second), where its highest point is, and its key. It is new against SPEC's table of commands, needs no project and changes nothing. Only the user may ask: which files of the computer are read is not for an agent or an MCP client to say, and the engine refuses them.
  - **The kinds:** a sweep swells and falls away, with its top in the middle. An impact has its top at the start and dies away. A riser gets louder to the end, or brighter without getting quieter. A downer is the other way round. Anything else, and anything longer than a minute, is "other" and is not offered to the AI. The rules are in `packages/agent/src/samples.ts`, with made-up sounds that hold them.
  - **The user's word stays.** A kind the user sets in the list is kept through later scans. A file that has not changed (size and date) is not measured again. The list is the app's own (`sounds.json` in its data folder), not a project's; a folder holds up to 5000 sounds.
  - **The move** puts the sound on "Flair dry" with its highest point on the section's first beat. A riser whose run-up is within a quarter of whole bars is stretched to them. Its top is brought to 10 dB under full scale, and the mix takes it from there. A sound with a key the engine is sure of (0.6 or more) is used only where the song's key is the same, or the major or minor that shares its notes.
  - **Copied in when used:** the sound goes into the project's audio folder with `asset.import`, once, so a project does not depend on the folder. Nothing in the folder is written.
  - **Not offered from outside:** an MCP client gets no list of the user's sounds.
- **Sounds the app makes, and a tenth move: the made sound.** A riser, a downer, a sub drop or an impact, for a change the song has nothing of its own for.
  - **Made by the engine from a recipe.** `asset.make` is new against SPEC's table of commands. A recipe is five numbers: the kind, the length in seconds, how bright (0 to 1), the note of its tone in Hz (0: noise alone), and which noise. Noise or a note with overtones goes through a low-pass filter that opens or closes; a sub drop is one low note that falls, an impact a thump under a burst of noise. The code is the engine's own (`engine/src/made_sound.cpp`), with nothing from outside.
  - **The recipe is what the project keeps.** The asset carries it (`made`, a new field of an asset: the project format grows, and `schemaVersion` stays 1, as no build has been released). The same recipe gives the same samples, and a made sound whose file is gone is made again when the project is opened. The file sits in the project's audio folder beside the imported ones, so that everything that plays, draws and renders an audio file does the same with it.
  - **What the AI says is musical:** which of the four, over how many bars (1, 2, 4 or 8), dull, middle or bright, and whether a riser or a downer has a tone. The app turns that into the recipe: the bars at the tempo of that place, the song's key note (a sub drop and an impact follow the key by themselves), and a noise of its own for each change. The same recipe is not made twice.
  - **Where it goes:** a riser ends on the section's first beat; the other three begin on it, and are no longer than the section. On "Flair dry", its top 10 dB under full scale, as a sound of the user's.
  - **Known limit:** a made sound is as long as its bars were at the tempo when it was made. If the tempo is changed afterwards it is not made again, as a recording is not.
- **The Flair tracks** are made when the first move needs one: "Flair dry", "Flair echo" (a delay, all effect) and "Flair space" (a reverb, all effect), each playing into a bus named "Flair". They are known by their names.
- **What the Flair mute does not cover**: a drop-out, the cut under a stutter and a lift change the song's own clips. Dropping the moment puts them back, and Compare A/B gives the song with and without.
- **A moment is not taken back by a measurement.** The step in loudness into its section is measured before and with it and shown on the card; whether it is right is for the ear.
- **The limits are held in code**: one moment to a change of section; none, three, or one at each change by the pick. A track left as is is not cut: a drop-out plays around it and says so.
- **Where they are kept**: in the run's progress file beside the stages, not in the project's format. Going back to before Arrange empties the list, with the project.
- **Try another** drops the moment and runs Arrange again with the user's words, so it is there only while Arrange waits for the user's word.
- **With the arrangement kept**, the stage gets instructions of its own (`prompts/v3/moments.md`), no tool that changes a clip or a section, and none of the checks an arrangement has to pass.
- **In the window** the card stands in the list where the step that put the move in would, and the step is not listed a second time.

## What it costs

- 24 pixels of the timeline's height.
- Before the Mix stage the line is of the raw balance, and can look rougher than the song will be.
- In a song with changes of time signature nothing is known here: the project has one signature.

## Mine, and the owner's to change

The band's height and that the rows were not made lower for it; the scale; that the section's loudness stands in place of its bar number and not beside it; that "as it was" stays until the stage is approved, for every stage and not only Arrange. Of the flair pick: what a little and plenty mean in numbers, that the first of "more in Arrange" was built before the transitions, and, of the moments, everything under "The moments, as built" that is not the owner's answer: the six moves and their sizes, the three Flair tracks and their effects' settings, that a track left as is plays through a drop-out, that "Play it" starts two bars before, and that the AI's reason stands on the card after what the move does.
