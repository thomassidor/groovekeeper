// What the window is told of the way into a project and out of it: which page it is on, and what that page shows.
// The main process keeps it (flow.ts); the page shows it and says what the user pressed. Only types are in here,
// so that the page can take them without taking anything that reads the disk.
import type { ImportReport } from '../../../packages/protocol/src/generated.ts';

/** A project that was open before, newest first. Where it is on the disk is not the page's to know. */
export interface RecentView {
  name: string;
  from: 'ableton' | 'files' | null;
  /** When it was last opened, as an ISO date. */
  opened: string;
}

/** One part of a folder of recordings, as the table to check has it. */
export interface FilesRow {
  part: string;
  /** One of the roles, "unknown" when the names did not say, or "left out". */
  role: string;
  recordings: number;
  /** The recording that is heard: the first one. */
  first: string;
  /** The file, or the folder the files are in. */
  from: string;
  /** The sets of recordings it is in. */
  sets: string[];
}

/** A track of a Live Set that only plays inside Live. */
export interface NeedsAudio {
  track: string;
  why: string;
  /** The exported file that was found for it. */
  found: string | null;
}

export interface TaskView {
  state: 'done' | 'doing' | 'todo' | 'problem' | 'failed';
  title: string;
  note: string;
  /** How far it is, for a task that counts. */
  done?: number;
  of?: number;
}

/** A third-party plugin, as the settings list it. Which file it is on the disk is not the page's to know. */
export interface PluginRow {
  name: string;
  /** Who made it. Empty for a file that could not be read. */
  maker: string;
  /** What the plugin says it is. null where that is not known: a file that could not be read, a plugin that is not installed. */
  kind: 'effect' | 'instrument' | null;
  /** What else it says of its kind, in its own words, such as "Dynamics". null: nothing more. */
  category: string | null;
  /** ready: a scan found it. blocked: its scan went wrong. missing: the open project uses it, and no scan has found it here. */
  state: 'ready' | 'blocked' | 'missing';
  /** Why it is blocked, in the engine's words. */
  reason: string | null;
  aiMayUse: boolean;
  /** The AI may be given pictures of its window, which leave the computer with it. Only asked where it may use it. */
  aiMayLook: boolean;
  /** How many settings it has. */
  settings: number;
  /** How many of them the AI is shown and may set. null: not asked, because the AI may not use it. */
  shown: number | null;
  /** What listening to it found. null: it has not been listened to. */
  learned: LearnedView | null;
  /** Where listening to it stands: while it waits or is listened to, and after that went wrong or was stopped. */
  listening: ListeningView | null;
}

/** What listening to a plugin found, as the settings say it. */
export interface LearnedView {
  /** The kinds of change its settings were heard to make: level, tone, dynamics, overtones, tail, width. */
  heard: string[];
  /** How many of its settings were listened to. */
  settings: number;
  /** When, as a time in UTC. */
  at: string;
  /** The plugin's file has changed since: it may be another version now. */
  stale: boolean;
}

/** One setting of a plugin, on the plugin's own page. */
export interface PluginSetting {
  /** What the plugin's profile calls it: tells the settings apart, also two of one name. */
  id: string;
  name: string;
  /** From where to where it goes, in the plugin's own words. */
  from: string;
  to: string;
  /** What listening found of it, in words. null: nothing was heard from it alone, or it was not listened to. */
  heard: string | null;
  /** It was listened to. */
  listened: boolean;
  /** The user's own words on it, which the AI is told beside what was heard. */
  words: string;
  /** The AI is shown it and may set it. */
  matters: boolean;
}

/** A plugin's own page, opened from its row in the settings. */
export interface PluginPage {
  /** Its row in the settings' list. */
  row: number;
  name: string;
  maker: string;
  aiMayUse: boolean;
  aiMayLook: boolean;
  learned: LearnedView | null;
  /** Where listening to it stands, if it is asked for or did not go through. */
  listening: ListeningView | null;
  /** Plugins are being listened to: no other listening is started meanwhile. */
  listens: boolean;
  /** The user's own words on the plugin as a whole. */
  words: string;
  /** The settings that are shown: the ones the AI may set, and with "more" asked for, the rest. */
  settings: PluginSetting[];
  /** How many more it has that are switched off and not shown. */
  more: number;
}

export interface ListeningView {
  state: 'waiting' | 'listening' | 'failed' | 'stopped';
  /** How many of its settings have been listened to, of how many, and which one is listened to now. */
  done: number;
  of: number;
  setting: string;
  problem: string | null;
}

/** The sound output, as the settings show it: what is in use and what there is to choose from. */
export interface AudioView {
  /** The kinds of output this computer has (its drivers), and the one in use. */
  types: string[];
  type: string | null;
  /** The outputs of the kind in use. */
  outputs: string[];
  output: string | null;
  /** In Hz. */
  sampleRates: number[];
  sampleRate: number | null;
  /** In samples. */
  bufferSizes: number[];
  bufferSize: number | null;
  /** true: the engine does not play on a sound card, and there is nothing to choose. */
  fixed: boolean;
  /** Why no output is open. */
  problem: string | null;
}

