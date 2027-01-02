// What the main process holds the window and the system to (src/guards.ts), without a window: which commands
// choose a place on the disk, also from inside a batch, and when the system's keychain really keeps a secret.
import { describe, expect, test } from 'vitest';
import { keepsSecrets, notTaken } from '../src/guards.ts';

describe('the window does not choose places on the disk', () => {
  test('a command that names a place is not taken, whatever else it says', () => {
    expect(notTaken('project.open', { folder: 'C:\\made up\\Song' })).toBe('place');
    expect(notTaken('project.create', { folder: '/made-up/Song', name: 'Song' })).toBe('place');
    expect(notTaken('asset.import', { path: '/made-up/tone.wav' })).toBe('place');
    expect(notTaken('asset.import', {})).toBe('place');
    expect(notTaken('sample.measure', { path: '/made-up/any.wav' })).toBe('place');
    expect(notTaken('batch.apply', { commands: [{ command: 'sample.measure', params: { path: '/made-up/any.wav' } }] })).toBe('place');
    expect(notTaken('render.export', { path: '/made-up/out.wav' })).toBe('place');
    expect(notTaken('plugin.scan', { folders: ['/made-up/plugins'] })).toBe('place');
  });

  test('the same commands without a place, and every other command, are taken', () => {
    expect(notTaken('render.export', { bitDepth: 24 })).toBeNull();
    expect(notTaken('plugin.scan', {})).toBeNull();
    expect(notTaken('track.create', { kind: 'audio', name: 'path' })).toBeNull();
    expect(notTaken('batch.apply', { commands: [{ command: 'track.delete', params: { trackId: 'trk_000000000000' } }, { command: 'track.create', params: { kind: 'return', name: 'Room' } }] })).toBeNull();
    expect(notTaken('batch.apply', { commands: [] })).toBeNull();
    // What is no list of commands is the engine's to refuse: nothing in it can name a place
    expect(notTaken('batch.apply', {})).toBeNull();
    expect(notTaken('batch.apply', { commands: 'asset.import' })).toBeNull();
  });

  test('a batch is looked into: what it carries is held to the same', () => {
    // A path on another computer, as the engine would go and ask for it
    const asset = { command: 'asset.import', params: { path: '\\\\made-up-host\\share\\x.wav' } };
    expect(notTaken('batch.apply', { commands: [asset] })).toBe('place');
    expect(notTaken('batch.apply', { commands: [{ command: 'track.create', params: { kind: 'audio', name: 'Bass' } }, asset] })).toBe('place');
    expect(notTaken('batch.apply', { commands: [{ command: 'asset.import' }] })).toBe('place');
    expect(notTaken('batch.apply', { commands: [{ command: 'project.open', params: { folder: '/made-up/Song' } }] })).toBe('place');
    expect(notTaken('batch.apply', { commands: [{ command: 'render.export', params: { path: '/made-up/out.wav' } }] })).toBe('place');
    expect(notTaken('batch.apply', { commands: [{ command: 'plugin.scan', params: { folders: [] } }] })).toBe('place');
    // A batch inside a batch: the engine takes none, and it is looked into all the same
    expect(notTaken('batch.apply', { commands: [{ command: 'batch.apply', params: { commands: [asset] } }] })).toBe('place');
  });

  test('what a batch carries has to say in plain text which command it is', () => {
    // A name that is an object reads as no name here, and would be written out as the name when it is sent
    // eslint-disable-next-line no-new-wrappers
    const posing = { command: new String('asset.import'), params: { path: '/made-up/tone.wav' } };
    expect(notTaken('batch.apply', { commands: [posing] })).toBe('not-a-command');
    for (const not of [null, 'asset.import', 7, [], {}, { params: { path: 'x' } }]) expect(notTaken('batch.apply', { commands: [not] }), JSON.stringify(not)).toBe('not-a-command');
  });
});

describe('when the system keeps a secret', () => {
  const keychain = (available: boolean, backend?: string) => ({ isEncryptionAvailable: () => available, ...(backend ? { getSelectedStorageBackend: () => backend } : {}) });

  test('where the system says it can, it does: Windows and macOS have one keychain', () => {
    expect(keepsSecrets(keychain(true), 'win32')).toBe(true);
    expect(keepsSecrets(keychain(true), 'darwin')).toBe(true);
    expect(keepsSecrets(keychain(false), 'win32')).toBe(false);
    expect(keepsSecrets(keychain(false), 'darwin')).toBe(false);
  });

  test('on Linux only a real keyring counts: without one the "encryption" has a password every computer knows', () => {
    expect(keepsSecrets(keychain(true, 'gnome_libsecret'), 'linux')).toBe(true);
    expect(keepsSecrets(keychain(true, 'kwallet6'), 'linux')).toBe(true);
    expect(keepsSecrets(keychain(true, 'basic_text'), 'linux')).toBe(false);
    expect(keepsSecrets(keychain(false, 'gnome_libsecret'), 'linux')).toBe(false);
    // That name means nothing on the other systems
    expect(keepsSecrets(keychain(true, 'basic_text'), 'win32')).toBe(true);
  });
});
