/**
 * Launcher-owned context injection, run after a template's bootstrap.mjs and
 * before the initial commit.
 *
 * Canonical workspace layout:
 * - Single root instructions file: `AGENTS.md` (no duplicate `CLAUDE.md`)
 * - Single shared skill root: `.agents/skills/<skill>` (no duplicate `.claude/skills`)
 */

import { cp, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { defaultPath } from '@/core/paths.js';

import { StickerPacks } from './sticker-packs.js';
import { injectAliceHarnessSkills } from './alice-harness-assets.js';
import { ALICE_HARNESS_SKILLS, ALICE_HARNESS_CONFIG_PATH, DEFAULT_ALICE_HARNESS_CONFIG } from './alice-harness-policy.js';
import { writeWorkspaceFile } from './file-service.js';
import type { TemplateMeta } from './template-registry.js';

export async function injectWorkspaceContext(opts: {
  readonly template: TemplateMeta;
  readonly wsId: string;
  readonly dir: string;
  readonly templateOnly?: boolean;
}): Promise<void> {
  const { template, dir } = opts;

  if (template.injectInstructions) {
    const instruction = await readFile(join(template.filesDir, 'instruction.md'), 'utf8');
    await writeWorkspaceFile(dir, 'AGENTS.md', instruction);
  }

  // Template-owned skills remain separate from Project-provided Alice Harness skills.
  const skills = [
    ...new Set([
      ...template.bundledSkills.filter((skill) => !ALICE_HARNESS_SKILLS.includes(skill as typeof ALICE_HARNESS_SKILLS[number])),
    ]),
  ];
  if (!opts.templateOnly) {
    await injectAliceHarnessSkills(dir, template.injectTools);
    if (template.name === 'chat') await new StickerPacks().initialize(dir);
    await writeWorkspaceFile(dir, ALICE_HARNESS_CONFIG_PATH, JSON.stringify(DEFAULT_ALICE_HARNESS_CONFIG, null, 2) + '\n');
  }

  if (skills.length > 0) {
    await mkdir(join(dir, '.agents/skills'), { recursive: true });
    for (const name of skills) {
      const src = defaultPath('skills', name);
      await cp(src, join(dir, '.agents/skills', name), { recursive: true });
    }
  }
}
