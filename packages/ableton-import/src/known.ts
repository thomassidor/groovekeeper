// What the reader knows about the Live Set format. Ableton does not document the format, so
// these names come from observation: Sets written by Live 11.3 and Live 12.3. An element that
// is not listed here is skipped and counted, never fatal (SPEC section 5).
//
// The reader checks names in a few places only: the top of the document, the top of a track,
// the lists that hold clips, the top of an audio clip, a clip's file reference, the locators and
// a plugin's description. Everything below those is either read by name or left alone.

const names = (text: string): ReadonlySet<string> => new Set(text.split(/\s+/).filter(Boolean));

/** The root element. */
export const ROOT = 'Ableton';

/** Children of `Ableton`. */
export const ROOT_CHILDREN = names('LiveSet');

/** Children of `LiveSet`. The reader reads Tracks, MasterTrack or MainTrack, and Locators. The rest is known and left alone. */
export const LIVE_SET_CHILDREN = names(`
  NextPointeeId OverwriteProtectionNumber LomId LomIdView Tracks MasterTrack MainTrack PreHearTrack SendsPre Scenes
  Transport SongMasterValues SessionScrollPos SelectedBreakpointValue SignalModulations GlobalQuantisation
  AutoQuantisation Grid ScaleInformation InKey SmpteFormat TimeSelection SequencerNavigator IsContentSplitterOpen
  IsExpressionSplitterOpen ExpressionLanes ContentLanes ViewStateFxSlotCount ViewStateSessionMixerHeight
  ViewStateSessionMixerVolumeSectionHeight ViewStateArrangerMixerVolumeSectionHeight
  ShouldSceneTempoAndTimeSignatureBeVisible WaveformVerticalZoomFactor IsWaveformVerticalZoomActive Locators
  DetailClipKeyMidis TracksListWrapper VisibleTracksListWrapper ReturnTracksListWrapper ScenesListWrapper
  CuePointsListWrapper ChooserBar SelectedDocumentViewInMainWindow Annotation SoloOrPflSavedValue SoloInPlace
  CrossfadeCurve LatencyCompensation HighlightedTrackIndex GroovePool AutomationMode SnapAutomationToGrid
  ArrangementOverdub ColorSequenceIndex AutoColorPickerForPlayerAndGroupTracks
  AutoColorPickerForReturnAndMasterTracks AutoColorPickerForReturnAndMainTracks ViewData
  ResetNonautomatedMidiControllersOnClipStarts MidiFoldIn MidiFoldMode MultiClipFocusMode MultiClipLoopBarHeight
  MidiPrelisten LinkedTrackGroups NoteSpellingPreference AccidentalSpellingPreference PreferFlatRootNote
  UseWarperLegacyHiQMode VideoWindowRect ShowVideoWindow TuningSystems TrackHeaderWidth ViewStateArrangerHasDetail
  ViewStateSessionHasDetail ViewStateDetailIsSample ViewStateMainWindowClipDetailOpen
  ViewStateMainWindowHiddenOtherDocViewTypeClipDetailOpen ViewStateMainWindowHiddenOtherDocViewTypeDeviceDetailOpen
  ViewStateMainWindowDeviceDetailOpen ViewStateSecondWindowClipDetailOpen ViewStateSecondWindowDeviceDetailOpen
  ViewStates NoteAlgorithms
`);

export type TrackKind = 'audio' | 'midi' | 'group' | 'return' | 'main';

/** Children of `Tracks`, and what kind of track each is. */
export const TRACK_ELEMENTS: ReadonlyMap<string, TrackKind> = new Map([
  ['AudioTrack', 'audio'],
  ['MidiTrack', 'midi'],
  ['GroupTrack', 'group'],
  ['ReturnTrack', 'return'],
]);

/** The main track sits beside `Tracks`. Live 11 calls it MasterTrack, Live 12 MainTrack. */
export const MAIN_TRACK_ELEMENTS = names('MasterTrack MainTrack');

/** Children of any track element. */
export const TRACK_CHILDREN = names(`
  LomId LomIdView IsContentSelectedInDocument PreferredContentViewMode TrackDelay Name Color AutomationEnvelopes
  TrackGroupId TrackUnfolded DevicesListWrapper ClipSlotsListWrapper ArrangementClipsListWrapper TakeLanesListWrapper
  ViewData TakeLanes LinkedTrackGroupId SavedPlayingSlot SavedPlayingOffset Freeze VelocityDetail
  NeedArrangerRefreeze PostProcessFreezeClips DeviceChain ReWireSlaveMidiTargetId ReWireDeviceMidiTargetId
  PitchbendRange IsTuned ControllerLayoutRemoteable ControllerLayoutCustomization Slots
`);

