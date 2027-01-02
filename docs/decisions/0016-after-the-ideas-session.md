# 16. What came from the ideas session, and how it was built

**Date:** 2027-01-01 · **Status:** in effect; added to as each part is built

The owner worked through ideas in a session of its own and handed four briefs to the build: better compositions (decision 15), the mix stage, a more inviting window, and what leaves the brief page. Their word for all of it: "just queue up all the work from the ideate session and implement it using your best judgement". Where a brief said "draw it for the owner's yes first", it was built and the picture shown with the report: theirs to change.

## The brief page

- **The "Leave as is" list is gone from it.** Which tracks the AI leaves alone is chosen in the timeline, where they are seen and heard: the switch each row already has. The page says which tracks are left as is, in one line, and nothing when there are none.
- **The main window comes before the brief** after an import. It did already: the brief page opens only from the AI's panel.
- **The two limits are in Settings**, on the AI tab: edits per stage and turns per stage. They are the app's now, kept in its `agent.json` beside the model and the effort, and not a project's: a project opened again runs on what Settings says. As with the model, they are not changed while a run is under way.

## A calmer AI panel

- **On top: where the work stands and what to do now**, in one line, over one button: start, stop, approve, resume, export. The button used to be under the field at the foot, beside Compare A/B; Compare A/B stays there. While a stage runs there is Stop only: the greyed "Approve" that stood beside it is gone.
- **A stage that is finished and approved is one line** in the list: its name and what it came to ("23 edits kept, 1 reverted", and for Arrange the moments that stand). Pressed, it folds out to every step as before: reason, what was measured, Show, Undo, and the way back to before the stage. That was the owner's condition. The stage at work, and one that waits for approval, stay open.
- What an AI from outside does through MCP is never folded away: it comes after the approval.
- The fold is a new component in the design system ("Finished stage"), and the panel's drawings have the line on top.

## A note can cover a stretch

The owner's way to say "make this track less intrusive in this section" without a control for it: a note, as before, that now can be over a stretch of one track.

- **A drag across a track's lane** picks whole bars of that track and opens the note box for them. It picks the track and does not move playback. Fewer than six pixels is still a click.
- **Changed 2027-01-02: a drag moves the picture, and a note is pointed at in note mode.** The owner: "Dragging on tracks should pan, not just add a note (unless in note mode)". A drag anywhere in the timeline now goes through the song sideways and through the tracks up and down, and the click that ends it moves nothing. The **Note** button, which wrote a note where playback stands, switches note mode on: the pointer is a cross, a click says the place (a track at a bar, the song at a bar in the ruler, a section on its name, as a right click does), and a drag across a lane picks the bars. The mode ends when the note box opens, at Escape, or at the button again. **C** still writes a note where playback stands, and a right click is a note at any time. Mine, and the owner's to change: that the mode is for one note and not until it is switched off, so that a click is never left not moving playback.
- **The loop's ends are moved by a drag (2027-01-02).** The owner: "I want to be able to change loop start and stop points (by dragging the handles)". Within six pixels of an end, in the ruler, the pointer goes sideways and a drag moves that end alone, to whole bars: no nearer the other end than a bar, and no further than the song. The loop is shown where it would be while it is dragged, and `transport.setLoop` is sent when the button is let go; playback and the picture stay. It is a control of the transport, as the loop button is, and changes nothing in the project. Mine, and the owner's to change: whole bars only.
- **A right-click on a section's name** is a note on that whole section: of the picked track, or of the whole song when none is picked. A right-click on the energy line under the names is a note at that bar, as the whole ruler was before.
- The words in front say the track and the stretch: `On "Guitar", in Chorus 2 (bars 49 to 56)`, `On "Guitar", bars 49 to 52 (Chorus 2)`, `In Chorus 2 (bars 49 to 56)`.
- As before the note goes into the field where the AI is written to and is sent from there. Nothing of it is kept in the project.

## The mixer is in the track list

The owner chose this over mixer strips in the bottom panel: "b - watch only for now. But build with user interaction in mind in the future".

