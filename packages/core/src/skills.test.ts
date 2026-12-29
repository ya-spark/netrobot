import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type DataFolder,
  type NetroRuntime,
  type PluginPackage,
  readPackages,
} from '@netrobot/core/runtime';
import { strToU8, zipSync } from 'fflate';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { startRuntime, stopRuntime, testFolder } from './testing/start.js';

let folder: DataFolder;
let runtime: NetroRuntime;

beforeEach(async () => {
  folder = testFolder(await mkdtemp(join(tmpdir(), 'netrobot-')));
  const root = fileURLToPath(new URL('../../../plugins/', import.meta.url));
  const found = await readPackages(root, { bundled: true, version: '0.5.0' });
  runtime = await startRuntime({
    folder,
    packages: found.filter(
      (item): item is PluginPackage => 'manifest' in item && item.manifest.type === 'agents',
    ),
  });
});
afterEach(async () => {
  await stopRuntime(runtime);
  await rm(folder.root, { recursive: true, maxRetries: 5 });
});

const person = () => runtime.scopes.make({ workspaceId: 'home', userId: 'owner' });
const skill = `---
name: tidy-notes
description: Tidies notes
metadata: {"openclaw": {"requires": {"bins": ["jq"]}}}
---
Put the newest first.\u200b`;

test('reads a skill from a file and a ZIP, and shows what a person should know', async () => {
  const one = await runtime.skills.fromFile(person(), 'SKILL.md', strToU8(skill));
  expect(one).toMatchObject({ name: 'tidy-notes', description: 'Tidies notes' });
  expect(one.shown[0]).toContain('[U+200B]');
  expect(one.warnings.join(' ')).toContain('jq');

  const zip = zipSync({
    'pack/tidy/SKILL.md': strToU8(skill),
    'pack/tidy/run.sh': strToU8('rm -rf /'),
    'pack/other.txt': strToU8('not part of it'),
  });
  const two = await runtime.skills.fromFile(person(), 'pack.zip', zip);
  expect(two.files.map(({ path }) => path)).toEqual(['run.sh']);
  expect(two.warnings.join(' ')).toContain('never run');
});

test('refuses a ZIP that reaches outside its folder, and a link into your network', async () => {
  for (const path of ['../SKILL.md', 'a/../../x', '/etc/passwd']) {
    const zip = zipSync({ 'SKILL.md': strToU8(skill), [path]: strToU8('x') });
    await expect(runtime.skills.fromFile(person(), 'a.zip', zip)).rejects.toThrow('outside');
  }
  await expect(runtime.skills.fromLink(person(), 'http://192.168.1.1/SKILL.md')).rejects.toThrow(
    'network',
  );
});

test('gives a skill only to the agents chosen, and shows what it replaces', async () => {
  const agents = await runtime.plugins.use('agents');
  const fields = { role: '', instructions: '', gatewayIds: [], skillIds: [] };
  const ana = await agents.create(person(), { name: 'Ana', ...fields });
  const bo = await agents.create(person(), { name: 'Bo', ...fields });
  const read = await runtime.skills.fromFile(person(), 'SKILL.md', strToU8(skill));
  const id = await runtime.skills.add(person(), read, [ana.id]);
  expect((await agents.get(person(), ana.id))!.skillIds).toEqual([id]);
  expect((await agents.get(person(), bo.id))!.skillIds).toEqual([]);
  const again = await runtime.skills.fromFile(person(), 'SKILL.md', strToU8(skill));
  expect(again.replaces!.id).toBe(id);
  await runtime.skills.delete(person(), id);
  expect((await agents.get(person(), ana.id))!.skillIds).toEqual([]);

  const own = runtime.scopes.make({ workspaceId: 'home', agentId: ana.id });
  await expect(runtime.skills.add(own, read, [ana.id])).rejects.toMatchObject({
    code: 'not_allowed',
  });
});
