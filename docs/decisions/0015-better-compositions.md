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

- **In the brief**: none, a little, plenty, under the arrangement's choice. It starts at a little when the AI makes or improves the arrangement. With the arrangement kept it stands at none and cannot be picked yet: what it would switch on there, the transitions, is not built.
- **What it switches on today** is the part of "more in Arrange" that needs only rules: a section that comes back differs from the time before, and an intro, an ending or (with plenty) a breakdown is built from what is there. Doubling a take left and right is not in it yet: it needs a track for the second take and a measure of how tight two takes are.
- **The model is told** what the pick means in the Arrange stage's instructions (`prompts/v3`), and the stage's check names each section that plays just what the one before it of its kind played: the same recordings at the same places, for as long. The check is said and not held against the stage.
- **In numbers**, until the owner says otherwise: a little is one change to a section that comes back, plenty is one or two.

## What it costs

- 24 pixels of the timeline's height.
- Before the Mix stage the line is of the raw balance, and can look rougher than the song will be.
- In a song with changes of time signature nothing is known here: the project has one signature.

## Mine, and the owner's to change

The band's height and that the rows were not made lower for it; the scale; that the section's loudness stands in place of its bar number and not beside it; that "as it was" stays until the stage is approved, for every stage and not only Arrange. Of the flair pick: what a little and plenty mean in numbers, that the first of "more in Arrange" was built before the transitions, and that the pick cannot be set while the arrangement is kept until the transitions are there.