export type ClipView = 'arrangement' | 'session' | 'take-lane';

/** Where clips are held, as a path below the track element. */
export const CLIP_LISTS: ReadonlyMap<string, ClipView> = new Map([
  ['DeviceChain/MainSequencer/Sample/ArrangerAutomation/Events', 'arrangement'], // audio tracks
  ['DeviceChain/MainSequencer/ClipTimeable/ArrangerAutomation/Events', 'arrangement'], // MIDI tracks
  ['DeviceChain/MainSequencer/ClipSlotList/ClipSlot/ClipSlot/Value', 'session'],
  ['TakeLanes/TakeLanes/TakeLane/ClipAutomation/Events', 'take-lane'],
]);

export type ClipKind = 'audio' | 'midi';

/** Children of a clip list. */
export const CLIP_ELEMENTS: ReadonlyMap<string, ClipKind> = new Map([
  ['AudioClip', 'audio'],
  ['MidiClip', 'midi'],
]);

/** Children of `AudioClip`. */
export const AUDIO_CLIP_CHILDREN = names(`
  LomId LomIdView CurrentStart CurrentEnd Loop Name Annotation Color LaunchMode LaunchQuantisation TimeSignature
  Envelopes ScrollerTimePreserver TimeSelection Legato Ram GrooveSettings Disabled VelocityAmount FollowAction Grid
  FreezeStart FreezeEnd IsWarped TakeId IsInKey ScaleInformation SampleRef Onsets WarpMode GranularityTones
  GranularityTexture FluctuationTexture TransientResolution TransientLoopMode TransientEnvelope ComplexProFormants
  ComplexProEnvelope Sync HiQ Fade Fades PitchCoarse PitchFine SampleVolume WarpMarkers SavedWarpMarkersForStretched
  MarkersGenerated IsSongTempoMaster IsSongTempoLeader
`);

/** Children of a clip's `SampleRef/FileRef`. */
export const FILE_REF_CHILDREN = names(`
  RelativePathType RelativePath Path Type LivePackName LivePackId OriginalFileSize OriginalCrc SourceHint
`);

/** `RelativePathType` 3: `RelativePath` starts at the Set's project folder. Other values start elsewhere and are not resolved. */
export const RELATIVE_TO_PROJECT = 3;

export type PluginFormat = 'VST3' | 'VST2' | 'AU' | 'unknown';

/** Device elements that hold a third-party plugin. */
export const PLUGIN_DEVICE_ELEMENTS = names('PluginDevice AuPluginDevice');

/** Children of a plugin device's `PluginDesc`. Only Vst3PluginInfo has been seen in a real Set. */
export const PLUGIN_INFO_ELEMENTS: ReadonlyMap<string, PluginFormat> = new Map([
  ['Vst3PluginInfo', 'VST3'],
  ['VstPluginInfo', 'VST2'],
  ['AuPluginInfo', 'AU'],
]);

/** The element inside a plugin's info that holds its name. VST2 uses PlugName. */
export const PLUGIN_NAME_ELEMENTS = names('Name PlugName');

export type DeviceKind = 'ableton' | 'rack' | 'max-for-live' | 'plugin';

/** What a device is, from its element name alone. */
export function deviceKind(element: string): DeviceKind {
  if (PLUGIN_DEVICE_ELEMENTS.has(element)) return 'plugin';
  if (element.startsWith('MxDevice')) return 'max-for-live';
  if (element.endsWith('GroupDevice')) return 'rack';
  return 'ableton';
}

/**
 * The time signature is stored as one number: 99 for each doubling of the lower figure, plus the
 * upper figure minus one. 201 is 4/4. Only 4/4 has been seen in a real Set.
 */
export function timeSignature(value: number): { numerator: number; denominator: number } | null {
  if (!Number.isInteger(value) || value < 0 || value >= 99 * 8) return null;
  return { numerator: (value % 99) + 1, denominator: 2 ** Math.floor(value / 99) };
}

/** Live versions the reader is made for (SPEC section 5). */
export const SUPPORTED_LIVE = [11, 12];
