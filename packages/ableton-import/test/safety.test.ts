// The reader's protection against damaged files and files made to do harm (SPEC section 5).
// The files are made up (see made-up.ts).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { gzipSync } from 'node:zlib';
import { DEFAULT_MAX_DEPTH, DEFAULT_MAX_UNPACKED_BYTES, LiveSetError, formatReport, printable, readLiveSet } from '../src/index.ts';
import type { LiveSetErrorCode, ReadOptions } from '../src/index.ts';
import { MadeUpProject, audioClip, device, liveSet, plugin, track } from './made-up.ts';

let project: MadeUpProject;
beforeAll(async () => {
  project = await MadeUpProject.create();
});
afterAll(async () => {
  await project.remove();
});

/** Reads the file and returns the error it must give. Fails when it gives none, or one that is not a LiveSetError. */
async function refusal(file: string, options?: ReadOptions): Promise<LiveSetError> {
  try {
    await readLiveSet(file, options);
  } catch (error) {
    expect(error).toBeInstanceOf(LiveSetError);
    return error as LiveSetError;
  }
  throw new Error('The file was read, but it should have been refused.');
}

async function refusedAs(code: LiveSetErrorCode, name: string, bytes: Uint8Array | string, options?: ReadOptions): Promise<LiveSetError> {
  const error = await refusal(await project.write(name, bytes), options);
  expect(error.code).toBe(code);
  return error;
}

describe('the limit on the unpacked size', () => {
  it('is 200 MB unless the caller says otherwise', () => {
    expect(DEFAULT_MAX_UNPACKED_BYTES).toBe(200 * 1024 * 1024);
  });

  it('stops a file that unpacks to more than the limit', async () => {
    const xml = liveSet({ tracks: Array.from({ length: 40 }, (_, i) => track({ name: `Track ${i}` })) });
    const error = await refusedAs('too-large', 'made-up-large.als', gzipSync(xml), { maxUnpackedBytes: 4096 });
    expect(error.message).toMatch(/unpacks to more than/);
  });

  it('reads a file that is exactly as large as the limit', async () => {
    const xml = liveSet({ tracks: [track({ name: 'Fits' })] });
    const file = await project.writeSet('made-up-fits.als', xml);
    const size = Buffer.byteLength(xml);
    expect((await readLiveSet(file, { maxUnpackedBytes: size })).unpackedBytes).toBe(size);
    expect((await refusal(file, { maxUnpackedBytes: size - 1 })).code).toBe('too-large');
  });

  it('stops a small file that unpacks to something huge, without unpacking all of it', async () => {
    // 64 MB of spaces inside a comment packs down to about 60 KB.
    const xml = liveSet().replace('<LiveSet>', `<LiveSet><!--${' '.repeat(64 * 1024 * 1024)}-->`);
    const packed = gzipSync(xml);
    expect(packed.length).toBeLessThan(200 * 1024);
    await refusedAs('too-large', 'made-up-bomb.als', packed, { maxUnpackedBytes: 1024 * 1024 });
    // Cut in half, the file still unpacks to far more than the limit before its data ends. A reader
    // that unpacked everything before it looked at the size would call this file cut short.
    await refusedAs('too-large', 'made-up-bomb-cut.als', packed.subarray(0, packed.length / 2), { maxUnpackedBytes: 1024 * 1024 });
    await refusedAs('truncated', 'made-up-bomb-cut.als', packed.subarray(0, packed.length / 2));
  });
});

describe('the limit on how much a Set may hold', () => {
  it('stops a small file made to hold more tracks than any Set has', async () => {
    const error = await refusedAs('too-large', 'made-up-many-tracks.als', gzipSync(liveSet({ tracks: Array.from({ length: 5001 }, (_, i) => `<AudioTrack Id="${i}"/>`) })));
    expect(error.message).toBe('The file holds more than 5,000 tracks. A Live Set does not.');
  });

  it('reads one with many tracks that stays under it', async () => {
    const summary = await readLiveSet(await project.writeSet('made-up-some-tracks.als', liveSet({ tracks: Array.from({ length: 300 }, (_, i) => `<AudioTrack Id="${i}"/>`) })));
    // The 300, and the main track
    expect(summary.tracks.length).toBe(301);
  });
});

describe('the limit on nesting', () => {
  const nested = (levels: number): string => liveSet({ tracks: [track({ devices: [device('Eq8', '<a>'.repeat(levels) + '</a>'.repeat(levels))] })] });

  it('stops a file whose elements are nested too deep', async () => {
    await refusedAs('too-deep', 'made-up-deep.als', gzipSync(nested(DEFAULT_MAX_DEPTH)));
    await refusedAs('too-deep', 'made-up-deep-2.als', gzipSync(nested(20)), { maxDepth: 20 });
  });

  it('reads a file that stays under the limit', async () => {
    const summary = await readLiveSet(await project.writeSet('made-up-not-deep.als', nested(100)));
    expect(summary.tracks[0]!.devices.map((d) => d.element)).toEqual(['Eq8']);
  });
});

