// Short handles for ids. An id is sixteen characters that mean nothing to a model, and a stage names hundreds of
// them, each read again with every answer. What the model sees says T3 for a track and C12 for a clip; what it
// sends back is turned into the real ids before a tool sees it. The engine, the project and the run's own record
// never hold a handle.

/** The letter of each kind of id. */
const letters: Record<string, string> = {
  trk: 'T',
  clp: 'C',
  plg: 'P',
  sec: 'S',
  prt: 'R',
  var: 'V',
  ast: 'F',
  mom: 'M',
  chk: 'K',
  set: 'L',
};
const kindOfLetter = Object.fromEntries(Object.entries(letters).map(([kind, letter]) => [letter, kind]));

const idShape = new RegExp(`\\b(${Object.keys(letters).join('|')})_[0-9a-z]{12}\\b`, 'g');
const handleShape = new RegExp(`^[${Object.values(letters).join('')}][1-9][0-9]{0,4}$`);

/** What the user reads, or a name: a word in it that looks like a handle is a word. */
const words = new Set(['name', 'reason', 'why', 'why_further', 'summary', 'question', 'options', 'unfinished', 'needs_ear', 'what', 'todo', 'handover', 'notes', 'brief']);

const digits = '0123456789abcdefghijklmnopqrstuvwxyz';

export class Handles {
  private readonly handleOf = new Map<string, string>();
  private readonly idOf = new Map<string, string>();
  private readonly count = new Map<string, number>();

  private handle(id: string): string {
    const known = this.handleOf.get(id);
    if (known) return known;
    const kind = id.slice(0, 3);
    let handle: string;
    // (A number the model took for something it made is passed over)
    do {
      const n = (this.count.get(kind) ?? 0) + 1;
      this.count.set(kind, n);
      handle = `${letters[kind]}${n}`;
    } while (this.idOf.has(handle));
    this.handleOf.set(id, handle);
    this.idOf.set(handle, id);
    return handle;
  }

  /** A text for the model: every id in it as its handle. An id not seen before gets the next number of its kind. */
  short(text: string): string {
    return text.replace(idShape, (id) => this.handle(id));
  }

  /**
   * What the model sent, for a tool: every handle in it as its id. A handle nothing has been given yet is one the
   * model took for something it makes (a clip it adds and fades in the same step): it gets an id of its own, and
   * a handle for something that is not there gets one too, which the tool then says it can't find.
   */
  long(value: unknown, key = ''): unknown {
    if (typeof value === 'string') {
      if (words.has(key) || !handleShape.test(value)) return value;
      const known = this.idOf.get(value);
      if (known) return known;
      const bytes = crypto.getRandomValues(new Uint8Array(12));
      const id = `${kindOfLetter[value[0]!]}_${Array.from(bytes, (byte) => digits[byte % 36]).join('')}`;
      this.handleOf.set(id, value);
      this.idOf.set(value, id);
      return id;
    }
    if (Array.isArray(value)) return value.map((one) => this.long(one, key));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([name, one]) => [name, this.long(one, words.has(key) ? key : name)]));
    return value;
  }
}
