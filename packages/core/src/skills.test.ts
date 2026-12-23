import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type DataFolder,
  dataFolder,
  NetroBot,
  type PluginPackage,
  readPackages,
} from '@netrobot/core';
import { strToU8, zipSync } from 'fflate';
import { afterEach, beforeEach, expect, test } from 'vitest';

let folder: DataFolder;
let netrobot: NetroBot;

beforeEach(async () => {
  folder = dataFolder(await mkdtemp(join(tmpdir(), 'netrobot-')));
  const root = fileURLToPath(new URL('../../../plugins/', import.meta.url));
  const found = await readPackages(root, { bundled: true, version: '0.5.0' });
  netrobot = await NetroBot.start({
    folder,
    packages: found.filter(
      (item): item is PluginPackage => 'manifest' in item && item.manifest.type === 'agents',
    ),
  });
});
afterEach(async () => {
  await netrobot.stop();
  await rm(folder.root, { recursive: true, maxRetries: 5 });
});

const person = () => netrobot.scopes.make({ workspaceId: 'home', userId: 'owner' });
const skill = `---
name: tidy-notes
description: Tidies notes
metadata: {"openclaw": {"requires": {"bins": ["jq"]}}}
---
Put the newest first.\u200b`;

test('reads a skill from a file and a ZIP, and shows what a person should know', async () => {
  const one = await netrobot.skills.fromFile(person(), 'SKILL.md', strToU8(skill));
  expect(one).toMatchObject({ name: 'tidy-notes', description: 'Tidies notes' });
  expect(one.shown[0]).toContain('[U+200B]');
  expect(one.warnings.join(' ')).toContain('jq');

  const zip = zipSync({
    'pack/tidy/SKILL.md': strToU8(skill),
    'pack/tidy/run.sh': strToU8('rm -rf /'),
    'pack/other.txt': strToU8('not part of it'),
  });
  const two = await netrobot.skills.fromFile(person(), 'pack.zip', zip);
  expect(two.files.map(({ path }) => path)).toEqual(['run.sh']);
  expect(two.warnings.join(' ')).toContain('never runs them');
});

test('refuses a ZIP that reaches outside its folder, and a link into your network', async () => {
  for (const path of ['../SKILL.md', 'a/../../x', '/etc/passwd']) {
    const zip = zipSync({ 'SKILL.md': strToU8(skill), [path]: strToU8('x') });
    await expect(netrobot.skills.fromFile(person(), 'a.zip', zip)).rejects.toThrow('outside');
  }
  await expect(netrobot.skills.fromLink(person(), 'http://192.168.1.1/SKILL.md')).rejects.toThrow(
    'network',
  );
});

test('gives a skill only to the agents chosen, and shows what it replaces', async () => {
  const agents = await netrobot.plugins.use('agents');
  const fields = { role: '', instructions: '', gatewayIds: [], skillIds: [] };
  const ana = await agents.create(person(), { name: 'Ana', ...fields });
  const bo = await agents.create(person(), { name: 'Bo', ...fields });
  const read = await netrobot.skills.fromFile(person(), 'SKILL.md', strToU8(skill));
  const id = await netrobot.skills.add(person(), read, [ana.id]);
  expect((await agents.get(person(), ana.id))!.skillIds).toEqual([id]);
  expect((await agents.get(person(), bo.id))!.skillIds).toEqual([]);
  const again = await netrobot.skills.fromFile(person(), 'SKILL.md', strToU8(skill));
  expect(again.replaces!.id).toBe(id);
  await netrobot.skills.delete(person(), id);
  expect((await agents.get(person(), ana.id))!.skillIds).toEqual([]);

  const own = netrobot.scopes.make({ workspaceId: 'home', agentId: ana.id });
  await expect(netrobot.skills.add(own, read, [ana.id])).rejects.toMatchObject({
    code: 'not_allowed',
  });
});
