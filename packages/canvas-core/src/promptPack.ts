import { z } from 'zod';

export const PROMPT_PACK_SCHEMA_VERSION = 1 as const;

export const PROMPT_PACK_LIMITS = {
  maxBytes: 2 * 1024 * 1024,
  maxPrompts: 2000,
  maxPackId: 80,
  maxPackName: 120,
  maxVersion: 32,
  maxLicense: 200,
  maxPromptId: 80,
  maxTitle: 120,
  maxText: 4000,
  maxCategory: 40,
  maxTags: 20,
  maxTagLength: 32
} as const;

const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

export const promptPackPromptSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .max(PROMPT_PACK_LIMITS.maxPromptId)
      .regex(idPattern, '提示词 id 只能包含字母、数字、点、下划线和连字符'),
    title: z.string().min(1).max(PROMPT_PACK_LIMITS.maxTitle),
    text: z.string().min(1).max(PROMPT_PACK_LIMITS.maxText),
    category: z.string().max(PROMPT_PACK_LIMITS.maxCategory),
    tags: z.array(z.string().min(1).max(PROMPT_PACK_LIMITS.maxTagLength)).max(PROMPT_PACK_LIMITS.maxTags).default([]),
    author: z.string().max(120).optional(),
    license: z.string().max(PROMPT_PACK_LIMITS.maxLicense).optional()
  })
  .strict();

export const promptPackSchema = z
  .object({
    schemaVersion: z.literal(PROMPT_PACK_SCHEMA_VERSION),
    id: z
      .string()
      .min(1)
      .max(PROMPT_PACK_LIMITS.maxPackId)
      .regex(idPattern, '提示词包 id 只能包含字母、数字、点、下划线和连字符'),
    name: z.string().min(1).max(PROMPT_PACK_LIMITS.maxPackName),
    version: z.string().min(1).max(PROMPT_PACK_LIMITS.maxVersion),
    license: z.string().min(1).max(PROMPT_PACK_LIMITS.maxLicense),
    description: z.string().max(500).optional(),
    author: z.string().max(120).optional(),
    prompts: z.array(promptPackPromptSchema).min(1).max(PROMPT_PACK_LIMITS.maxPrompts)
  })
  .strict()
  .superRefine((pack, ctx) => {
    const seen = new Set<string>();
    pack.prompts.forEach((prompt, index) => {
      if (seen.has(prompt.id)) {
        ctx.addIssue({ code: 'custom', path: ['prompts', index, 'id'], message: `提示词 id 重复：${prompt.id}` });
      }
      seen.add(prompt.id);
    });
  });

export type PromptPackPrompt = z.infer<typeof promptPackPromptSchema>;
export type PromptPack = z.infer<typeof promptPackSchema>;

export class PromptPackValidationError extends Error {
  readonly issues: string[];
  constructor(issues: string[]) {
    super(`提示词包校验失败：${issues[0] ?? '未知错误'}`);
    this.name = 'PromptPackValidationError';
    this.issues = issues;
  }
}

export function parsePromptPack(input: unknown): PromptPack {
  let raw: unknown = input;
  if (typeof input === 'string') {
    const bytes = new TextEncoder().encode(input).length;
    if (bytes > PROMPT_PACK_LIMITS.maxBytes) {
      throw new PromptPackValidationError([`提示词包文件超过 ${PROMPT_PACK_LIMITS.maxBytes} 字节上限`]);
    }
    try {
      raw = JSON.parse(input);
    } catch {
      throw new PromptPackValidationError(['提示词包不是合法的 JSON']);
    }
  }
  const result = promptPackSchema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`);
    throw new PromptPackValidationError(issues);
  }
  return result.data;
}

export function safeParsePromptPack(input: unknown): { ok: true; pack: PromptPack } | { ok: false; issues: string[] } {
  try {
    return { ok: true, pack: parsePromptPack(input) };
  } catch (error) {
    if (error instanceof PromptPackValidationError) return { ok: false, issues: error.issues };
    return { ok: false, issues: ['提示词包校验失败'] };
  }
}

export function serializePromptPack(pack: PromptPack): string {
  return `${JSON.stringify(pack, null, 2)}\n`;
}

/** 分类聚合：按出现次数降序，再按名称排序。 */
export function collectCategories(packs: PromptPack[]): string[] {
  const counts = new Map<string, number>();
  for (const pack of packs) {
    for (const prompt of pack.prompts) {
      const category = prompt.category.trim() || '未分类';
      counts.set(category, (counts.get(category) ?? 0) + 1);
    }
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN')).map(([name]) => name);
}

/** 简单的 Unicode 不区分大小写包含匹配（标题/正文/标签）。 */
export function matchesPromptQuery(
  prompt: Pick<PromptPackPrompt, 'title' | 'text' | 'tags'> & { category?: string },
  query: string
): boolean {
  const q = query.trim().toLocaleLowerCase();
  if (!q) return true;
  if (prompt.title.toLocaleLowerCase().includes(q)) return true;
  if (prompt.text.toLocaleLowerCase().includes(q)) return true;
  if ((prompt.category ?? '').toLocaleLowerCase().includes(q)) return true;
  return prompt.tags.some((tag) => tag.toLocaleLowerCase().includes(q));
}

/** 提取提示词包中使用的标签集合。 */
export function collectTags(packs: PromptPack[]): string[] {
  const tags = new Set<string>();
  for (const pack of packs) {
    for (const prompt of pack.prompts) {
      for (const tag of prompt.tags) tags.add(tag);
    }
  }
  return [...tags].sort((a, b) => a.localeCompare(b, 'zh-CN'));
}
