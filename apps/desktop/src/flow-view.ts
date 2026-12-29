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

export type Screen =
  | { at: 'welcome' }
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
  | { at: 'working'; name: string; from: string; tasks: TaskView[]; failed: string | null }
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
  | { do: 'back' }
  | { do: 'continue' }
  | { do: 'welcome' }
  | { do: 'report' }
  | { do: 'export' }
  | { do: 'export-folder' }
  | { do: 'bit-depth'; bits: 16 | 24 | 32 }
  | { do: 'export-run' }
  | { do: 'export-cancel' }
  | { do: 'dismiss' };
