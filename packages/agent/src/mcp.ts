// The same tools for an AI from outside (SPEC section 9): Claude Code, or another client on this computer, works on
// the open project through MCP while the window follows.
//
// What holds:
// - It listens on 127.0.0.1 only, on a port of its own, and answers only to its bearer token, which is random and
//   made anew every time it starts. A request that names another host or comes from a web page is refused.
// - The tools are the stage tools of the built-in AI, with their rules and limits: every edit has a reason and a
//   goal, is measured before and after, and is taken back if it made its goal worse. Transport, export, history and
//   lock commands are not among them.
// - While the app's own AI is at work, every call that would touch the project answers BUSY.
// - A client says which stage it is working on with begin_stage, and is told that stage's instructions. A checkpoint
//   is left before it starts, so that the user can go back.
// - There is no ask_user: a client from outside has a user of its own to ask.
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { checkAnswer } from 'keeperkit/llm';
import { createMcp, type McpTool } from 'keeperkit/mcp';
import type { Commands } from '../../protocol/src/generated.ts';
import type { AgentEngine } from './measure.ts';
import { commandLine } from './protocol-text.ts';
import { newRunId } from './run.ts';
import type { Moment } from './moments.ts';
import { Session, type Action, type SessionOptions } from './session.ts';
import { allowed, editTools, presets, stageInstructions, stageNames, stages, systemPrompt, usualLimits, type Arrangement, type EditTool, type Flair, type Limits, type MasterTarget, type Stage } from './stages.ts';

export interface McpServerOptions {
  engine: AgentEngine;
  /** true while the app's own AI is at work on the project. */
  busy(): boolean;
  /** 0, as it is when left out: any free port. */
  port?: number;
  version?: string;
  /** What the user set in the brief, read when a stage begins. */
  target?(): MasterTarget;
  limits?(): Partial<Limits>;
  arrangement?(): Arrangement;
  flair?(): Flair;
  /** Arrange: true where the arrangement is kept and only the moments are the stage's work. */
  momentsOnly?(): boolean;
  /** Arrange: the moments there are when a stage begins, and who is told when one is added or taken out. */
  moments?(): Moment[];
  onMoments?: SessionOptions['onMoments'];
  onAction?: SessionOptions['onAction'];
  onWorking?: SessionOptions['onWorking'];
  /** A stage was begun or finished by the client: the window says so. */
  onStage?(stage: Stage, state: 'begun' | 'finished'): void;
}

export interface McpServer {
  port: number;
  /** What a client sends as "Authorization: Bearer …". Not for a command line or a log. */
  token: string;
  url: string;
  stop(): Promise<void>;
}

const busyWords = "BUSY: Groovekeeper's own AI is at work on this project. Nothing was done. Try again when its stage has ended.";
const stageSchema = { type: 'object', properties: { stage: { enum: [...stages] } }, required: ['stage'], additionalProperties: false };

