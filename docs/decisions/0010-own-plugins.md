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

## What the AI is told

Its `get_effect` tool lists the plugins it may use with the kinds of change each was heard to make. Asked for one plugin, it gives the parameters that matter, from where to where each goes, and what each was heard to do. For a plugin on a track, the same with what each stands at now.

## Where the listening happens

In an engine of its own for each plugin, beside the one the app plays with, with no sound card. **Mine.**

- Nothing is heard, and what is open in the app is not touched.
- A plugin that takes its engine down takes only that one. It is said to have failed, the next one is still listened to, and the app's engine never notices.
- Stopping ends it within seconds, and nothing unfinished is kept.

## The settings

The list of plugins in the settings gets a column that says what each was heard to do, with a button to listen to it, and one button for every plugin the AI may use. **This is a proposal and not approved**: SPEC asks for the owner's word on a change to an approved screen. It is built so that there is something true to look at: `apps/desktop/screenshots/win32/settings.png` and `settings-listening.png`.

## Not done

- **Learning by looking** (pictures of the plugin's window, the owner's idea). The pictures would go to the model the user runs on, and a plugin's window can show a name or an email. That needs the owner's word first. Whether a picture of a plugin's window can be taken at all on each system has not been tried.
- **A real run** where the AI uses one of the owner's plugins. It needs the owner's scan of their own plugin folders, a plugin switched on, and their word for a run on their Claude sign-in.
- The rule "no more than 6 dB of EQ or compression without a reason" does not reach a third-party plugin. With what is learned now, it could.
- The owner cannot yet read the full text of what was learned in the app, or correct it, or say which parameters matter. The settings say it in a few words only.
- No test has listened to a real plugin of somebody else's. The test plugin has six parameters, of which two are heard.
- macOS is not tested.
