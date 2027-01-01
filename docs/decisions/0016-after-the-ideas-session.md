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
- **A right-click on a section's name** is a note on that whole section: of the picked track, or of the whole song when none is picked. A right-click on the energy line under the names is a note at that bar, as the whole ruler was before.
- The words in front say the track and the stretch: `On "Guitar", in Chorus 2 (bars 49 to 56)`, `On "Guitar", bars 49 to 52 (Chorus 2)`, `In Chorus 2 (bars 49 to 56)`.
- As before the note goes into the field where the AI is written to and is sent from there. Nothing of it is kept in the project.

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

That the plain wheel zooms over the lanes and scrolls only over the names (they asked for zoom with the wheel; which part of the window does which is mine). That the limits became the app's instead of each project's. The words of the one line on the brief page. That the main button moved to the top of the AI's panel with its line, and that the greyed "Approve" is gone while a stage runs. The words of each "now" line. What the three cards of the whole song hold, the words for the width and where one word ends and the next begins, and that the frame of levels got a new name instead of a frame of its own beside it. How a stretch is picked (the ideas session proposed it), and that a section's name with a track picked means that track.
