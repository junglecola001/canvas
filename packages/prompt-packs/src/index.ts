import type { PromptPack } from '@canvas/canvas-core';
import studio from '../packs/builtin.studio.json';
import landscape from '../packs/builtin.landscape.json';
import product from '../packs/builtin.product.json';
import illustration from '../packs/builtin.illustration.json';
import sources from '../sources.json';

export interface PromptPackSource {
  packId: string;
  name: string;
  author: string;
  license: string;
  origin: string;
}

/** 内置提示词包（只读）。启动时主进程会用 parsePromptPack 再次严格校验。 */
export const builtinPacks: PromptPack[] = [studio, landscape, product, illustration] as unknown as PromptPack[];

export const builtinPromptPackSources: PromptPackSource[] = (sources as { registry: PromptPackSource[] }).registry;

export const BUILTIN_PACK_IDS = builtinPacks.map((pack) => pack.id);
