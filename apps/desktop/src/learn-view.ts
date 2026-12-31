// What the window is told of the learning of plugins, and what it may ask. Types only: the page gets no Node.

export interface LearnItem {
  plugin: string;
  name: string;
  state: 'waiting' | 'listening' | 'done' | 'failed' | 'stopped';
  /** How many of its parameters have been listened to, of how many, and which one is being listened to now. */
  done: number;
  of: number;
  parameter: string;
  /** Why it failed, for one that did. */
  problem: string | null;
}

export interface LearnView {
  running: boolean;
  items: LearnItem[];
}

/** Listen to these plugins, by the ids plugin.list gives them; or stop what is running. Names no place on the disk. */
export type LearnAction = { do: 'start'; plugins: string[] } | { do: 'stop' };