- **Every track row has a level line**: a line with a mark on it and the number in dB, between the name and S. The live meter stays beside it.
- **The mark follows** a change of the level as it is made, and on a track with a volume curve it is where the curve is at the place playback stands. The pan is shown the same way, on a short line, in the wide window only.
- **Watch-only.** The mark is a tick two pixels wide, not a handle, so nothing looks movable that is not (`docs/design.md`, "Read-only levels and curves must not look like faders and handles").
- **Laid out for a fader.** The line is 48 pixels long and the row keeps that width. Making it movable needs a handle for a mark and a drag that sends `track.setVolume` with source `user`, not a new layout.
- **The cost**: the name column grew from 224 to 304 pixels in the smallest window (264 to 384 in the wide one), taken from the lanes. A section's name that is longer than its box is cut at the box's edge, in the app as before and now in the drawings too. The project's name in the top bar keeps the room it had, and no longer ends where the lanes begin.
- The line runs from −60 dB to +6 dB with more room for the levels a mix is made of: 0 dB stands at 83 % of it, with a small notch.

## The pointer says what is under it

The owner found the text cursor on the links of the AI's panel and on the Note button: what is pressed is drawn as a span with words in it, and words get the text cursor where nothing says otherwise.

- **A hand** on what can be pressed: every component with a role that is a stop for the keys, and the app's own buttons and lists to choose from. What is not for now has neither, and keeps the arrow.
- **The text cursor** where text is typed, and on text that is read and may be marked and copied: what the user and the AI wrote, the reason and the measurement of an edit, a banner, a notice, what went wrong.
- **An arrow** everywhere else. Names, labels and numbers of the window can no longer be marked by a drag, as in any such program.
- The timeline has the arrow too: a click in it moves playback, as in every DAW, and a hand over the whole of it said nothing.

## The bottom panel is never empty

- **With no track picked it shows the whole song**, in three cards: Loudness (what was measured of the mix, how far that is from the target the song is mastered for, its true peak, and the level now), Spectrum (of the mix, with what sounds this moment behind it) and Stereo (how wide it is now, how wide over the whole song, and what is lost in mono).
- **How wide it is now is new from the engine.** The tap on the master sums left times left, right times right and left times right as the sound goes by, and each frame of levels carries how alike the two sides were since the last one (their correlation: 1 the same on both, 0 nothing in common, below 0 more opposite than alike). The frame is named `GKL2` for it: `GKL1` with that one number after the counts. The window moves a fifth of the way to each new value, as a needle would.
- The width is said in a word (mono, narrow, wide, very wide, out of phase) over a meter that is empty for mono and full for two sides with nothing in common, and red below zero.
- The drawn window at rest has no track picked and shows this view.

## A click picks the track

A click in a track's lane picks that track, besides moving playback there, and the bottom panel shows it. A click under the last track, or Escape, picks none. The cost was told to the owner in the ideas session and accepted: the bottom panel changes with each click in a lane.

## Two of the owner's own, the same day

- **A small arrow beside the project's name** in the top bar: nothing said that a menu opens there.
- **The wheel zooms** over the song, about the pointer. Over the track names, or with Alt, it goes through the tracks; with Shift, or turned sideways, through the song; with Ctrl it zooms as before.
- **The default model is Fable with effort High** "while building". To be asked again before a release.

## Not built, by the owner's word

Quick-word chips on a track, a listening tour, lead/support/background marks, two mixes to choose from, mixer strips in the bottom panel, the ideas for the master stage, user editing in the flow, a large Before/After, example briefs, a demo song.

## Mine, and the owner's to change

That the plain wheel zooms over the lanes and scrolls only over the names (they asked for zoom with the wheel; which part of the window does which is mine). That the limits became the app's instead of each project's. The words of the one line on the brief page. That the main button moved to the top of the AI's panel with its line, and that the greyed "Approve" is gone while a stage runs. The words of each "now" line. What the three cards of the whole song hold, the words for the width and where one word ends and the next begins, and that the frame of levels got a new name instead of a frame of its own beside it. How a stretch is picked (the ideas session proposed it), and that a section's name with a track picked means that track. Which text can be marked and copied, and that the rest can't. The widths of the name column (304 and 384), the scale of the level line, and that the pan is left out of the smallest window.
