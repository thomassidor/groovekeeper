// From the folders and names of audio files to a proposal: which files are which part of the song, which are
// alternative recordings of the same part (variants), and which belong together as one performance (a set).
//
// SPEC section 4: "Grouping is proposed from the folder structure first, then the file name. If neither is clear, the
// role is unknown and the user is asked." Nothing here reads a file: names only. It is a proposal, shown in a table
// that the user corrects.

/** The endings the engine takes, as its asset.import does. */
export const AUDIO_ENDINGS = ['wav', 'wave', 'aif', 'aiff', 'flac', 'ogg', 'mp3'];

export interface ProposedVariant {
  /** The file, as it was given. */
  path: string;
  name: string;
  /** The name of the set it is proposed for, if any. */
  set: string | null;
}

export interface ProposedPart {
  name: string;
  /** What it is in the song, in the words of ROLES below, or "unknown". */
  role: string;
  variants: ProposedVariant[];
}

export interface ProposedSet {
  name: string;
  /** The files of the set: one variant each of several parts. */
  paths: string[];
}

export interface Proposal {
  parts: ProposedPart[];
  sets: ProposedSet[];
  /** Files that are not taken, and why. */
  skipped: Array<{ path: string; why: string }>;
  /** What the names did not say. One line for each part whose role is unknown. */
  questions: string[];
}

// The roles, strongest first: when a name holds words of two, the earlier one wins ("bass guitar" is a bass,
// "lead vox" is a vocal).
const ROLES: Array<[role: string, words: string[]]> = [
  ['backing vocals', ['bv', 'bvs', 'bgv', 'bgvs', 'backing', 'backings', 'choir', 'harmony', 'harmonies', 'adlib', 'adlibs']],
  ['vocals', ['vocal', 'vocals', 'vox', 'voc', 'voice']],
  ['kick', ['kick', 'kik', 'bd', 'bassdrum']],
  ['snare', ['snare', 'snr', 'sd']],
  ['hi-hat', ['hat', 'hats', 'hihat', 'hh']],
  ['toms', ['tom', 'toms', 'floortom', 'racktom']],
  ['overheads', ['oh', 'ohs', 'overhead', 'overheads']],
  ['room', ['room', 'rooms']],
  ['percussion', ['perc', 'percussion', 'shaker', 'tambourine', 'tamb', 'conga', 'congas', 'bongo', 'bongos', 'clap', 'claps', 'cowbell']],
  ['drums', ['drums', 'drum', 'drumkit', 'kit']],
  ['bass', ['bass', 'sub', 'subbass']],
  ['guitar', ['guitar', 'guitars', 'gtr', 'gtrs', 'git']],
  ['keys', ['keys', 'piano', 'rhodes', 'organ', 'wurli', 'wurlitzer', 'clav']],
  ['strings', ['strings', 'violin', 'viola', 'cello']],
  ['brass', ['brass', 'horn', 'horns', 'trumpet', 'sax', 'trombone']],
  ['fx', ['fx', 'sfx', 'riser', 'risers', 'noise', 'atmos', 'foley']],
  ['synth', ['synth', 'synths', 'pad', 'pads', 'arp', 'pluck', 'lead']],
];

/** What a part can be in the song, in the order the table of roles has them. "unknown" is none of them. */
export const ROLE_NAMES: readonly string[] = ROLES.map(([role]) => role);

// Two words that are one: "bass drum" is a kick, not a bass
const JOINED: Record<string, string> = { 'bass drum': 'bassdrum', 'hi hat': 'hihat', 'high hat': 'hihat', 'floor tom': 'floortom', 'rack tom': 'racktom', 'over head': 'overhead', 'over heads': 'overheads', 'drum kit': 'drumkit', 'sub bass': 'subbass' };

// The microphones of one drum kit: recorded together, so proposed as a set
const KIT = new Set(['kick', 'snare', 'hi-hat', 'toms', 'overheads', 'room']);

// Folders that hold the files without saying what they are
const HOLDERS = new Set(['stems', 'stem', 'audio', 'audiofiles', 'tracks', 'bounces', 'bounce', 'bounced', 'bouncedfiles', 'exports', 'export', 'exported', 'samples', 'wav', 'wavs', 'files', 'recordings', 'renders', 'multitrack', 'multitracks']);

