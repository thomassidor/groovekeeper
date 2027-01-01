// What a part is in the song, told from a name: "Lead Vox" is vocals, "bass drum" a kick. Names only, and nothing
// here reads a file or needs Node: the import proposes roles with it, and the window shows a track that has no
// colour of its own in the colour of what it is.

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

/** "LeadVox_take3" -> ["Lead", "Vox", "take", "3"] */
export function words(name: string): string[] {
  return name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Za-z])(\d)/g, '$1 $2')
    .replace(/(\d)([A-Za-z])/g, '$1 $2')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

export interface Found {
  role: string;
  /** The index of the last word that belongs to the part's name. */
  last: number;
}

/** The role a name speaks of, and how far the part's name goes. */
export function roleIn(tokens: string[]): Found | null {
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

/** The role a name speaks of, such as "bass" for "Bass DI", or null if it names none. */
export function roleOfName(name: string): string | null {
  return roleIn(words(name))?.role ?? null;
}