describe('DOCTYPE and entities', () => {
  // The decision: a file with a DOCTYPE is refused. Live never writes one, and an entity can only
  // be defined inside one, so refusing it also refuses every entity a file could define.
  it('refuses a file with a DOCTYPE', async () => {
    const error = await refusedAs('doctype', 'made-up-doctype.als', gzipSync(liveSet({ before: '<!DOCTYPE Ableton>\n' })));
    expect(error.message).toMatch(/DOCTYPE/);
  });

  it('refuses a file that points at an outside DTD', async () => {
    await refusedAs('doctype', 'made-up-outside-dtd.als', gzipSync(liveSet({ before: '<!DOCTYPE Ableton SYSTEM "http://127.0.0.1:9/made-up.dtd">\n' })));
  });

  it('refuses a file that defines an entity from another file, and does not read that file', async () => {
    const secret = await project.write('secret.txt', 'MADE-UP-SECRET');
    const doctype = `<!DOCTYPE Ableton [<!ENTITY leak SYSTEM "file:///${secret.replaceAll('\\', '/')}">]>\n`;
    const xml = liveSet({ before: doctype, tracks: [track({ name: 'LEAK_HERE' })] }).replace('LEAK_HERE', '&leak;');
    const error = await refusedAs('doctype', 'made-up-outside-entity.als', gzipSync(xml));
    expect(error.message).not.toContain('MADE-UP-SECRET');
  });

  it('refuses a file that defines entities which grow when used', async () => {
    const doctype = `<!DOCTYPE Ableton [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;"><!ENTITY c "&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;">]>\n`;
    const xml = liveSet({ before: doctype, tracks: [track({ name: 'GROW_HERE' })] }).replace('GROW_HERE', '&c;&c;&c;');
    await refusedAs('doctype', 'made-up-growing-entities.als', gzipSync(xml));
  });

  it('refuses an entity that nothing defines, as XML that is not well-formed', async () => {
    const xml = liveSet({ tracks: [track({ name: 'NAME_HERE' })] }).replace('NAME_HERE', '&nothing;');
    const error = await refusedAs('not-xml', 'made-up-unknown-entity.als', gzipSync(xml));
    expect(error.message).toMatch(/line \d+, column \d+/);
  });

  it('reads the five entities XML itself defines, and character references', async () => {
    const xml = liveSet({ tracks: [track({ name: 'NAME_HERE' })] }).replace('NAME_HERE', 'Bass &amp; Drums &lt;1&gt; &quot;&apos; &#233;&#x1F3B5;');
    const summary = await readLiveSet(await project.writeSet('made-up-entities.als', xml));
    expect(summary.tracks[0]!.name).toBe('Bass & Drums <1> "\' é🎵');
  });
});

