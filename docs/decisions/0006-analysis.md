# 6. Analysis: how the agent "hears"

Date: started 2026-12-29. Status: **open**, filled in step by step through M5. SPEC section 8 lists the measurements and says what each is for. This file records the choices it leaves open. The owner said on 2026-12-29 to do what the project needs, so these choices were made without asking first; each is the owner's to change.

## 1. Where the measurements are

In the engine, as plain C++ that knows nothing of JUCE, Tracktion or a project: `loudness`, `levels` and `analysis` take samples in memory and give numbers. They are tested with the engine's project tests, which need no sound card and no engine.

Everything is measured on one or two channels. Sound of more channels is outside v1.

## 2. Loudness

As ITU-R BS.1770-4 and EBU R 128 have it. The sound is K-weighted and its power is kept for every hundredth of a second; everything else is worked out from those numbers without going through the sound again.

- **Integrated**: blocks of 0.4 seconds, 0.1 seconds apart, with the gates at -70 LUFS and 10 LU below the mean.
- **Momentary and short-term**: windows of 0.4 and 3 seconds. Their highest values are found in steps of a hundredth of a second: a short sound seldom starts on a tenth, and in steps of a tenth the highest momentary loudness of a tone of 0.4 seconds reads up to 0.6 LU low.
- **Range**: EBU Tech 3342. Short-term loudness in steps of a tenth of a second, gated at -70 LUFS and 20 LU below the mean, from the 10th to the 95th percentile.
- The K-weighting filters are made for the rate at hand from the frequencies, gains and Q of the standard's two filters. At 48 kHz that gives the standard's own coefficients.

## 3. True peak

As BS.1770-4 annex 2: the sound is made four times as dense and the highest sample of that is taken. At 88.2 kHz and above it is made twice as dense, and from 176.4 kHz on the samples themselves are taken.

- **The filter is not the standard's own.** The standard prints one of 48 taps for 48 kHz. This one has 24 taps for each in-between place (96 at four times), a sinc under a Kaiser window, and each set of taps adds up to 1. It reads the tones of Tech 3341 within 0.01 dB, where the tolerance is +0.2 and -0.4.
- **A true peak is never said to be below the highest sample.**

## 4. What it is tested against

**The signals that EBU Tech 3341 and Tech 3342 describe, made in the test**: cases 1 to 5 and 9 to 19 of Tech 3341 and cases 1 to 4 of Tech 3342, each within the tolerance its document gives (0.1 LU for loudness, +0.2 and -0.4 dB for true peak, 1 LU for range).

- Cases 10, 11, 13 and 14 are bursts of tone after silences of differing length. The test makes twenty of each with its own choice of lengths; the document's own lengths are in its files.
- The tones for true peak come in and go out over 20 ms. Switched on at full level, a tone has a click at its start, and the click has a true peak of its own.
- **Not made here:** case 6 (five channels), cases 7 and 8 of Tech 3341 and 5 and 6 of Tech 3342 (real programme material), and cases 20 to 23 (pulses that are defined by their files).

**The EBU's own files** are not in the repository, and the EBU's site refused a download by a program (HTTP 403), which was not worked around. `engine/tests/ebu_files_test.cpp` reads a folder of them named in `GK_EBU_TEST_SET` and holds each file to its case, known by the numbers in its name. Without the folder it says so and checks nothing. **It has never run over the real files**: its table of expected values was written from the documents, and whether every file name is recognised is unknown until someone runs it. M5's check ("pass the official EBU test signals") is open until then.

## 5. Spectrum and stereo

- **Bands**: the 30 third-octave bands from 25 Hz to 20 kHz. The sound is cut into pieces of a third of a second under a Hann window, half a piece apart, and each place of a piece's spectrum is counted to the band it lies in. A full-scale sine reads 0 dB in its band on one channel and 3 dB on two.
- **Over time**: one row of bands for every half second (or what is asked). The spectrum of a stretch, such as a section, is the mean of its rows.
- **The lowest bands are coarse**: at 48 kHz the places of a spectrum are 2.9 Hz apart, so the band at 25 Hz has two of them.
- **Stereo**: the correlation of the sides, left against right in dB, and for the whole sound and for each band what is lost when the sides are added into one (0 dB for sides that are the same, 3 for sides with nothing in common), and how much of the band's energy is in the difference of the sides. A band more than 50 dB below the fullest one says nothing: what is in it spills over from the others.

