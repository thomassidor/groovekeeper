// The patch steps the engine sends, applied to a copy.
import { describe, expect, test } from 'vitest';
import { ProjectMirror, applyPatch, type EngineEvent, type Events, type Project, type ProjectSource } from '../src/index.ts';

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

// A made-up engine for the mirror: it holds a "project" that is only a revision and a brief, answers when the test
// lets it, and sends events when the test says so. That way the test decides what arrives first.
describe('a mirror, whatever arrives first', () => {
  type Change = Events['project.changed'];

  function made() {
    let listener: (event: EngineEvent) => void = () => {};
    const waiting: Array<() => void> = [];
    let state = { revision: 1, brief: 'one' };
    let asked = 0;

    const source: ProjectSource = {
      command: () => {
        asked++;
        // The answer holds what the project is at the moment of asking, and comes when the test lets it
        const answer = { detail: 'full' as const, project: { ...state } as unknown as Project };
        return new Promise((resolve) => waiting.push(() => resolve(answer)));
      },
      onEvent: (l) => {
        listener = l;
      },
    };

    return {
      source,
      asked: () => asked,
      /** The engine changes its project. The event is returned, for the test to deliver when it wants. */
      change(brief: string): Change {
        const from = state.revision;
        state = { revision: from + 1, brief };
        return { fromRevision: from, revision: from + 1, patch: [{ op: 'replace', path: '/brief', value: brief }, { op: 'replace', path: '/revision', value: from + 1 }] };
      },
      deliver: (change: Change) => listener({ name: 'project.changed', params: change }),
      opened: () => listener({ name: 'project.opened', params: { summary: {} as never } }),
      /** Lets the oldest answer that is still held back arrive. */
      async answer() {
        waiting.shift()!();
        await new Promise((resolve) => setTimeout(resolve, 0));
      },
    };
  }

  const briefOf = (mirror: ProjectMirror): unknown => (mirror.project as unknown as { brief: string } | null)?.brief;

  async function following(engine: ReturnType<typeof made>): Promise<ProjectMirror> {
    const coming = ProjectMirror.follow(engine.source);
    await engine.answer();
    return coming;
  }

  test('events in their order are applied one by one, with no fetch', async () => {
    const engine = made();
    const mirror = await following(engine);
    engine.deliver(engine.change('two'));
    engine.deliver(engine.change('three'));
    expect(briefOf(mirror)).toBe('three');
    expect(mirror.project!.revision).toBe(3);
    expect(engine.asked()).toBe(1);
    expect(mirror.refetched).toBe(0);
  });

  test('a change that comes before the answer it follows is applied after it', async () => {
    const engine = made();
    const mirror = await following(engine);

    // The whole state is asked for at revision 1. Then the project changes. The event overtakes the answer.
    const refreshed = mirror.refresh();
    const change = engine.change('two');
    engine.deliver(change);
    await engine.answer();
    await refreshed;

    expect(briefOf(mirror)).toBe('two');
    expect(mirror.project!.revision).toBe(2);
    expect(engine.asked()).toBe(2); // the change was applied to the answer: nothing was fetched a third time
  });

  test('a change the answer already holds is passed over', async () => {
    const engine = made();
    const mirror = await following(engine);

    // The project changes, then the whole state is asked for, then the event arrives late
    const change = engine.change('two');
    const refreshed = mirror.refresh();
    await engine.answer();
    await refreshed;
    engine.deliver(change);

    expect(briefOf(mirror)).toBe('two');
    expect(engine.asked()).toBe(2);
    expect(mirror.refetched).toBe(0);
  });

  test('a change that was missed makes it fetch, and what comes meanwhile waits its turn', async () => {
    const engine = made();
    const mirror = await following(engine);

    engine.change('two'); // never delivered
    engine.deliver(engine.change('three'));
    expect(mirror.refetched).toBe(1);
    expect(briefOf(mirror)).toBe('one'); // until the answer is there

    const later = engine.change('four');
    engine.deliver(later); // while the answer, which holds revision 3, is on its way
    await engine.answer();
    await mirror.settled();
    expect(briefOf(mirror)).toBe('four');
    expect(mirror.project!.revision).toBe(4);
    expect(engine.asked()).toBe(2);
  });

  test('another project being opened is fetched whole', async () => {
    const engine = made();
    const mirror = await following(engine);
    const seen: unknown[] = [];
    mirror.onChange((project) => seen.push(project?.revision ?? null));
    engine.opened();
    await engine.answer();
    await mirror.settled();
    expect(engine.asked()).toBe(2);
    expect(seen).toEqual([1]);
  });
});