describe('files that are not a Live Set, or are damaged', () => {
  const good = gzipSync(liveSet({ tracks: Array.from({ length: 30 }, (_, i) => track({ name: `Track ${i}` })) }));

  it('refuses a file that is not there', async () => {
    expect((await refusal(`${project.folder}/made-up-nowhere.als`)).code).toBe('not-found');
  });

  it('refuses a folder', async () => {
    expect((await refusal(project.folder)).code).toBe('not-a-file');
  });

  it('refuses a file that is not gzip', async () => {
    const error = await refusedAs('not-gzip', 'made-up-plain.als', liveSet());
    expect(error.message).toMatch(/not gzip-compressed/);
    await refusedAs('not-gzip', 'made-up-empty.als', '');
    await refusedAs('not-gzip', 'made-up-one-byte.als', Uint8Array.of(0x1f));
  });

  it('refuses a gzip file that is cut short', async () => {
    const error = await refusedAs('truncated', 'made-up-cut.als', good.subarray(0, Math.floor(good.length / 2)));
    expect(error.message).toMatch(/cut short/);
    await refusedAs('truncated', 'made-up-header-only.als', good.subarray(0, 10));
    await refusedAs('truncated', 'made-up-no-check.als', good.subarray(0, good.length - 4));
  });

  it('refuses a gzip file with damaged data', async () => {
    const damaged = Buffer.from(good);
    damaged.fill(0xff, 40, 80);
    await refusedAs('damaged', 'made-up-damaged.als', damaged);
    // Only the check at the end is wrong: the data unpacks, but is not what was packed.
    const wrongCheck = Buffer.from(good);
    wrongCheck[wrongCheck.length - 8]! ^= 0xff;
    await refusedAs('damaged', 'made-up-wrong-check.als', wrongCheck);
  });

  it('refuses gzip data that is not XML', async () => {
    await refusedAs('not-xml', 'made-up-text.als', gzipSync('This is a made-up text file, not XML.'));
    await refusedAs('not-xml', 'made-up-nothing-inside.als', gzipSync(''));
  });

  it('refuses XML that is not well-formed', async () => {
    const xml = liveSet({ tracks: [track({ name: 'One' })] });
    const cut = await refusedAs('not-xml', 'made-up-cut-xml.als', gzipSync(xml.slice(0, Math.floor(xml.length / 2))));
    expect(cut.message).toMatch(/not well-formed XML \(line \d+, column \d+: /);
    await refusedAs('not-xml', 'made-up-wrong-close.als', gzipSync(xml.replace('</Tracks>', '</Track>')));
    await refusedAs('not-xml', 'made-up-two-roots.als', gzipSync(`${xml}<Ableton/>`));
  });

  it('refuses unpacked data that is not UTF-8', async () => {
    const bytes = Buffer.concat([Buffer.from('<?xml version="1.0" encoding="UTF-8"?><Ableton Creator="'), Buffer.from([0xff, 0xfe, 0xc0]), Buffer.from('"><LiveSet/></Ableton>')]);
    const error = await refusedAs('not-xml', 'made-up-not-utf8.als', gzipSync(bytes));
    expect(error.message).toMatch(/not UTF-8/);
  });

  it('refuses well-formed XML that is not a Live Set', async () => {
    await refusedAs('not-live-set', 'made-up-other-root.als', gzipSync('<?xml version="1.0"?><Project><LiveSet/></Project>'));
    // A device preset has the same root element as a Set.
    await refusedAs('not-live-set', 'made-up-preset.als', gzipSync('<?xml version="1.0"?><Ableton Creator="Ableton Live 11.3.4"><GroupDevicePreset/></Ableton>'));
  });

  it('keeps text from the file out of the error it gives', async () => {
    const xml = liveSet().replace('<LiveSet>', '<LiveSet><\u009b2Jbroken ');
    const error = await refusedAs('not-xml', 'made-up-loud-error.als', gzipSync(xml));
    expect(error.message).not.toMatch(/\p{Cc}/u);
  });
});

describe('names are untrusted text', () => {
  // Each of these could move the cursor, clear the screen, start a new line or turn the text
  // around when printed to a terminal as it is.
  const harmful: [string, string][] = [
    ['a line break as a character reference', 'First&#10;Skipped, because: nothing&#13;'],
    ['a tab', 'One&#9;Two'],
    ['a C1 control character', 'Clear\u009b2J'],
    ['a right-to-left override', 'evil\u202egnp.exe'],
    ['a line separator', 'One\u2028Two\u2029Three'],
  ];
  const withName = (name: string, declaration?: string): string => liveSet({
    ...(declaration ? { declaration } : {}),
    tracks: [track({
      name: 'NAME_HERE',
      arrangement: [audioClip({ name: 'NAME_HERE', sample: { type: 0, absolute: 'Q:/made-up/NAME_HERE.wav' } })],
      devices: [plugin('Vst3PluginInfo', 'NAME_HERE')],
    })],
    locators: [{ name: 'NAME_HERE', time: 4 }],
  }).replaceAll('NAME_HERE', name);
  let cleanLines: number;

  beforeAll(async () => {
    cleanLines = formatReport(await readLiveSet(await project.writeSet('made-up-clean-names.als', withName('Plain')))).split('\n').length;
  });

  it.each(harmful)('prints no control character for %s', async (_, name) => {
    const summary = await readLiveSet(await project.writeSet('made-up-harmful-names.als', withName(name)));
    // The result keeps the text as the Set has it. Only printing cleans it.
    expect(summary.tracks[0]!.name).toMatch(/[\p{Cc}\u2028\u2029\u202e]/u);
    const report = formatReport(summary);
    expect(report.replaceAll('\n', '')).not.toMatch(/[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u);
    expect(report.split('\n')).toHaveLength(cleanLines);
  });

  it('prints no escape character from a Set that says it is XML 1.1', async () => {
    // XML 1.1 allows a reference to the escape character. XML 1.0 does not: there the file is refused.
    const name = 'Calm&#27;[2J&#27;]0;made-up title&#7;';
    const summary = await readLiveSet(await project.writeSet('made-up-escape.als', withName(name, '<?xml version="1.1" encoding="UTF-8"?>')));
    expect(summary.tracks[0]!.name).toContain('\u001b[2J');
    expect(formatReport(summary)).not.toContain('\u001b');
    await refusedAs('not-xml', 'made-up-escape-1-0.als', gzipSync(withName(name)));
  });

  it('prints text that looks like a command or a format as it is', async () => {
    const name = '$(made-up) `cmd` %s {0} ../../x <b>';
    const summary = await readLiveSet(await project.writeSet('made-up-odd-names.als', withName(name.replaceAll('<', '&lt;'))));
    expect(formatReport(summary)).toContain(`"${name}"`);
  });

  it('cuts a very long name', async () => {
    const summary = await readLiveSet(await project.writeSet('made-up-long-name.als', withName('long '.repeat(5000))));
    const longest = Math.max(...formatReport(summary).split('\n').map((line) => line.length));
    expect(longest).toBeLessThan(600);
  });

  it('strips control characters and marks that reorder text', () => {
    expect(printable('a\u0000b\u001b[31mc\u007fd\u0085e\u202ef\u2066g\r\nh')).toBe('ab[31mcdefgh');
    expect(printable('  kept: é 🎵 \u200d  ')).toBe('kept: é 🎵 \u200d');
    expect(printable('abcdef', 4)).toBe('abc…');
    expect(printable(null)).toBe('');
  });
});