/** Starts the server. It runs until stop(). */
export async function startMcpServer(options: McpServerOptions): Promise<McpServer> {
  const { engine } = options;
  const limits = (): Limits => ({ ...usualLimits, ...(options.limits?.() ?? {}) });
  const target = (): MasterTarget => options.target?.() ?? presets.streaming;
  const instructions = (stage: Stage): string => stageInstructions(stage, limits(), target(), options.arrangement?.() ?? 'improve', options.flair?.() ?? 'none', options.momentsOnly?.() ?? false);
  let current: Session | null = null;
  // The edits of each stage that was left unfinished, for when it is begun again
  const done = new Map<Stage, Action[]>();

  // The tools of every stage, each once. An edit tool lists the commands of all stages: which of them the stage in
  // hand takes is checked when it is called, as for the built-in AI.
  const shown = new Map<string, McpTool>();
  for (const stage of ['mix', 'arrange', 'master', 'prepare'] as Stage[]) {
    // (With flair, so that the moment tools of Arrange are among them: whether the user asked for any is checked
    // when one is called)
    for (const tool of new Session({ engine, stage, runId: 'mcp', source: 'mcp', flair: 'plenty' }).tools()) {
      if (tool.name === 'ask_user' || shown.has(tool.name)) continue;
      let description = tool.description ?? '';
      let inputSchema = tool.input_schema as Record<string, unknown>;
      if ((editTools as readonly string[]).includes(tool.name)) {
        const all = [...new Set(stages.flatMap((one) => allowed[one][tool.name as EditTool] ?? []))];
        const more = all.filter((command) => !(allowed[stage][tool.name as EditTool] ?? []).includes(command));
        description = [
          description.replace('The commands of this stage,', 'The commands,'),
          ...(more.length ? ['In other stages also:', ...more.map((command) => commandLine(command as keyof Commands))] : []),
          'Which of these a stage takes is checked when you call: a command of another stage is refused, in words.',
        ].join('\n');
        inputSchema = structuredClone(inputSchema);
        (inputSchema as { properties: { commands: { items: { properties: { command: { enum: string[] } } } } } }).properties.commands.items.properties.command.enum = all;
      }
      shown.set(tool.name, {
        name: tool.name,
        description,
        inputSchema,
        run: async (args) => {
          if (options.busy()) return { text: busyWords, isError: true };
          if (!current) return { text: `Say first which stage you are working on: call begin_stage with one of ${stages.join(', ')}. It answers with what that stage is for.`, isError: true };
          const mine = current.tools().find((one) => one.name === tool.name);
          if (!mine) return { text: `The ${stageNames[current.stage]} stage has no ${tool.name}. Its tools: ${current.tools().map((one) => one.name).filter((name) => name !== 'ask_user').join(', ')}.`, isError: true };
          const problems = checkAnswer(mine.input_schema, args);
          if (problems.length) return { text: `The input does not fit ${tool.name}: ${problems.slice(0, 5).join('; ')}.`, isError: true };
          const session = current;
          const result = await mine.run(args, { call: { name: tool.name, input: args }, turn: 0, messages: [] } as never);
          if (session.ended && current === session) {
            current = null;
            options.onStage?.(session.stage, 'finished');
          }
          if (typeof result === 'string') return { text: result };
          // A picture goes on as MCP has it
          return { text: result.text, isError: !!result.isError, ...(result.image ? { image: { data: result.image.data, mimeType: result.image.mediaType } } : {}) };
        },
      });
    }
  }

  const tools: McpTool[] = [
    {
      name: 'begin_stage',
      description: `Says which stage you are working on, and answers with the rules and what that stage is for. Call it before anything else, and again to go on to another stage. The stages, in order: ${stages.map((stage) => `${stage} (${stageNames[stage]})`).join(', ')}. A checkpoint is left first, so that the user can go back.`,
      inputSchema: stageSchema,
      run: async (args) => {
        if (options.busy()) return { text: busyWords, isError: true };
        const stage = args.stage as Stage;
        if (!stages.includes(stage)) return { text: `There is no stage "${String(args.stage)}". The stages: ${stages.join(', ')}.`, isError: true };
        // The stage that is in hand, asked for again: it goes on as it is, with what it has used of its limits
        if (current && current.stage === stage && !current.ended) return `${systemPrompt(stage)}\n\n${instructions(stage)}\n\nYou are a client from outside the app: there is no ask_user. Ask your own user what only they can decide.`;
        const earlier = current && !current.ended ? current : null;
        current?.stop();
        // What an earlier go at this stage did counts towards its limits: beginning it again is not a way round them
        if (earlier) done.set(earlier.stage, earlier.actions);
        const runId = newRunId();
        await engine.command('history.checkpoint', { meta: { source: 'mcp', runId }, name: `Before ${stageNames[stage]}, from outside` });
        current = new Session({ earlier: done.get(stage) ?? [], engine, stage, runId, source: 'mcp', limits: limits(), target: target(), flair: options.flair?.() ?? 'none', momentsOnly: options.momentsOnly?.() ?? false, moments: options.moments?.() ?? [], onMoments: options.onMoments, onAction: options.onAction, onWorking: options.onWorking });
        options.onStage?.(stage, 'begun');
        return `${systemPrompt(stage)}\n\n${instructions(stage)}\n\nYou are a client from outside the app: there is no ask_user. Ask your own user what only they can decide.`;
      },
    },
    {
      name: 'get_stage_instructions',
      description: 'What a stage is for and what it has to reach, without beginning it. Changes nothing.',
      inputSchema: stageSchema,
      annotations: { readOnlyHint: true },
      run: (args) => (stages.includes(args.stage as Stage) ? instructions(args.stage as Stage) : { text: `There is no stage "${String(args.stage)}". The stages: ${stages.join(', ')}.`, isError: true }),
    },
    {
      name: 'get_plugin_profiles',
      description: "The user's own plugins that were found on this computer, with what the user said of each: whether the AI may use it, and what its parameters are called. Changes nothing.",
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true },
      run: async () => {
        const meta = { source: 'mcp' as const };
        const { plugins } = await engine.command('plugin.list', { meta });
        if (!plugins.length) return 'No plugins of the user have been found. The built-in effects are listed by get_effect.';
        const lines: string[] = [];
        for (const plugin of plugins.slice(0, 30)) {
          const { profile } = await engine.command('plugin.getProfile', { meta, plugin: plugin.id });
          lines.push(`${plugin.id} · "${profile.name}" by ${profile.maker || 'an unnamed maker'} · ${profile.aiMayUse ? 'the AI may use it' : 'NOT for the AI: the user has not allowed it'} · ${profile.parameters.length} parameters described`);
        }
        if (plugins.length > 30) lines.push(`…and ${plugins.length - 30} more.`);
        return lines.join('\n');
      },
    },
    ...shown.values(),
  ];

  const mcp = createMcp({
    name: 'groovekeeper',
    version: options.version ?? '0.0.0',
    title: 'Groovekeeper',
    instructions: 'Tools to prepare, arrange, mix and master the song that is open in Groovekeeper, while its window follows. Call begin_stage first. Every edit has a reason and a goal, is measured before and after, and is taken back if it made its goal worse.',
    tools,
  });

  const token = randomBytes(32).toString('hex');
  const wanted = Buffer.from(`Bearer ${token}`);
  const http = createServer((request, response) => {
    const say = (status: number, words: string, headers: Record<string, string> = {}): void => void response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', ...headers }).end(words);
    // Only this computer, by its own name: a page elsewhere that points a name at 127.0.0.1 is turned away
    const host = (request.headers.host ?? '').replace(/:\d+$/, '');
    if (host !== '127.0.0.1' && host !== 'localhost') return say(403, 'This server answers on 127.0.0.1 only.');
    const given = Buffer.from(request.headers.authorization ?? '');
    if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return say(401, 'A bearer token is needed. The app shows where it is kept.', { 'www-authenticate': 'Bearer' });
    if ((request.url ?? '').split('?')[0] !== '/mcp') return say(404, 'The MCP server is at /mcp.');
    void mcp.handle(request, response).catch(() => (response.headersSent ? response.end() : say(500, 'The request could not be answered.')));
  });
  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(options.port ?? 0, '127.0.0.1', resolve);
  });
  const { port } = http.address() as AddressInfo;
  return {
    port,
    token,
    url: `http://127.0.0.1:${port}/mcp`,
    stop: () =>
      new Promise<void>((resolve) => {
        current?.stop();
        current = null;
        http.close(() => resolve());
        http.closeAllConnections();
      }),
  };
}
