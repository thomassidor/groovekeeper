# Using Groovekeeper

This is how the app works today. Its tests run with a scripted model standing in for the AI. The stages have also run on a real model on real songs, in the window on Windows with a script pressing its buttons; see the README for what has and has not been tried for real.

## Bring a song in

From the welcome page, open one of:

- **An Ableton Live Set.** It is read where it is and nothing in it is changed. Tracks, clips, tempo, sends and locators come across. Clips in Session View and in take lanes become variants: alternative recordings the AI can choose from. A report says what came across and what did not.
- **A folder of recordings.** Files are grouped into parts by their folders and names (`Bass/take 1.wav`, `Bass/take 2.wav`). You correct the table before anything is made.

The result is a project in a folder of its own. Your recordings are copied into it.

**Opening it again.** The welcome page lists the projects that were open. In the project's folder there is also a file named after the project, ending in `.groovekeeper`: a double-click on it opens the project in the app, also while the app is running on another project. (If the AI is at work there, the app says so and stays where it is.) The file holds nothing of the project; it only says which folder to open. The installer tells the system about such files and puts a shortcut on the desktop. For a copy that runs from the source folder on Windows, `node scripts/register-windows.mjs` does both, and with `--remove` takes them away.

## Say what you want

The panel on the right is the AI's. Open the brief:

- **What you want**, in your own words.
- **Staged** or **Just finish it**. Staged stops after every stage for your yes.
- **The arrangement**: keep it, improve it, or build a new one. A project with nothing on the timeline starts out with a new one.
- **Flair**: how much the AI adds in Arrange beyond putting the song in order. *None*: nothing. *A little*: up to three moments where the song changes most, and a section that comes back differs from the time before in one thing. *Plenty*: a moment at each change of section where one helps, and more of the rest. It starts at a little. With the arrangement kept it starts at none; pick it there and Arrange adds the moments and nothing else.
- **Master for**: streaming, loud, dynamic, or your own loudness and ceiling.

Which tracks the AI must leave alone is not chosen here but in the timeline, where you can see and hear them: the **As is** switch on each track's row. Do it before you write the brief, or at any time later. The brief page says which tracks are left as is.

## The stages

1. **Prepare**: levels are brought in line, so that the mix has room. If the project is not at the tempo its recordings were made at (a Set saved at 84 while the music was played at 120), Prepare first puts the project at the recordings' tempo, and says so. Every clip stays on its bar; you can undo it like any step.
2. **Arrange**: sections, and which variant of each part plays in them. Left out when you keep the arrangement, unless you picked flair: then it adds the moments only.
3. **Mix**: balance, EQ, compression, space.
4. **Master**: loudness and ceiling, on the master track only.

Every edit has a reason you can read, and a goal that is measured before and after. An edit that made its goal worse is reverted. After a stage the panel says what was reached, what could not be, and what needs your ear.

The top of the panel says in one line where the work stands and what you can do now, with one button for it: "Mix is done. Listen, then approve." A stage you have approved becomes one line in the list ("Mix · 23 edits kept, 1 reverted"). Press it to fold out every step of it, with its reason, what was measured, and Show and Undo.

You can:

- **Approve**, or write what you want changed: the stage then runs again with your words.
- **Stop** at any time. Nothing is lost.
- **Go back** to before a stage.
- **Compare A/B**: the project as it was before a stage against now, at matched loudness.
- **Undo** a single step from the list.
- **Write a note at a place in the song**: right-click the place in the timeline (or press C where playback stands, or the "Note" button). The note is put in the field where you write to the AI, with its bar, time and track in front, and is sent from there.
- **Write a note over a stretch**: drag across a track's lane to pick bars of that track, or right-click a section's name for the whole section (of the picked track, or of the whole song when none is picked). The note then begins like this: On "Guitar", in Chorus 2 (bars 49 to 56): less intrusive.

The AI never plays, exports, undoes history or unlocks a track. Those are yours.

### Moments

A moment is one small move where one section goes into the next, made from the song's own recordings:

- **Drop-out**: everything stops for a beat or a bar, so that the next section lands harder.
- **Throw**: the last bit of one track rings on in an echo or a reverb.
- **Tail**: into a quieter section, the last beat or bar rings out in reverb, so that the loud one does not just stop.
- **Fill**: a recording that is used nowhere plays for a bar or two.
- **Stutter**: one track repeats a short slice, in the track itself.
- **Swell**: what a track plays first in the new section, a voice's first word or a hit, is turned round and swells up to its entry.
- **Lift**: a few tracks play a little louder through the section.
- **Double**: a second recording of a part plays beside the first through the section, one to the left and one to the right, so the part gets wide. Only where the two are played tightly: the app compares them first.
- **Sample**: one of your own sounds, from your sample folder, with its loudest point on the section's first beat. A riser is stretched a little so that it leads up over whole bars.
- **Glitch**: the last beat or bar of one to four tracks goes through a glitch device in each track: it repeats a short slice, slows to a standstill like a tape that is stopped, or gets coarse and gritty.
- **Filter**: the last bar or two of one to four tracks goes through a filter in each track that closes, so they get duller and duller until the section lands, or opens, so they begin dull and clear up into it.
- **Made sound**: a riser, a downer, a sub drop or an impact that Groovekeeper makes itself, where the song has nothing of its own for a change. It is as long as its bars at the song's tempo, and a tone in it is on the song's key note.

### Your sample folder

Settings, under Sounds: choose one folder of your own risers, downers, impacts and sweeps.

