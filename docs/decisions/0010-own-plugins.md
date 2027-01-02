# 0010: The user's own plugins as main tools (M9)

Status: the owner decided the direction on 2026-12-30. The choices below it are mine, and the owner's to change.

## What the owner decided

The AI works with the VST3 plugins that are installed on the computer, beside the effects that come with Groovekeeper, which stay. A project that uses such a plugin opens only where the plugin is installed, as in other DAWs. The AI has to learn each plugin, and the owner's idea is a part of the app for scanning and learning, which is mostly done once for each plugin.

## Learning by listening

A plugin says little about itself: the names of its parameters, and a text for each value. What a parameter does to sound it does not say. So the app finds out:

- The plugin is put on a track of a small project made for this. A known test sound goes through it: loud noise, the same noise 24 dB quieter, a pure tone, a short hit, then silence.
- Each parameter is moved through its range, with the others at their defaults. A number is tried at five places, a choice at up to eight.
- What changes in the measurements is put into words with the numbers. Six kinds of change are told apart: level, tone (where in the spectrum), dynamics (loud sound treated differently from quiet), overtones on a pure tone, sound that goes on after the end, and width.

No model is asked and nothing leaves the computer.

What it does not find, and says so:

- A parameter that only does something when another one is switched on shows nothing by itself. It is said to have shown nothing, not to do nothing.
- Only the parameters the engine guessed to matter are tried, and 40 at most. How many were left out is kept.
- Changes over time (attack and release, the rate of a modulation) are not told apart. A compressor's attack shows as a small change of dynamics or as nothing.
- At a setting where what comes out is at the top of what can be measured, the numbers are marked as not to be trusted.

## Where what was learned is kept

In the engine's list of plugins, with what the user said of the plugin, in the settings folder of this computer. Not in a project.

