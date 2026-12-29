// The protocol's schema source holds together, and the generated TypeScript is what it gives.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { generate, generatedFile, sourceFile } from '../packages/protocol/build.mjs';

const problems = [];
const protocol = JSON.parse(readFileSync(sourceFile, 'utf8'));

// Every $ref names a definition, and every definition is used
const used = new Set();
const walk = (node) => {
  if (Array.isArray(node)) return node.forEach(walk);
  if (node === null || typeof node !== 'object') return;
  if (typeof node.$ref === 'string') {
    const name = node.$ref.replace('#/definitions/', '');
    used.add(name);
    if (!(name in protocol.definitions)) problems.push(`"${node.$ref}" names no definition`);
  }
  Object.values(node).forEach(walk);
};
walk(protocol);
for (const name of Object.keys(protocol.definitions)) {
  if (!used.has(name)) problems.push(`the definition ${name} is not used`);
}

for (const [name, command] of Object.entries(protocol.commands)) {
  if (!/^[a-z]+\.[a-z][A-Za-z]*$/.test(name)) problems.push(`${name}: a command is named group.verb`);
  if (typeof command.summary !== 'string' || !command.summary.endsWith('.')) problems.push(`${name}: needs a summary, a sentence`);
  if (typeof command.changes !== 'boolean') problems.push(`${name}: says whether it changes the project`);
  if (command.params?.type !== 'object' || !command.params.required?.includes('meta')) problems.push(`${name}: its params are an object that requires meta`);
  if (command.params?.properties?.meta?.$ref !== '#/definitions/Meta') problems.push(`${name}: meta is the Meta definition`);
  if (!command.result) problems.push(`${name}: says what it answers`);
}
for (const [name, event] of Object.entries(protocol.events)) {
  if (!/^[a-z]+\.[a-z][A-Za-z]*$/.test(name)) problems.push(`${name}: an event is named group.what`);
  if (typeof event.summary !== 'string' || event.params?.type !== 'object') problems.push(`${name}: an event has a summary and params`);
}
for (const [code, meaning] of Object.entries(protocol.errors)) {
  if (!/^[A-Z][A-Z_]*$/.test(code) || typeof meaning !== 'string') problems.push(`${code}: an error code is capitals with a meaning`);
}

// The bundled effects: every parameter has an id of its own and a default it could be set to
const seenTypes = new Set();
for (const effect of protocol.effects?.list ?? []) {
  // What plugin.list gives back must fit its own schema: found here, not first in the engine's tests
  const longest = protocol.definitions.EffectInfo.properties.summary.maxLength;
  if (effect.summary.length > longest) problems.push(`${effect.type}: its summary has ${effect.summary.length} characters, and may have ${longest}`);
  if (seenTypes.has(effect.type)) problems.push(`the effect ${effect.type} is there twice`);
  seenTypes.add(effect.type);
  const ids = new Set();
  for (const parameter of effect.parameters) {
    const where = `${effect.type}: ${parameter.id}`;
    if (ids.has(parameter.id)) problems.push(`${where} is there twice`);
    ids.add(parameter.id);
    const value = parameter.default;
    if (parameter.kind === 'toggle') {
      if (typeof value !== 'boolean') problems.push(`${where}: a toggle starts at true or false`);
    } else if (parameter.kind === 'choice') {
      if (!Array.isArray(parameter.choices) || !parameter.choices.includes(value)) problems.push(`${where}: a choice starts at one of its choices`);
    } else if (parameter.kind === 'number') {
      if (typeof value !== 'number') problems.push(`${where}: a number starts at a number`);
      else if (Array.isArray(parameter.values)) {
        if (!parameter.values.includes(value)) problems.push(`${where}: starts at a value it does not take`);
      } else if (typeof parameter.min !== 'number' || typeof parameter.max !== 'number' || parameter.min >= parameter.max) problems.push(`${where}: a number has a min below its max, or a list of values`);
      else if (value < parameter.min || value > parameter.max) problems.push(`${where}: starts outside its range`);
    } else if (parameter.kind === 'track') {
      if (value !== null) problems.push(`${where}: a parameter that names a track starts with none (null)`);
    } else problems.push(`${where}: a kind nobody knows`);
  }
}
if (!protocol.effects?.list?.length) problems.push('there are no bundled effects');

let generated = '';
try {
  generated = generate(protocol);
} catch (error) {
  problems.push(error.message);
}
let onDisk = '';
try {
  onDisk = readFileSync(generatedFile, 'utf8').replaceAll('\r\n', '\n');
} catch {}
if (generated && onDisk !== generated) problems.push('packages/protocol/src/generated.ts is stale: run "npm run build:protocol"');

// The generated file has to be TypeScript that reads: Node loads it, taking the types off
if (!problems.length) {
  try {
    const loaded = await import(pathToFileURL(generatedFile).href);
    if (loaded.PROTOCOL !== protocol.protocol) problems.push('the generated file gives another protocol version than the schema');
  } catch (error) {
    problems.push(`packages/protocol/src/generated.ts does not load: ${String(error.message).split('\n')[0]}`);
  }
}

if (problems.length) {
  console.log(`FAIL protocol: ${problems.join('; ')}`);
  process.exit(1);
}
console.log(
  `ok protocol: version ${protocol.protocol}, ${Object.keys(protocol.commands).length} commands, ${Object.keys(protocol.events).length} events, ` +
    `${Object.keys(protocol.definitions).length} definitions, ${Object.keys(protocol.errors).length} error codes, ${protocol.effects.list.length} bundled effects; the generated types are up to date.`,
);