// Files a folder holds without anyone having put them there
const NOISE = /^(\.|thumbs\.db$|desktop\.ini$)|\.(asd|reapeaks|pkf|sfk)$/i;

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/** "LeadVox_take3" -> ["Lead", "Vox", "take", "3"] */
function words(name: string): string[] {
  return name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Za-z])(\d)/g, '$1 $2')
    .replace(/(\d)([A-Za-z])/g, '$1 $2')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

interface Found {
  role: string;
  /** The index of the last word that belongs to the part's name. */
  last: number;
}

/** The role a name speaks of, and how far the part's name goes. */
function roleIn(tokens: string[]): Found | null {
  const lower = tokens.map((token) => token.toLowerCase());
  // Pairs that are one word count as that word, at the place of their second half
  const seen: Array<{ word: string; at: number }> = lower.map((word, at) => ({ word, at }));
  for (let i = 0; i + 1 < lower.length; i++) {
    const joined = JOINED[`${lower[i]} ${lower[i + 1]}`];
    if (joined) {
      seen[i] = { word: joined, at: i + 1 };
      seen[i + 1] = { word: joined, at: i + 1 };
    }
  }
  for (const [role, list] of ROLES) {
    const hits = seen.filter((entry) => list.includes(entry.word));
    if (hits.length) {
      // The name runs to the last word that names any role: "Lead Vox" is two words of one name
      const any = seen.filter((entry) => ROLES.some(([, all]) => all.includes(entry.word)));
      return { role, last: Math.max(...any.map((entry) => entry.at)) };
    }
  }
  return null;
}

const squash = (name: string): string => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const join = (...pieces: string[]): string => pieces.filter(Boolean).join(' ').trim();

interface Placed {
  path: string;
  part: string;
  role: string;
  variant: string;
  /** Files with the same key, of different kit microphones, are proposed as a set. */
  setKey: string | null;
  setName: string;
}

function place(path: string, folders: string[], stem: string, around: string | null): Placed {
  const tokens = words(stem);
  // A number in front is the order someone exported in, not part of the name: "01 Kick"
  while (tokens.length > 1 && /^\d+$/.test(tokens[0]!)) tokens.shift();
  const inName = roleIn(tokens);
  const partOfName = inName ? tokens.slice(0, inName.last + 1).join(' ') : '';
  const restOfName = inName ? tokens.slice(inName.last + 1).join(' ') : '';
  const where = folders.join('/');

  const withRole = folders.findIndex((folder) => roleIn(words(folder)) !== null);
  if (withRole >= 0) {
    const folder = folders[withRole]!;
    const others = folders.filter((_, index) => index !== withRole);
    const folderRole = roleIn(words(folder))!.role;

    // The microphones of a kit, in the drums' folder: each is a part of its own
    if (folderRole === 'drums' && inName && KIT.has(inName.role)) {
      const take = join(...others, restOfName);
      return { path, part: partOfName, role: inName.role, variant: take || folder, setKey: `${where}|${take}`, setName: take || folder };
    }
    // The folder says what it is, the file which one: drums/verse-tight.wav
    return { path, part: folder, role: folderRole, variant: join(...others, stem), setKey: null, setName: '' };
  }

  if (inName) {
    // The name says what it is, and what comes after says which one: bass_02.wav
    const which = join(...folders, restOfName);
    return {
      path,
      part: partOfName,
      role: inName.role,
      variant: which || partOfName,
      setKey: KIT.has(inName.role) ? `${where}|${which}` : null,
      setName: which || folders.at(-1) || 'drums',
    };
  }

  // Nothing says what it is, but the folder all the files are in may: the user picked "drums", with a.wav and b.wav
  if (!folders.length && around !== null) return { path, part: around, role: roleIn(words(around))!.role, variant: stem, setKey: null, setName: '' };
  if (folders.length) return { path, part: folders[0]!, role: 'unknown', variant: join(...folders.slice(1), stem), setKey: null, setName: '' };
  const numbered = /^(.*?)[\s_\-.]*((?:take|tk|ver|version|alt|v)?[\s_\-.]*\d+)$/i.exec(stem);
  if (numbered && numbered[1]) return { path, part: numbered[1], role: 'unknown', variant: numbered[2]!.trim(), setKey: null, setName: '' };
  return { path, part: stem, role: 'unknown', variant: stem, setKey: null, setName: '' };
}

