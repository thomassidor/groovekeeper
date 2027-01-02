// The MCP server against the real engine: an AI from outside works on the open project with the same tools, on this
// computer only and with its token, and is told BUSY while the app's own AI is at work.
import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { EngineClient, startEngine, type RunningEngine } from '../../protocol/src/index.ts';
import { engineProgram } from '../../protocol/test/find-engine.ts';
import { startMcpServer, type Action, type McpServer } from '../src/index.ts';
import { makeSong, user, type Song } from './song.ts';

interface Answer {
  status: number;
  body: string;
}

describe.skipIf(!engineProgram)('the MCP server', () => {
  let engine: RunningEngine;
  let client: EngineClient;
  let scratch: string;
  let song: Song;
  let server: McpServer;
  let busy = false;
  const actions: Action[] = [];
  const told: string[] = [];
  let id = 0;

  const post = (message: unknown, headers: Record<string, string> = {}): Promise<Answer> =>
    new Promise((resolve, reject) => {
      const sent = request(
        { host: '127.0.0.1', port: server.port, path: '/mcp', method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${server.token}`, ...headers } },
        (response) => {
          let body = '';
          response.on('data', (piece: Buffer) => (body += piece.toString('utf8')));
          response.on('end', () => resolve({ status: response.statusCode ?? 0, body }));
        },
      );
      sent.on('error', reject);
      sent.end(JSON.stringify(message));
    });
  const rpc = async (method: string, params: unknown = {}): Promise<Record<string, any>> => {
    const answer = await post({ jsonrpc: '2.0', id: ++id, method, params });
    expect(answer.status).toBe(200);
    return (JSON.parse(answer.body) as { result: Record<string, any> }).result;
  };
  const tool = async (name: string, args: Record<string, unknown> = {}): Promise<{ text: string; isError: boolean }> => {
    const result = await rpc('tools/call', { name, arguments: args });
    return { text: (result.content as Array<{ text: string }>).map((one) => one.text).join('\n'), isError: !!result.isError };
  };

  beforeAll(async () => {
    scratch = mkdtempSync(join(tmpdir(), 'gk-agent-mcp-'));
    engine = await startEngine({ program: engineProgram!, device: 'clock' });
    client = await EngineClient.connect(engine.port, engine.token);
    song = await makeSong(client, scratch, 'From outside');
    server = await startMcpServer({ engine: client, busy: () => busy, version: '1.2.3', onAction: (action) => actions.push(action), onStage: (stage, state) => told.push(`${stage} ${state}`) });
  });

  afterAll(async () => {
    await server?.stop();
    client?.close();
    await engine?.stop();
    rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  test('it answers on this computer only, and only to its token', async () => {
    expect(server.url).toBe(`http://127.0.0.1:${server.port}/mcp`);
    expect(server.token).toMatch(/^[0-9a-f]{64}$/);
    const hello = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'a test', version: '1' } } };
    expect(await post(hello, { authorization: '' })).toMatchObject({ status: 401 });
    expect(await post(hello, { authorization: `Bearer ${'0'.repeat(64)}` })).toMatchObject({ status: 401 });
    expect(await post(hello, { authorization: server.token })).toMatchObject({ status: 401 });
    // A page elsewhere that has a name point at this computer
    expect(await post(hello, { host: 'made-up.example' })).toMatchObject({ status: 403 });
    expect(await post(hello, { origin: 'https://made-up.example' })).toMatchObject({ status: 403 });
    const answer = await post(hello);
    expect(answer.status).toBe(200);
    expect(JSON.parse(answer.body).result.serverInfo).toMatchObject({ name: 'groovekeeper', version: '1.2.3' });
    // The token is in no answer
    expect(answer.body).not.toContain(server.token);
  });

  test('the tools are the stage tools, without transport, export, history, locks or ask_user', async () => {
    const { tools } = await rpc('tools/list');
    const names = (tools as Array<{ name: string }>).map((one) => one.name);
    expect(names).toEqual([
      'begin_stage', 'get_stage_instructions', 'get_plugin_profiles',
      'get_project', 'get_track', 'get_parts', 'get_effect', 'look_at_plugin', 'measure', 'compare', 'get_actions',
      'edit_mix', 'edit_plugins', 'edit_automation', 'edit_clips', 'finish_stage', 'get_moments', 'add_moment', 'remove_moment', 'edit_sections', 'set_tempo',
    ]);
    const offered = (tools as Array<{ name: string; inputSchema: any }>).filter((one) => one.name.startsWith('edit_')).flatMap((one) => one.inputSchema.properties.commands.items.properties.command.enum as string[]);
    expect(offered).toContain('clip.add');
    expect(offered).toContain('section.choose');
    expect(offered.filter((command) => /^(transport|render|history|project|asset|engine|audio)\.|[lL]ock/.test(command))).toEqual([]);
    // What the user's own plugins are, read only: none were looked for in this test
    expect(await tool('get_plugin_profiles')).toEqual({ text: 'No plugins of the user have been found. The built-in effects are listed by get_effect.', isError: false });
    expect((await tool('get_stage_instructions', { stage: 'master' })).text).toMatch(/^Stage: Master\./);
  });

  test('a stage is begun, an edit is measured and kept, and the stage is finished', async () => {
    const early = await tool('measure', { what: 'mix' });
    expect(early).toMatchObject({ isError: true });
    expect(early.text).toContain('call begin_stage');

    const begun = await tool('begin_stage', { stage: 'mix' });
    expect(begun.isError).toBe(false);
    expect(begun.text).toContain('Stage: Mix.');
    expect(begun.text).toContain('there is no ask_user');
    expect(told).toEqual(['mix begun']);
    const project = async () => (await client.command('project.getState', { meta: user, detail: 'full' })).project!;
    expect((await project()).checkpoints.map((one) => one.name)).toEqual(['Before Mix, from outside']);

    expect((await tool('get_project')).text).toContain('"Guitar"');
    const edit = await tool('edit_mix', {
      reason: 'The guitar comes down, so that the voice is heard.',
      goal: { measure: 'integrated_lufs', of: song.guitar, direction: 'down' },
      commands: [{ command: 'track.setVolume', params: { trackId: song.guitar, volumeDb: -18 } }],
    });
    expect(edit.isError).toBe(false);
    expect(edit.text).toMatch(/^Kept\b/);
    expect(edit.text).toContain('before');
    expect((await project()).tracks.find((track) => track.id === song.guitar)!.volumeDb).toBe(-18);
    expect(actions.map((action) => [action.tool, action.outcome])).toEqual([['edit_mix', 'kept']]);

    // Begun again while it is in hand, the stage goes on as it is: no second checkpoint, and its edits still count
    expect((await tool('begin_stage', { stage: 'mix' })).text).toContain('Stage: Mix.');
    expect((await project()).checkpoints.map((one) => one.name)).toEqual(['Before Mix, from outside']);
    expect((await tool('get_actions')).text).toContain('1. Kept');
    // The moment tools of Arrange are listed, and are not the Mix stage's
    expect((await tool('get_moments')).text).toContain('The Mix stage has no get_moments.');

    // What another stage takes, what no stage takes, and what does not fit
    const other = await tool('edit_clips', { reason: 'A clip is added to the bass.', goal: { measure: 'problems', of: 'mix', direction: 'down' }, commands: [{ command: 'clip.add', params: {} }] });
    expect(other.isError).toBe(true);
    const never = await tool('edit_mix', { reason: 'The song is played.', goal: { measure: 'problems', of: 'mix', direction: 'down' }, commands: [{ command: 'transport.play', params: {} }] });
    expect(never.isError).toBe(true);
    expect((await tool('edit_mix', { commands: 'all of them' })).text).toContain('The input does not fit edit_mix');
    expect((await tool('edit_sections', { reason: 'A new section.', goal: { measure: 'problems', of: 'mix', direction: 'down' }, commands: [] })).text).toContain('The Mix stage has no edit_sections.');

    // While the app's own AI is at work, nothing from outside touches the project
    busy = true;
    const waiting = await tool('edit_mix', { reason: 'The bass comes down a little.', goal: { measure: 'integrated_lufs', of: song.bass, direction: 'down' }, commands: [{ command: 'track.setVolume', params: { trackId: song.bass, volumeDb: -15 } }] });
    expect(waiting).toMatchObject({ isError: true });
    expect(waiting.text).toMatch(/^BUSY: /);
    expect((await tool('begin_stage', { stage: 'master' })).text).toMatch(/^BUSY: /);
    expect((await tool('get_stage_instructions', { stage: 'mix' })).isError).toBe(false);
    busy = false;
    expect((await project()).tracks.find((track) => track.id === song.bass)!.volumeDb).toBe(-12);

    const finished = await tool('finish_stage', { summary: 'The guitar was turned down 6 dB so that the voice is heard.', needs_ear: ['Whether the voice now sits in front.'] });
    expect(finished.isError).toBe(false);
    expect(told).toEqual(['mix begun', 'mix finished']);
    expect((await tool('measure', { what: 'mix' })).text).toContain('call begin_stage');
  }, 120000);

  test('once stopped, it is gone', async () => {
    await server.stop();
    await expect(post({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).rejects.toThrow();
  });
});