## 6. Problems

Each is one line a person can act on, with the number behind it.

- **Clipping**: three or more samples in a row at full scale and all the same. The top of a wave that just reaches full scale is not counted.
- **DC offset**: the wave off centre by more than -54 dB of full scale.
- **Hum**: a tone at 50 or at 60 Hz and at least one of its next two multiples, each standing 15 dB clear of what is 3 Hz beside it, measured in pieces of four seconds. That narrow, because the lowest notes of a bass are a Hz or two from the mains: G1 is at 49 Hz. A sound of less than four seconds is not looked at for hum.
- **Silence**: a stretch of a second or more below -70 dBFS, with its place. A sound that is all silence is said as that.
- **Noise floor**: the level of the quietest tenth of what is not silence, in blocks of 50 ms. It is a number, not a judgement: for a sound that never pauses it is the sound itself.
- **Polarity**: sides whose correlation is below -0.5.

## 7. Timing and key

Both are estimates, and each comes with a confidence from 0 to 1.

- **Starts of sounds** are found where the spectrum rises against a moment before, and then placed to the millisecond where the level jumps most.
- **Tempo** is the time after which the rises repeat best, between 50 and 220 beats a minute, made more exact over 2, 4, 8 and 16 beats. Of tempos that fit as well as each other, the one nearer 120 is said: a sound whose beats are all alike is at half its tempo too, and nothing in it says which. The confidence is how alike the sound is to itself one beat on.
- **No tempo is said** for less than four seconds, or where nothing starts (a steady sound), or where the repeat is weak.
- **Key**: how much of each of the twelve notes is in the sound between 63 Hz and 2.1 kHz, held against Krumhansl and Kessler's ratings for the 24 keys. The confidence falls with how close the next best key comes, and that key is named too: a major key and its relative minor are often close.

## 8. Masking

How much one sound is covered by another: for each band and each half second in which the first is heard, 0 while the other is 10 dB or more below it, rising to 1 where the other is as loud or louder. Weighted by where the first has its energy, that gives one score, one for each band and one for each stretch of time. It is not the same the other way round: a quiet sound is covered by a loud one, not the loud one by the quiet.

This is a plain measure of overlap, not a model of hearing: it knows nothing of how a loud sound covers the bands above it.

## 9. The commands

Five commands, each a job (kind `analyze`) whose answer is on the job when it is done: `analysis`, `masking` or `comparison`.

| Command | Measures | Answer |
|---|---|---|
| `analyze.mix` | the whole mix, now or at a checkpoint | `analysis`, with each section by itself |
| `analyze.track` | one track alone, after its effects and fader (`output`) or before them (`source`) | `analysis` |
| `analyze.masking` | 2 to 8 tracks, each alone, held against each other | `masking`: the 16 worst pairs |
| `analyze.compare` | two checkpoints, or one and the project as it is | `comparison`: both in numbers, the differences, and a few plain lines |
| `asset.analyze` | one of the project's audio files as it is | `analysis`, with tempo and key |

SPEC's table has the four `analyze.` commands and `asset.analyze` by name and says nothing of their parameters or answers. **Mine, and yours to change:**