/** A scan for plugins: how far it is, or how the last one of this run of the app ended. */
export interface ScanView {
  state: 'idle' | 'running' | 'done' | 'stopped' | 'failed';
  looked: number;
  found: number;
  blocked: number;
  skipped: number;
  message: string | null;
}

export type Screen =
  | { at: 'welcome' }
  /** A project that was asked for is on its way: the app was started on it, or its file was double-clicked. */
  | { at: 'opening'; name: string }
  | {
      at: 'settings';
      audio: AudioView;
      plugins: PluginRow[];
      /** Plugins are being listened to. */
      listens: boolean;
      scan: ScanView;
      /** How many places a scan searches. null: the system's usual VST3 folders. */
      places: number | null;
    }
  | { at: 'plugin'; plugin: PluginPage }
  | { at: 'files'; name: string; folder: string; rows: FilesRow[]; bpm: number; skipped: number }
  | {
      at: 'set';
      name: string;
      file: string;
      /** The Sets in the folder, by file name; `chosen` is the one that was read. */
      sets: string[];
      chosen: number;
      tasks: TaskView[];
      needs: NeedsAudio[];
      withStems: boolean;
      stemsFolder: string | null;
      stemsNote: string;
      /** Samples the Set names that were not found, the first few, and how many there are. */
      notFound: Array<{ name: string; why: string }>;
      notFoundCount: number;
    }
  | {
      at: 'working';
      name: string;
      from: string;
      tasks: TaskView[];
      /** Cancel was pressed: the import ends as soon as the engine has done what it was at. */
      stopping: boolean;
      /** Why it stopped on the way, and where what it made up to then is. null: it runs. */
      failed: string | null;
    }
  | { at: 'report'; name: string; about: string; report: ImportReport; fresh: boolean }
  | { at: 'project' }
  | {
      at: 'export';
      name: string;
      /** Where the file goes. null: the project's own folder of exports. */
      folder: string | null;
      bitDepth: 16 | 24 | 32;
      seconds: number;
      sampleRate: number;
      state: 'ready' | 'running' | 'done' | 'failed';
      progress: number;
      /** The file that was written. */
      file: string | null;
      message: string | null;
    };

export interface FlowView {
  screen: Screen;
  recent: RecentView[];
  /** Why the last thing asked for did not happen, until it is put away. */
  problem: string | null;
  /** What a part can be. */
  roles: string[];
  /** The name of the project that is open. */
  open: string | null;
}

/** What the user can ask for on these pages. None of it names a place on the disk: places come from the system's dialogs. */
export type FlowAction =
  | { do: 'open-recent'; index: number }
  | { do: 'open-project' }
  | { do: 'pick-set' }
  | { do: 'pick-files' }
  | { do: 'choose-set'; index: number }
  | { do: 'stems'; with: boolean }
  | { do: 'pick-stems' }
  | { do: 'approve-folder' }
  | { do: 'role'; row: number; role: string }
  | { do: 'tempo'; bpm: number }
  | { do: 'import' }
  /** Stops the import that runs. */
  | { do: 'import-cancel' }
  | { do: 'back' }
  | { do: 'continue' }
  | { do: 'welcome' }
  | { do: 'report' }
  | { do: 'export' }
  | { do: 'export-folder' }
  | { do: 'bit-depth'; bits: 16 | 24 | 32 }
  | { do: 'export-run' }
  | { do: 'export-cancel' }
  /** Shows the file that was written, in its folder. */
  | { do: 'export-show' }
  | { do: 'settings' }
  | { do: 'settings-close' }
  | { do: 'scan' }
  | { do: 'scan-stop' }
  | { do: 'scan-again'; row: number }
  | { do: 'ai-may-use'; row: number; on: boolean }
  | { do: 'ai-may-look'; row: number; on: boolean }
  // A plugin's own page: opened from its row in the settings. `setting` is one of the settings the page shows, by
  // its id; null is the plugin as a whole.
  | { do: 'plugin-open'; row: number }
  | { do: 'plugin-close' }
  | { do: 'plugin-more' }
  | { do: 'plugin-words'; setting: string | null; words: string; /** The plugin's row: words typed just before its page was left are still its own. */ row?: number }
  | { do: 'plugin-matters'; setting: string; on: boolean }
  | { do: 'listen'; row: number }
  | { do: 'listen-all' }
  | { do: 'listen-stop' }
  | { do: 'audio-type'; type: string }
  | { do: 'audio-output'; output: string }
  | { do: 'audio-rate'; hz: number }
  | { do: 'audio-buffer'; samples: number }
  | { do: 'test-tone' }
  | { do: 'dismiss' };