This is a change to the command layer, which SPEC asks to be approved: `PluginProfile` gets `learned`, and `plugin.setProfile` takes it (only from the user's side, as the rest of that command). **Mine.** The other way would be a file of the app's own beside the engine's. I chose the engine because an AI from outside (MCP) then gets the same as the AI in the app, from the same command.

It is kept with the stamp of the plugin's file. When the file has changed since, the profile says `stale`, and both the settings and the AI are told that it may be of an older version.

**The list is small, and each plugin's parameters are in a file of their own** (2026-12-31). The first scan of the owner's plugins found 94, several with 2,000 to 4,000 parameters, and the one file came to 77 MB: the engine took 2.9 seconds to start in place of 0.6, and every change in the settings took 2 seconds, because all of it was written again. Now `plugins.json` holds the list, the blocklist and what the user said, with only the number of parameters of each plugin, and a folder `plugins` beside it holds one file for each plugin with what was read of its parameters, named by a hash of the plugin's id and read when first asked for. A file of the kind before is read whole and written once as it is kept now. On the owner's list: 0.65 seconds to start, 5 ms for the list, 3 to 4 ms to keep a change. The app copies the folder with the list for the engine it listens in.

**The list says more of each plugin, so that its parameters need not be read to show it** (2026-12-31, a change to the command layer, mine and the owner's to change). A plugin in `plugin.list` now has `kind` (`effect` or `instrument`, as the plugin says of itself), `category` (what else it says of its kind, in its own words, such as "Dynamics"; left out when it says no more), `aiMayLook` and `listened`. Nothing that was there has changed its meaning. The kind is read from the description a scan kept, so no new scan is needed for it. The settings page asked for the whole profile of every plugin each time it opened; it now asks only for those the AI may use or that have been listened to. Of the owner's 94 plugins, 25 say they are instruments. What is done with the kind is under "The settings".

## What the AI is told

Its `get_effect` tool lists the plugins it may use with the kinds of change each was heard to make. Asked for one plugin, it gives the parameters that matter, from where to where each goes, and what each was heard to do. For a plugin on a track, the same with what each stands at now.

## What the AI may do with one

The AI's edits go to the engine as a batch: all of the commands, or none. The engine takes no parameters of a third-party plugin in a batch, because it sets them in the plugin it has loaded. So until now the AI could put a plugin of the user's on a track and could not set it. Now an edit that sets one holds nothing else, and the session sends it as itself. It is a step like any other: measured against its goal, and taken back by undo when the goal got worse, which puts the plugin's settings back too. With another command beside it, the AI is told to send it alone.

**Put in and set by one edit** (2027-01-01). Putting a plugin in was an edit of its own, judged on the plugin's starting settings. Those are nobody's choice: in a run on a real model a bus compressor of the owner's came with enough makeup gain to raise the loudness by 0.9 LU, so the insert was taken back twice before the AI could set anything, and it gave the compressor up. Now one edit may hold plugin.insert and then plugin.setParameters for the plugin it makes (named as "new"), and nothing else. The session sends the two one after the other, measures once, and takes both back if the goal got worse. If the settings are refused, the plugin is taken out again and no edit is counted. In the log these are two steps with the same reason. Mine, and yours to change: the other way would have been to let an insert pass unjudged, which gives up the rule that every edit is measured.

The rule of small moves reaches a plugin that has been listened to. Mine, and yours to change:

- With the words, the numbers of each place that was tried are kept: how much louder, the greatest change of tone, and how far loud sound was held back. Places where nothing came out, or more than can be measured, are left out. This is one more change to the command layer (`places` in `learned`).
- A setting the AI asks for is placed among them: at a place that was tried, what was measured there; between two, a straight line from one to the other. A text the scan did not read ("15 dB") is placed between the two it lies between, when they carry the same unit.
- A setting heard to change the tone by more than 6 dB, or to hold loud sound back by more than 6 dB, needs the AI's reason, as with the bundled EQ and compressors.
- What is not known is not held back: a plugin that was not listened to, a setting that cannot be placed, and one beyond the places that could be measured.
- The numbers are of the test sound and of one parameter moved alone. A compressor's threshold was heard against noise at one level, not against the track it is put on. A filter's cutoff counts as a change of tone, where the bundled EQ's filters are not counted. Automation of a plugin's parameter is not looked at: the engine does not automate third-party parameters.

**Reading what a plugin shows, as the owner's real plugins show it** (2027-01-01, mine and the owner's to change). The first listening to eight of the owner's plugins finished one of them. The others refused a value that the scan itself had read: 59 of 394 tried. What they had in common, and what the engine now does (`engine/src/plugin_values.cpp`, tried with made-up parameters in `plugin_values_test.cpp`):

- **A unit that changes along the way.** A frequency shown in Hz at one end and in kHz at the other, or a time in ms and then in s. The engine reads kHz as a thousand Hz and ms as a thousandth of a second, so the numbers rise all the way and a text is found by halving. "1500 Hz" finds the place that shows "1.50 kHz".
- **A word among numbers.** "Off" below the lowest frequency, "Inf" above the highest ratio, "-Inf dB" at the bottom of a level. The engine reads what the plugin shows at each hundredth of the way, takes a text that is shown there as it is, and looks for a number only along a stretch of numbers in one unit.
- **A choice that says it takes every value.** Note lengths, modes, the names of algorithms, on a parameter the plugin says is continuous. One that shows at most 24 different texts along the whole way is kept as a `choice`, each text with the middle of the stretch that shows it, and a text it has no place for is refused with the list of those it has.
- **A text that is only of where the parameter stands.** Some plugins answer "what do you show at this value" with what they show now. The engine notices (four places well apart that read the same) and moves the parameter to each value it asks about, then puts it back. In a scan that is free. On a plugin in the song it is a few dozen moves within a block or two of sound, before the one move that was asked for.
- **A change that is none.** A knob with a few places, asked for the place it already stands at, leaves the plugin's settings as they were. That was refused as "did not take the change". It is now no change, when what the plugin shows is the same before and after.
- **A place nothing was put in.** A parameter named "-" that shows "-" everywhere is no longer guessed to matter, and neither is any other that shows the same all the way.
- **A muted track.** Tracktion gives a plugin on a muted track no sound, so it takes no change of its settings there. Letting muted tracks be processed was tried and taken back the same night: a muted track then still fed its sends. The refusal now says the true reasons: the plugin is bypassed, its track is muted or silenced by another's solo, or no audio device is running.

With this, 589 of 592 texts of the eight plugins could be set. Still open: one switch and one choice that a plugin did not take within half a second, and the plugins of one maker whose thresholds and release times show where they stand even after they are moved in a scan. Those read the same all the way, so they are not offered to the AI, and such a compressor is of little use to it until a scan plays a block of sound through the plugin before it reads. A new scan is needed for a plugin to be read this way; what the user chose and wrote is kept by it.

Listening sets each place by the value the scan read its text at, leaves out a place the plugin refuses where it used to give up the whole plugin, and takes the width from the loud noise alone: the test sound as a whole has a tone in it that is the same on both sides, so a cut at the tone read as a change of width.

**Tracktion's limits on plugins are lifted** (2027-01-01). Tracktion allows 16 plugins on a track and 4 on the master, and leaves out what is past them without a word. The engine adds plugins of its own to each list (the ride, the meter, a mark before and after a third-party plugin), so the third effect on a master was enough for the meter to be left out. The command layer's own limit of 16 effects stays; Tracktion's is set far above it (`getEditLimits`). Found by the code review of 2027-01-01.

**Plugins that only show a setting's text once sound has run through them** (2027-01-01). Two of the owner's compressors answer "what do you show at this value" with what they show now, and go on showing that after the setting is moved, until their next block of sound. A scan has no sound, so their threshold, makeup and release read the same at every place and were not offered to the AI. Two things were built:

- A scan looks at a file a second time where the first look left a stepless setting that reads the same everywhere. The second look runs a block of silence through the plugin after every move. Running sound through a plugin nobody knows yet is more than a first look should ask of it, so the second look is only a try, in a process of its own: if it hangs, dies or reads other plugins than the first, what the first look read stands and the file is not blamed.
- In the running engine, setting such a parameter by text waits after each move until the text changes, and for 30 ms at most. It needs sound to run: a plugin that is bypassed, or on a muted track, is told so in the refusal.

With both, 191 of the 192 values the two compressors show could be set in a trial.

## Where the listening happens

In an engine of its own for each plugin, beside the one the app plays with, with no sound card. **Mine.**

- Nothing is heard, and what is open in the app is not touched.
- A plugin that takes its engine down takes only that one. It is said to have failed, the next one is still listened to, and the app's engine never notices.
- Stopping ends it within seconds, and nothing unfinished is kept.

## The settings

The list of plugins in the settings gets a column that says what each was heard to do, with a button to listen to it, and one button for every plugin the AI may use. SPEC asks for the owner's word on a change to an approved screen, so it was built as a proposal, to have something true to look at. **The owner saw `apps/desktop/screenshots/win32/settings.png` and `settings-listening.png` on 2026-12-31, with the switch and the note for pictures described below, and approved them.**

**Instruments are listed apart and are not offered to the AI** (2027-01-01). The AI works on recorded sound, and an instrument makes sound from notes, which the AI does not write. So the list of effects leaves instruments out. A line under it says how many were found and why they are not offered, and "Show them" lists them, without switches. Under each plugin's name, beside its maker, is what the plugin says of its own kind ("Dynamics", "Reverb"). The engine holds the same rule: `plugin.setProfile` refuses `aiMayUse` and `aiMayLook` for an instrument, and always takes the word back, so a choice from before the rule can be undone. The kind is the plugin's own word. A tool that calls itself an effect stays in the list of effects, and an effect that calls itself an instrument cannot be switched on. The owner saw `settings-kinds.png` and `settings-kinds-open.png` on 2026-12-31 and answered "build everything as you recommend".

## Looking at a plugin

The owner's idea: the AI opens a plugin, changes a setting and looks at a picture of its window, to learn which control is which setting and what kind of plugin it is. What is built of it, **mine, and yours to change**:

- **The engine takes the picture** (`plugin.picture`): what the plugin has drawn in its window, without the window's title bar, as a PNG no longer than 1568 pixels on a side. A plugin draws in a window of its own inside the engine's, where JUCE sees nothing, so the system is asked: on Windows for what it has composed for the window, which also reaches what is drawn through the graphics card; on Linux for what the display holds. macOS is not built.
- **The window has to be open**, and the moment a plugin needs to draw is given between commands: the engine does not wait inside one.
- **A picture with nothing in it is refused**, one colour all over, which is what some plugins that draw through the graphics card may give. Better no picture than one that is read as a plugin showing nothing.
- **The user's word, for each plugin.** A picture given to the AI goes to the model and so leaves the computer, and a plugin's window can show a name or an email address. So the engine gives an agent a picture only of a plugin the user has allowed pictures of (`aiMayLook` in its profile). It is another word than the one that lets the AI use the plugin, only the user can give it, it is off until given, and it is taken back with the other. The settings have a switch for it under the first, with a note that says why. The owner approved the switch and the note on 2026-12-31, with the rest of this section of the settings.
- **The AI's tool, `look_at_plugin`**, in the Mix and Master stages: it opens the window of a plugin that is on a track, gives the plugin half a second to draw, and answers with the picture. The window stays open on the user's screen: what the AI looks at, the user sees too. Through MCP the picture goes on as MCP has pictures.
- **What was sent is kept.** The app says that the project's `runs` folder shows exactly what was sent to the model. So a run writes each picture that went to the model as a PNG beside its own file there, and the call in that file names it and gives its size. The run's file itself stays words and numbers. What a client from outside looked at through MCP is not kept, as nothing of what such a client does is.

- **A real model has looked (2027-01-02).** Asked in the brief to look before setting, the model looked at the windows of four of the owner's plugins in one Mix run, and said in its summary what each showed (the preset's name, where the knobs stood). What it did with that was small: it confirmed the settings were the plugin's own starting ones.
- **Switched on and set by one edit** (2027-01-02, from that run). To look before a plugin is heard, the model put it in switched off. A plugin takes settings only while sound runs through it, so it then had to be switched on as it comes, which is judged on settings nobody chose (a bus compressor's makeup of 2 dB made its goal worse and was taken back, twice). The model got round it by moving a fader down first and back after: five edits for nothing. Now `plugin.bypass` with `"bypass": false` and then `plugin.setParameters` for the same plugin are one edit, sent one after the other and judged once, as putting in and setting are; if the settings are not taken, the plugin is switched off again and no edit is counted. What the AI reads about a plugin says so.

Not built of it: a pass that looks at every setting of a plugin by itself and keeps what it found with the plugin, as listening does. Today the AI looks when it wants to, in a run. Such a pass costs turns of a model for every plugin, and what it should keep is best decided after a real model has looked at a real plugin.

## A plugin's own page

SPEC asks for a new screen to be drawn and approved before it is built. It was drawn (`apps/desktop/screenshots/win32/plugin.png`, from the real components with made-up content), **the owner saw it on 2026-12-31 and said to build it as drawn**, and it is built. The picture is still made from made-up content: the real page with the test plugin shows the day it was listened to, which is another one every day.

- It opens from a plugin's row in the settings, by a small button beside the switch. That button is new on an approved screen; it was named to the owner with the drawing.
- A row for each setting the AI may set: its name, from where to where it goes, what listening heard of it, a field for the owner's own words on it, and the switch that says the AI is shown it and may set it. The settings that are switched off are behind "Show more". A setting that is switched off on the page stays on it until the page is closed.
- At the side: what the plugin was heard to do and when, "Listen again", the two switches from the settings' list, and the owner's words on the plugin as a whole.
- **The owner's words are kept with the plugin by the engine** and told to the AI beside what was heard, with the sentence that where the two differ, the owner's count. They are only the user's to say: an agent cannot set them. Scanning again and listening again keep them. Empty words take earlier ones away.
- What was heard is not itself changed by hand: a correction is the owner's words beside it. That keeps what was measured apart from what was said.
- Typed words are kept a moment after the last key and when the field is left. The press that leaves the page comes right behind the last of them, so the app keeps words in the order they came and before it does anything else.

**A change to the command layer, mine and the owner's to change:** `plugin.setProfile` takes `words` (on the plugin, up to 600 characters, and on its parameters by id, up to 300 each), and a profile gives them back as `words` on the profile and on a parameter. Nothing that was there has changed its meaning.

## What the app says goes to the model

The welcome page and the brief said "Only the brief, names, the project's structure and measurements go to the model". With "May see it" switched on for a plugin that was no longer all of it. The owner approved the change of words on those two approved screens on 2026-12-31, and both now end "… go to the model, and pictures of a plugin's window, if you allow them in Settings." The drawn screens in `docs/identity.html` say the same, and the kept pictures of the welcome page and the brief were made again.

## Not done

- **No model has looked at a picture**, and no picture has been taken of a real plugin of somebody else's. The test plugin draws six controls with JUCE. Whether a picture given in a tool's answer reaches Claude Code as a picture has not been tried.
- **On Linux only what is on the screen can be taken**: a window that reaches past the screen's edge is refused, saying so. A desktop that draws its windows without X11 gives none.

- **A real run** where the AI uses one of the owner's plugins. It needs the owner's scan of their own plugin folders, a plugin switched on, and their word for a run on their Claude sign-in.
- No real model has been told an owner's words, and nobody but the tests has typed any.
- No test has listened to a real plugin of somebody else's. The test plugin has six parameters, of which two are heard.
- macOS is not tested.
