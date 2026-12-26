import { describe, expect, it } from 'vitest';
import {
  createEmptyDocument,
  DocumentValidationError,
  parseProjectDocument,
  PromptPackValidationError,
  parsePromptPack,
  matchesPromptQuery,
  collectCategories,
  type CanvasNode,
  type PromptPack
} from '../src';

describe('ProjectDocument', () => {
  it('创建空文档并通过 schema 校验', () => {
    const doc = createEmptyDocument('春季人像探索', { id: 'prj_test', now: '2026-12-26T08:00:00.000Z' });
    expect(doc.schemaVersion).toBe(1);
    expect(doc.nodes).toEqual([]);
    expect(doc.viewport).toEqual({ x: 0, y: 0, zoom: 1 });
    const parsed = parseProjectDocument(JSON.stringify(doc));
    expect(parsed.id).toBe('prj_test');
    expect(parsed.name).toBe('春季人像探索');
  });

  it('空项目名回退为未命名项目', () => {
    expect(createEmptyDocument('   ').name).toBe('未命名项目');
  });

  it('拒绝重复节点 id 与悬空连线', () => {
    const doc = createEmptyDocument('x', { id: 'prj_x' });
    const node: CanvasNode = {
      id: 'n_prompt_1',
      type: 'prompt',
      x: 0,
      y: 0,
      width: 300,
      height: 180,
      data: { text: '窗边自然光人像' }
    };
    const bad = {
      ...doc,
      nodes: [node, node],
      edges: [{ id: 'e_1', kind: 'prompt', from: { nodeId: 'n_prompt_1', port: 'prompt' }, to: { nodeId: 'missing', port: 'prompt' } }]
    };
    expect(() => parseProjectDocument(bad)).toThrow(DocumentValidationError);
  });

  it('生成节点最多一条提示词连线', () => {
    const doc = createEmptyDocument('x', { id: 'prj_x' });
    const promptNode = (id: string): CanvasNode => ({
      id,
      type: 'prompt',
      x: 0,
      y: 0,
      width: 300,
      height: 180,
      data: { text: 'a' }
    });
    const generator: CanvasNode = {
      id: 'n_gen',
      type: 'generator',
      x: 400,
      y: 0,
      width: 360,
      height: 300,
      data: { promptMode: 'connected', inlinePrompt: '', providerId: null, model: '', params: {} }
    };
    const input = {
      ...doc,
      nodes: [promptNode('p1'), promptNode('p2'), generator],
      edges: [
        { id: 'e1', kind: 'prompt', from: { nodeId: 'p1', port: 'prompt' }, to: { nodeId: 'n_gen', port: 'prompt' } },
        { id: 'e2', kind: 'prompt', from: { nodeId: 'p2', port: 'prompt' }, to: { nodeId: 'n_gen', port: 'prompt' } }
      ]
    };
    expect(() => parseProjectDocument(input)).toThrow(/只能有一条提示词连线/);
  });

  it('图片节点必须包含 assetId 或 localRef', () => {
    const doc = createEmptyDocument('x', { id: 'prj_x' });
    const bad = {
      ...doc,
      nodes: [
        {
          id: 'n_img',
          type: 'image',
          x: 0,
          y: 0,
          width: 320,
          height: 300,
          data: { assetId: null, origin: 'upload', versions: [], currentVersion: 0 }
        }
      ]
    };
    expect(() => parseProjectDocument(bad)).toThrow(DocumentValidationError);
  });

  it('拒绝高于当前 schema 版本的文档', () => {
    const doc = createEmptyDocument('x', { id: 'prj_x' });
    expect(() => parseProjectDocument({ ...doc, schemaVersion: 99 })).toThrow(/高于当前支持的版本/);
  });
});

describe('提示词包', () => {
  const validPack: PromptPack = {
    schemaVersion: 1,
    id: 'test.pack',
    name: '测试包',
    version: '1.0.0',
    license: '原创',
    prompts: [
      { id: 'p1', title: '窗边人像', text: '窗边自然光人像', category: '人像', tags: ['自然光', '浅景深'] },
      { id: 'p2', title: '海边日落', text: '日落海滩', category: '风景', tags: ['暖色'] }
    ]
  };

  it('解析合法提示词包', () => {
    const pack = parsePromptPack(JSON.stringify(validPack));
    expect(pack.prompts).toHaveLength(2);
    expect(collectCategories([pack])).toEqual(['风景', '人像']);
  });

  it('拒绝重复 id、未知字段与超限内容', () => {
    const duplicated = { ...validPack, prompts: [validPack.prompts[0], validPack.prompts[0]] };
    expect(() => parsePromptPack(duplicated)).toThrow(PromptPackValidationError);
    const unknownField = { ...validPack, evil: '<script>' };
    expect(() => parsePromptPack(unknownField)).toThrow(PromptPackValidationError);
    const huge = { ...validPack, prompts: [{ ...validPack.prompts[0], text: 'x'.repeat(5000) }] };
    expect(() => parsePromptPack(huge)).toThrow(PromptPackValidationError);
    const tooMany = {
      ...validPack,
      prompts: Array.from({ length: 2001 }, (_, index) => ({ ...validPack.prompts[0], id: `p${index}` }))
    };
    expect(() => parsePromptPack(tooMany)).toThrow(PromptPackValidationError);
  });

  it('搜索对 Unicode 大小写不敏感，匹配标题/正文/标签', () => {
    const prompt = validPack.prompts[0]!;
    expect(matchesPromptQuery(prompt, '窗边')).toBe(true);
    expect(matchesPromptQuery(prompt, '浅景深')).toBe(true);
    expect(matchesPromptQuery(prompt, '海边')).toBe(false);
    expect(matchesPromptQuery({ ...prompt, title: 'Studio Portrait' }, 'PORTRAIT')).toBe(true);
  });
});