- Each sound is measured once, without being played, and sorted by how it moves. Correct what is wrong in the list: it stays.
- The AI uses them only with flair on, and a sound with a pitch only in a song whose key it fits.
- A sound that is used is copied into the project. Nothing in your folder is changed.
- Groovekeeper comes with no sounds of its own.

Each moment has a card in the panel and a small mark on the energy line. On the card:

- **Play it** plays from two bars before.
- **Keep** and **Drop**. A dropped one can be brought back.
- **Try another**, with a word such as "softer" if you like. There while Arrange waits for your word.

What a moment adds is on tracks named "Flair", which play into one bus of that name: mute it to hear the song without them. A drop-out, a stutter, a glitch, a filter and a lift change what the song's own tracks play instead, so that the beat keeps its track's effects and its place left or right: drop the moment to hear the song without it, or use Compare A/B. A glitch or a filter shows as a device at the head of the track's effects, with a line that switches it on for its moment.

## Looking and listening

- **Play** with Space. While the song plays, every track has a small meter beside its name, and the graphs of the picked track fill in with what sounds this moment.
- **See the mix in the track list**: every track's row shows the level it is set to, as a mark on a line and a number in dB. The mark moves when the AI changes the level, and on a track with a volume curve it follows the curve as the song plays. In a large window the row shows the pan too. These are watched, not moved: to change a level, tell the AI.
- **The line under the section names** is how loud the whole song is, bar by bar: where it sags and where it lifts. Point at a section and its loudness is said in its box. While the AI is at a stage, and until you have said yes or no to it, the dashed line behind is the song as it was before.
- **Rows** at the foot of the timeline makes the tracks lower or taller; **Fit** makes them all fill the panel. **Time** zooms.
- **The wheel** zooms in and out where the pointer is, over the song. Over the track names it goes up and down through the tracks (over the song too, with Alt). With Shift it goes sideways through the song.
- **A click** in the timeline moves playback there. In a track's lane it also picks that track, and the panel below shows it. Escape, or a click under the last track, picks none.
- **With no track picked, the panel below shows the whole song**: how loud it is against what it is mastered for, what is in its sound, and how wide it is. While the song plays, the level, the spectrum and the width move with it.
- **A track's name** is changed with a double-click on it, or F2.
- **The menu** opens with a click on the project's name at the top left, where the small arrow is: open or import, the import report, export, settings. Ctrl+O opens a project, Ctrl+E exports, Ctrl+, opens Settings.
- **The window** is moved by its top bar, and a double-click there makes it large. In a narrow window the bar leaves the tempo and key out; make the window wider and they are back.

## What the AI runs on

Settings, "What the AI runs on":

- **Claude Code**, with your Claude sign-in. The app starts the `claude` you installed. It never sees your sign-in.
- **Your API key**, billed by Anthropic for what is used. The key is saved encrypted by your computer's keychain and is not shown again.

Below that, **Model** and **Effort**: which Claude model does the work, and how hard it thinks. Fable and "high" unless you choose otherwise. More effort is slower and uses more.

Under them, the two **limits** of a stage: how many edits it may make and how many turns (answers from the AI) it may use before it pauses. 40 and 80 unless you choose otherwise.

On Claude Code the app shows turns and tokens, and no money: a plan has no bill per run. On an API key it also says about what each stage has cost, worked out from Anthropic's list prices. Your bill from Anthropic is what counts.

Your audio never leaves the computer. What is sent to the model is text: measurements, names and the edits. There is one exception, and it is yours to switch on: pictures of the window of a plugin you have let the AI see (see "Your own plugins"). The `runs/` folder in the project holds exactly what was sent, pictures included.

## Your own plugins

Settings, "Plugins": a scan finds your VST3 effects, each tested separately first. The AI uses one only after you switch it on there. Groovekeeper's own devices are always available.

Instruments are found too, and listed apart under "Show them". The AI works on recorded sound, so it is offered effects only. What counts as an instrument is what the plugin says of itself.

A plugin says little about what its settings do, so the app can find out for the AI in two ways:

- **Listening.** "Listen" plays test sounds through the plugin while one setting at a time is moved, and measures what changes: level, tone, how much loud sound is held back, and so on. The list then says what the plugin was heard to do, and the AI is told. It runs in the background and plays no sound: your song is not touched, and nothing leaves the computer. If the plugin's file changes later, the list says "Changed since then" and offers to listen again.
- **Looking.** "May see it", under a plugin's switch, lets the AI open that plugin's window while it works and get pictures of it, to find out which control is which setting. A picture goes to the AI and so leaves the computer, and a plugin's window can show your name or email address. It is off until you switch it on, for each plugin by itself. The window opens on your screen and stays open, so you see what the AI looks at.

The small arrow beside a plugin's switch opens **the plugin's own page**. It has a row for each setting the AI is shown: from where to where it goes, what was heard of it, and a field for your own notes on it ("Not past 12 dB", "Never on a voice"). The AI gets your notes along with what was heard. Where they differ, yours count. The switch at the end of a row says whether the AI is shown that setting and may set it; "Show more" brings the ones that are switched off. At the side you can say what the plugin is and what you use it for. What you type is saved as you type it, and listening again keeps it.

A project that uses your plugins only opens fully on a computer that has the same plugins. Where one is missing, the rest still plays, and the plugin's settings are kept.

Tried: a real model has put plugins of somebody else's into a mix and set them. Not tried yet: no real model has looked at a plugin's window, and a plugin that draws its window through the graphics card may give no picture.

## An AI from outside

Settings, "An AI from outside": lets Claude Code or another MCP client on this computer do the same work with the same rules. See [mcp.md](mcp.md).

## Export

Export writes the whole song as one WAV file, at the bit depth you choose.