- **They are jobs.** A song has to be rendered before it is measured, and that takes seconds. One measurement or render runs at a time; another is refused with `BUSY` and the id of the job. `job.cancel` ends one.
- **Anyone may ask**: the user, the agent and MCP. A measurement changes nothing in the project.
- **A stretch of time** (`from`, `to`) on all but `asset.analyze`, at least half a second.
- **A track alone** is the track taken straight to a master that does nothing. An audio track or a bus is heard with what plays into it and without its sends, so a reverb on a return is not part of it. A return is heard with what is sent to it and nothing else: every other track plays into a bus that is turned all the way down. A muted track is measured as if it were not. The master is refused: that is `analyze.mix`.
- **`analyze.masking` without a list** takes the audio tracks that have clips and are not muted, the first 8 of them.
- **`analyze.compare` plays nothing.** `transport.compare` is for the ear, this for the numbers. The spectrum's difference is given as it is; the plain lines take the change in loudness out of it first, so that "6 dB louder" is not said thirty times.
- **Tempo and key are unsure below 0.5**: `toConfirm` is true then, and SPEC says the user has to confirm before either is used. Nothing uses them yet; M7 will.

**The cache.** SPEC: "All results are cached by content and settings." Each sound that is measured has a name made from everything in the project that reaches the sound: the tracks with their clips, levels, effects and automation, the audio files by their place and size, tempo, the stretch of time and the sections. Names of tracks, colours, "leave as is" and the history are left out. What was measured is kept under that name in the project's `cache/analysis` folder. Asked again of a sound that has not changed, the job is done at once and says `cached: true`. A track measured for `analyze.track` is not rendered again for `analyze.masking`, and the two mixes of a comparison are found if `analyze.mix` measured them before.

- The name is two sums over the bytes, 32 letters. It is no cryptographic hash: nobody is defended against here.
- A third-party plugin that sounds different each time it runs is measured once. **Open.**
- Nothing clears the folder. A reading is some tens of kilobytes for a song. **Open.**

**Size.** SPEC allows 2,000 tokens for a measurement. An `analysis` of a song with two sections is under 6,000 letters; with the most sections that are given (24) it comes to more. **Open:** whether sections should be asked for by name instead.

## 10. In the window

SPEC section 9 puts "loudness" in the top bar and names no place for a spectrum; the design has a graph card for one ("Before and after"). **Mine, and yours to change:**

- **The top bar** shows the integrated loudness and the true peak of the whole mix, as the engine last measured them. Until there is a measurement it shows the highest level since playback started, as before, and says which of the two it is when the pointer rests on it. The meter beside them still moves with playback.
- **The detail panel** has, for the picked track, its loudness and true peak alone under what is set in "Levels", and a card with its spectrum: before its devices and fader (dashed) and after them. For the master it is the spectrum of the mix. Both lines are on one scale, moved so that the fullest band stands just under the top: the graph's scale is fixed at 34 dB, and a track can be at any level. What is read off it is the shape and how the two lines differ.
- **The window asks by itself.** A little over a second after the project last changed, or another track was picked, the window asks the engine for the mix, then for the picked track after its devices, then before them. One at a time. What was measured before stays to be seen until the new is there.
- **Its measurements give way.** They are asked for with `background: true`: such a job is cancelled the moment anyone asks for a render or another measurement, which then is not refused. The window asks again later. So nothing the user or the AI asks of the engine waits for the window. Because the engine keeps what it measured by the sound, what the AI has just measured is in the window at once, and the other way round.
- **Open:** nothing in the window says that a number is of the project a moment ago while the new one is on its way. The frame says so to the tests (`data-measuring`), not to the eye.
- **Open:** masking, problems, the sections' loudness, tempo and key are measured and answered, and nothing in the window shows them yet. They are for the agent (M6, M7) first.

## 11. What is not done, and what needs a person

- **The EBU's own files** (section 4): someone has to download the set and run the test over it.
- **Everything here was tested on made-up sounds with known answers.** Tempo, key, hum and masking on real recordings are untried.
- **How long it takes**: three minutes of made-up stereo sound are measured in about 3.6 seconds on the PC this was written on, beside the render that comes first. Not measured on a real song. The spectrum is made by a plain FFT of this project's own; both channels go through one transform, and bands, stereo and key are read off the same pass.
- **Per-section masking, and loudness or spectrum over time as a curve**, are not answered: the answers have one number for the whole and one for each section.
