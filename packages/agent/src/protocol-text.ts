// The engine's commands in words a model can act on, made from the protocol file itself: what each command is for
// and what it takes. So a tool's description can't drift from what the engine accepts.
import { readFileSync } from 'node:fs';
import { EFFECTS, type Commands } from '../../protocol/src/generated.ts';

type Schema = Record<string, unknown>;
const protocol = JSON.parse(readFileSync(new URL('../../protocol/schema/protocol.json', import.meta.url), 'utf8')) as { definitions: unknown; commands: unknown };
const definitions = protocol.definitions as unknown as Record<string, Schema>;
const commands = protocol.commands as unknown as Record<string, { summary: string; params: { required: string[]; properties: Record<string, Schema> } }>;

const refName = (schema: Schema): string | null => (typeof schema.$ref === 'string' ? schema.$ref.replace('#/definitions/', '') : null);

/** What a value may be, in a few words: "number -100 to 12", "TrackId", "a|b", "Position". */
function typeText(schema: Schema, depth = 0): string {
  const named = refName(schema);
  if (named) {
    // Ids and the like are said by their name; small things by what they are
    if (/Id$/.test(named) || named === 'Position' || depth > 1) return named;
    const target = definitions[named]!;
    if (target.oneOf || target.type === 'object' || target.type === 'array') return named;
    return typeText(target, depth + 1);
  }
  if (Array.isArray(schema.enum)) return schema.enum.map((value) => JSON.stringify(value)).join('|');
  if ('const' in schema) return JSON.stringify(schema.const);
  if (Array.isArray(schema.oneOf)) return (schema.oneOf as Schema[]).map((one) => typeText(one, depth + 1)).join(' or ');
  if (schema.type === 'array') return `[${typeText((schema.items as Schema) ?? {}, depth + 1)}]`;
  if (schema.type === 'number' || schema.type === 'integer') {
    const from = schema.minimum ?? schema.exclusiveMinimum;
    const to = schema.maximum ?? schema.exclusiveMaximum;
    const range = from !== undefined && to !== undefined ? ` ${from} to ${to}` : from !== undefined ? ` from ${from}` : to !== undefined ? ` up to ${to}` : '';
    return `${schema.type === 'integer' ? 'whole number' : 'number'}${range}`;
  }
  if (schema.type === 'object') {
    const properties = (schema.properties ?? {}) as Record<string, Schema>;
    const required = new Set((schema.required as string[] | undefined) ?? []);
    const inside = Object.entries(properties).map(([name, value]) => `${name}${required.has(name) ? '' : '?'}: ${typeText(value, depth + 1)}`);
    return inside.length ? `{${inside.join(', ')}}` : 'object';
  }
  return typeof schema.type === 'string' ? schema.type : 'any';
}

/** One command as a line: its name, what it takes (without meta; a "?" marks what may be left out), and what it is for. */
export function commandLine(name: keyof Commands): string {
  const command = commands[name]!;
  const required = new Set(command.params.required);
  const takes = Object.entries(command.params.properties)
    .filter(([key]) => key !== 'meta')
    .map(([key, schema]) => `${key}${required.has(key) ? '' : '?'}: ${typeText(schema)}`);
  // The first sentence says what it does
  const does = command.summary.split(/(?<=\.)\s/)[0]!;
  return `${name} {${takes.join(', ')}} - ${does}`;
}

/** The shared shapes that commands name, each in a line, for the ones in `names` that are worth saying. */
export function shapeLines(names: string[]): string[] {
  return names.filter((name) => definitions[name]).map((name) => `${name}: ${typeText({ ...definitions[name]!, description: undefined }, 0)}`);
}

/** A bundled effect with every parameter: its id, what it can be set to, and what it is when nobody has set it. */
export function effectText(type: string): string | null {
  const effect = EFFECTS.find((one) => one.type === type);
  if (!effect) return null;
  const lines = effect.parameters.map((parameter) => {
    const can =
      parameter.kind === 'toggle'
        ? 'true|false'
        : parameter.kind === 'choice'
          ? (parameter.choices ?? []).map((choice) => JSON.stringify(choice)).join('|')
          : parameter.kind === 'track'
            ? 'a track id or null'
            : parameter.values
              ? parameter.values.join('|')
              : `${parameter.min} to ${parameter.max}${parameter.unit ? ` ${parameter.unit}` : ''}`;
    return `  ${parameter.id}: ${can} (default ${JSON.stringify(parameter.default)})`;
  });
  return `${effect.type} - ${effect.name}. ${effect.summary}\n${lines.join('\n')}`;
}

/** Every bundled effect in a line. */
export function effectsList(): string {
  return EFFECTS.map((effect) => `${effect.type} - ${effect.name}. ${effect.summary}`).join('\n');
}
