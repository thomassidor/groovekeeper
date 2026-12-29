// The patch steps the engine sends, applied to a copy.
import { describe, expect, test } from 'vitest';
import { applyPatch } from '../src/index.ts';

describe('applying a patch', () => {
  const before = { name: 'a', list: [{ id: 'x', n: 1 }, { id: 'y', n: 2 }], 'odd/key~': 1, deep: { inner: { value: 1 } } };

  test('add, remove and replace, in objects and lists', () => {
    const after = applyPatch(before, [
      { op: 'replace', path: '/name', value: 'b' },
      { op: 'remove', path: '/list/0' },
      { op: 'add', path: '/list/1', value: { id: 'z', n: 3 } },
      { op: 'add', path: '/list/-', value: { id: 'w', n: 4 } },
      { op: 'replace', path: '/list/0/n', value: 20 },
      { op: 'remove', path: '/odd~1key~0' },
      { op: 'add', path: '/fresh', value: null },
      { op: 'replace', path: '/deep/inner/value', value: 2 },
    ]);
    expect(after).toEqual({ name: 'b', list: [{ id: 'y', n: 20 }, { id: 'z', n: 3 }, { id: 'w', n: 4 }], fresh: null, deep: { inner: { value: 2 } } });
  });

  test('the old copy is left as it was, and what did not change is shared', () => {
    const frozen = structuredClone(before);
    const after = applyPatch(before, [{ op: 'replace', path: '/list/1/n', value: 9 }]);
    expect(before).toEqual(frozen);
    expect(after.list[0]).toBe(before.list[0]);
    expect(after.deep).toBe(before.deep);
    expect(after.list[1]).not.toBe(before.list[1]);
  });

  test('the whole document can be replaced', () => {
    expect(applyPatch<unknown>(before, [{ op: 'add', path: '', value: { only: 1 } }])).toEqual({ only: 1 });
  });

  test('a step that does not fit is an error, never a guess', () => {
    expect(() => applyPatch(before, [{ op: 'remove', path: '/list/5' }])).toThrow();
    expect(() => applyPatch(before, [{ op: 'replace', path: '/missing', value: 1 }])).toThrow();
    expect(() => applyPatch(before, [{ op: 'replace', path: '/missing/deeper', value: 1 }])).toThrow();
    expect(() => applyPatch(before, [{ op: 'add', path: '/list/one', value: 1 }])).toThrow();
    expect(() => applyPatch(before, [{ op: 'add', path: 'name', value: 1 }])).toThrow();
    expect(() => applyPatch(before, [{ op: 'replace', path: '/name/x', value: 1 }])).toThrow();
  });

  test('a key named like something every object has is just a key', () => {
    const after = applyPatch<Record<string, unknown>>({}, [{ op: 'add', path: '/__proto__', value: { polluted: true } }]);
    expect(Object.hasOwn(after, '__proto__')).toBe(true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(() => applyPatch<Record<string, unknown>>({}, [{ op: 'replace', path: '/toString', value: 1 }])).toThrow();
  });
});