/**
 * A proposal for a list of files. Paths may use either slash; they are kept as given. Give them relative to the
 * folder the user picked, or in full: folders that every file shares say nothing and are left out.
 */
export function propose(paths: string[]): Proposal {
  const skipped: Proposal['skipped'] = [];
  const taken: Array<{ path: string; folders: string[]; stem: string }> = [];

  for (const path of [...paths].sort(collator.compare)) {
    const pieces = path.split(/[\\/]+/).filter(Boolean);
    const file = pieces.pop() ?? '';
    if (NOISE.test(file)) continue;
    const dot = file.lastIndexOf('.');
    const ending = dot > 0 ? file.slice(dot + 1).toLowerCase() : '';
    if (!AUDIO_ENDINGS.includes(ending)) {
      skipped.push({ path, why: ending ? `.${ending} is not a kind of audio file that is taken. WAV, AIFF, FLAC, Ogg Vorbis and MP3 are.` : 'The name has no ending that says what kind of file it is.' });
      continue;
    }
    taken.push({ path, folders: pieces, stem: file.slice(0, dot) });
  }

  // Folders that every file shares say nothing about the files
  let shared = taken.length ? [...taken[0]!.folders] : [];
  for (const file of taken) {
    let same = 0;
    while (same < shared.length && same < file.folders.length && shared[same] === file.folders[same]) same++;
    shared = shared.slice(0, same);
  }

  // The innermost of them may still say what files are that say nothing themselves
  const innermost = shared.filter((folder) => !HOLDERS.has(squash(folder)) && !/^[A-Za-z]:$/.test(folder)).at(-1);
  const around = innermost !== undefined && roleIn(words(innermost)) ? innermost : null;
  const placed = taken.map((file) => place(file.path, file.folders.slice(shared.length).filter((folder) => !HOLDERS.has(squash(folder))), file.stem, around));

  // Sets: two or more kit microphones with the same key
  const byKey = new Map<string, Placed[]>();
  for (const file of placed) {
    if (file.setKey === null) continue;
    byKey.set(file.setKey, [...(byKey.get(file.setKey) ?? []), file]);
  }
  const sets: ProposedSet[] = [];
  const setOf = new Map<string, string>();
  for (const files of byKey.values()) {
    const partsInIt = new Set(files.map((file) => file.part.toLowerCase()));
    if (partsInIt.size < 2 || partsInIt.size !== files.length) continue; // one part, or two takes of one part under one name: no set
    let name = files[0]!.setName;
    for (let n = 2; sets.some((set) => set.name === name); n++) name = `${files[0]!.setName} ${n}`;
    sets.push({ name, paths: files.map((file) => file.path) });
    for (const file of files) setOf.set(file.path, name);
  }

  const parts: ProposedPart[] = [];
  for (const file of placed) {
    let part = parts.find((candidate) => candidate.name.toLowerCase() === file.part.toLowerCase());
    if (!part) {
      part = { name: file.part, role: file.role, variants: [] };
      parts.push(part);
    }
    if (part.role === 'unknown') part.role = file.role;
    let name = file.variant;
    for (let n = 2; part.variants.some((variant) => variant.name.toLowerCase() === name.toLowerCase()); n++) name = `${file.variant} ${n}`;
    part.variants.push({ path: file.path, name, set: setOf.get(file.path) ?? null });
  }

  const questions = parts
    .filter((part) => part.role === 'unknown')
    .map((part) => `What is "${part.name}"? ${part.variants.length === 1 ? 'Its file name does' : `The names of its ${part.variants.length} files do`} not say.`);

  return { parts, sets, skipped, questions };
}

export interface Row {
  path: string;
  part: string;
  role: string;
  variant: string;
  set: string;
}

/** The proposal as the rows of the table the user checks: one for each file. */
export function table(proposal: Proposal): Row[] {
  return proposal.parts.flatMap((part) => part.variants.map((variant) => ({ path: variant.path, part: part.name, role: part.role, variant: variant.name, set: variant.set ?? '' })));
}
