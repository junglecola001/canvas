import { describe, expect, it } from 'vitest';
import {
  addImageVersion,
  addNodesAndEdges,
  buildEditEdge,
  buildPromptEdge,
  buildReferenceEdge,
  buildResultEdge,
  checkConnection,
  collectAssetIds,
  connectEdge,
  createEmptyDocument,
  disconnectEdge,
  duplicateElements,
  findFreePosition,
  History,
  imageNodeSize,
  makeImageVersion,
  moveNodes,
  parseProjectDocument,
  PORTS,
  removeElements,
  resolveGeneratorInputs,
  resolveImageRef,
  setCurrentVersion,
  updateNode,
  updateNodeData,
  type CanvasNode,
  type GeneratorNode,
  type ImageNode,
  type PromptNode
} from '../src';

function promptNode(id: string, text: string, x = 0, y = 0): PromptNode {
  return { id, type: 'prompt', x, y, width: 300, height: 180, data: { text } };
}

function generatorNode(id: string, x = 400, y = 0): GeneratorNode {
  return {
    id,
    type: 'generator',
    x,
    y,
    width: 360,
    height: 300,
    data: { promptMode: 'connected', inlinePrompt: '', providerId: 'prov_1', model: 'img-1', params: { size: '1024x1024', n: 1 } }
  };
}

function imageNode(id: string, assetId: string | null, x = 900, y = 0, localRef?: ImageNode['data']['localRef']): ImageNode {
  return {
    id,
    type: 'image',
    x,
    y,
    width: 320,
    height: 320,
    data: {
      assetId,
      localRef: localRef ?? null,
      origin: localRef ? 'folder-file' : 'generated',
      versions: [],
      currentVersion: 0
    }
  };
}

function folderNode(id: string, folderId: string, selectedPaths: string[], x = 0, y = 250): CanvasNode {
  return {
    id,
    type: 'folder-ref',
    x,
    y,
    width: 340,
    height: 360,
    data: { folderId, selectedPaths }
  };
}

function baseDoc() {
  return {
    ...createEmptyDocument('测试', { id: 'prj_1', now: '2026-12-26T00:00:00.000Z' }),
    nodes: [promptNode('n_prompt_1', '窗边人像'), generatorNode('n_gen_1'), folderNode('n_folder_1', 'fld_1', ['a.jpg', 'b.jpg'])]
  };
}

describe('连线规则', () => {
  it('允许 prompt -> generator.prompt，且只允许一条', () => {
    const doc = baseDoc();
    const first = connectEdge(doc, {
      from: { nodeId: 'n_prompt_1', port: PORTS.promptOut },
      to: { nodeId: 'n_gen_1', port: PORTS.generatorPrompt }
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.edge.kind).toBe('prompt');
    expect(parseProjectDocument(first.doc).edges).toHaveLength(1);

    const doc2 = { ...first.doc, nodes: [...first.doc.nodes, promptNode('n_prompt_2', '第二个')] };
    const second = connectEdge(doc2, {
      from: { nodeId: 'n_prompt_2', port: PORTS.promptOut },
      to: { nodeId: 'n_gen_1', port: PORTS.generatorPrompt }
    });
    expect(second.ok).toBe(false);
    if (second.ok) return;
    expect(second.code).toBe('prompt_occupied');

    const replaced = connectEdge(doc2, {
      from: { nodeId: 'n_prompt_2', port: PORTS.promptOut },
      to: { nodeId: 'n_gen_1', port: PORTS.generatorPrompt }
    }, { replacePrompt: true });
    expect(replaced.ok).toBe(true);
    if (!replaced.ok) return;
    const promptEdges = replaced.doc.edges.filter((edge) => edge.kind === 'prompt');
    expect(promptEdges).toHaveLength(1);
    expect(promptEdges[0]!.from.nodeId).toBe('n_prompt_2');
  });

  it('允许 image / folder-ref 连接 references，可多条且去重', () => {
    const doc = baseDoc();
    const img = imageNode('n_img_1', 'sha256:abc');
    const docWithImage = { ...doc, nodes: [...doc.nodes, img] };
    const r1 = connectEdge(docWithImage, {
      from: { nodeId: 'n_folder_1', port: PORTS.refsOut },
      to: { nodeId: 'n_gen_1', port: PORTS.generatorReferences }
    });
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    const r2 = connectEdge(r1.doc, {
      from: { nodeId: 'n_img_1', port: PORTS.imageOut },
      to: { nodeId: 'n_gen_1', port: PORTS.generatorReferences }
    });
    expect(r2.ok).toBe(true);
    if (!r2.ok) return;
    expect(r2.edge.kind).toBe('references');
    expect(r2.doc.edges).toHaveLength(2);
    const dup = connectEdge(r2.doc, {
      from: { nodeId: 'n_img_1', port: PORTS.imageOut },
      to: { nodeId: 'n_gen_1', port: PORTS.generatorReferences }
    });
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(dup.code).toBe('duplicate');
  });

  it('拒绝类型不匹配、自连与缺失节点', () => {
    const doc = { ...baseDoc(), nodes: [...baseDoc().nodes, imageNode('n_img_1', 'sha256:abc')] };
    expect(checkConnection(doc, { from: { nodeId: 'n_prompt_1', port: 'prompt' }, to: { nodeId: 'n_img_1', port: 'image' } })).toMatchObject({ ok: false, code: 'port_mismatch' });
    expect(checkConnection(doc, { from: { nodeId: 'n_gen_1', port: 'result' }, to: { nodeId: 'n_gen_1', port: 'prompt' } })).toMatchObject({ ok: false, code: 'self' });
    expect(checkConnection(doc, { from: { nodeId: 'nope', port: 'prompt' }, to: { nodeId: 'n_gen_1', port: 'prompt' } })).toMatchObject({ ok: false, code: 'missing_node' });
    // 手动连接不允许 user 端直接建 edit 边
    expect(checkConnection(doc, { from: { nodeId: 'n_img_1', port: 'image' }, to: { nodeId: 'n_gen_1', port: 'image' } }).ok).toBe(false);
  });

  it('程序化结果边与编辑边符合文档 schema', () => {
    const doc = baseDoc();
    const img = imageNode('n_img_res', 'sha256:res', 900, 0);
    const next = addNodesAndEdges(doc, [img], [buildResultEdge('n_gen_1', 'n_img_res')]);
    const parsed = parseProjectDocument(next);
    expect(parsed.edges.filter((edge) => edge.kind === 'result')).toHaveLength(1);
    const child: ImageNode = { ...imageNode('n_img_child', 'sha256:v1', 900, 400), data: { ...imageNode('n_img_child', 'sha256:v1').data, origin: 'photocraft-edit', sourceNodeId: 'n_img_res' } };
    const withEdit = addNodesAndEdges(parsed, [child], [buildEditEdge('n_img_res', 'n_img_child')]);
    expect(parseProjectDocument(withEdit).edges.filter((edge) => edge.kind === 'edit')).toHaveLength(1);
    expect(buildPromptEdge('n_prompt_1', 'n_gen_1').kind).toBe('prompt');
    expect(buildReferenceEdge(doc.nodes[2]!, 'n_gen_1').kind).toBe('references');
  });
});

describe('文档命令', () => {
  it('删除节点同时移除相连边，删除边不影响节点', () => {
    let doc = baseDoc();
    const connected = connectEdge(doc, { from: { nodeId: 'n_prompt_1', port: 'prompt' }, to: { nodeId: 'n_gen_1', port: 'prompt' } });
    expect(connected.ok).toBe(true);
    if (!connected.ok) return;
    doc = connected.doc;
    const afterDisconnect = disconnectEdge(doc, doc.edges[0]!.id);
    expect(afterDisconnect.edges).toHaveLength(0);
    expect(afterDisconnect.nodes).toHaveLength(3);
    doc = connected.doc;
    const removed = removeElements(doc, { nodeIds: ['n_gen_1'] });
    expect(removed.nodes.map((node) => node.id)).toEqual(['n_prompt_1', 'n_folder_1']);
    expect(removed.edges).toHaveLength(0);
  });

  it('moveNodes / updateNodeData 不修改原文档对象', () => {
    const doc = baseDoc();
    const moved = moveNodes(doc, { n_prompt_1: { x: 50, y: 60 } });
    expect(moved).not.toBe(doc);
    expect(doc.nodes[0]!.x).toBe(0);
    expect(moved.nodes[0]).toMatchObject({ x: 50, y: 60 });
    const edited = updateNodeData(moved, 'n_prompt_1', 'prompt', (data) => ({ ...data, text: '新文案' }));
    expect(edited.nodes[0]).toMatchObject({ data: { text: '新文案' } });
    expect(moved.nodes[0]).toMatchObject({ data: { text: '窗边人像' } });
    const resized = updateNode(moved, 'n_prompt_1', { width: 420, height: 240 });
    expect(resized.nodes[0]).toMatchObject({ width: 420, height: 240 });
  });

  it('复制粘贴重映射 id 并只保留内部连线', () => {
    let doc = baseDoc();
    doc = addNodesAndEdges(doc, [imageNode('n_img_1', 'sha256:abc')]);
    const e1 = connectEdge(doc, { from: { nodeId: 'n_prompt_1', port: 'prompt' }, to: { nodeId: 'n_gen_1', port: 'prompt' } });
    expect(e1.ok).toBe(true);
    if (!e1.ok) return;
    const e2 = connectEdge(e1.doc, { from: { nodeId: 'n_img_1', port: 'image' }, to: { nodeId: 'n_gen_1', port: 'references' } });
    expect(e2.ok).toBe(true);
    if (!e2.ok) return;
    const result = duplicateElements(e2.doc, ['n_prompt_1', 'n_gen_1']);
    expect(result.newIds).toHaveLength(2);
    expect(new Set(result.newIds).size).toBe(2);
    expect(result.newIds).not.toContain('n_prompt_1');
    // 只有 prompt->generator 的内部连线被复制；image->generator 的边因为 image 未选中而丢弃
    const copiedEdges = result.doc.edges.slice(e2.doc.edges.length);
    expect(copiedEdges).toHaveLength(1);
    expect(copiedEdges[0]!.kind).toBe('prompt');
    expect(result.idMap['n_gen_1']).toBe(copiedEdges[0]!.to.nodeId);
    const copied = result.doc.nodes.find((node) => node.id === result.idMap['n_prompt_1'])!;
    expect(copied.x).toBe(40);
    expect(parseProjectDocument(result.doc).nodes).toHaveLength(6);
  });

  it('图片版本：追加、去重、切换版本', () => {
    let doc = addNodesAndEdges(baseDoc(), [imageNode('n_img_1', 'sha256:base')]);
    const v1 = makeImageVersion({ assetId: 'sha256:v1', source: 'photocraft-sync', sessionId: 'eds_1' });
    const first = addImageVersion(doc, 'n_img_1', v1);
    doc = first.doc;
    expect(first.added).toBe(true);
    let img = doc.nodes.find((node) => node.id === 'n_img_1') as ImageNode;
    expect(img.data.currentVersion).toBe(1);
    expect(resolveImageRef(img)).toEqual({ kind: 'asset', assetId: 'sha256:v1' });

    const duplicate = addImageVersion(doc, 'n_img_1', makeImageVersion({ assetId: 'sha256:v1' }));
    expect(duplicate.added).toBe(false);
    expect((duplicate.doc.nodes.find((node) => node.id === 'n_img_1') as ImageNode).data.versions).toHaveLength(1);

    doc = setCurrentVersion(doc, 'n_img_1', 0);
    img = doc.nodes.find((node) => node.id === 'n_img_1') as ImageNode;
    expect(img.data.currentVersion).toBe(0);
    expect(resolveImageRef(img)).toEqual({ kind: 'asset', assetId: 'sha256:base' });
    doc = setCurrentVersion(doc, 'n_img_1', 99);
    expect((doc.nodes.find((node) => node.id === 'n_img_1') as ImageNode).data.currentVersion).toBe(1);
    expect(collectAssetIds(doc).sort()).toEqual(['sha256:base', 'sha256:v1']);
  });

  it('本地文件夹图片节点通过 localRef 解析', () => {
    const img = imageNode('n_img_local', null, 0, 0, { folderId: 'fld_1', relPath: 'looks/a.jpg' });
    expect(resolveImageRef(img)).toEqual({ kind: 'folder', folderId: 'fld_1', relPath: 'looks/a.jpg' });
  });
});

describe('生成节点输入解析', () => {
  it('合并提示词与多条参考来源并去重', () => {
    const doc0 = baseDoc();
    const doc1 = addNodesAndEdges(doc0, [
      imageNode('n_img_1', 'sha256:abc'),
      imageNode('n_img_local', null, 0, 0, { folderId: 'fld_1', relPath: 'a.jpg' })
    ]);
    const c1 = connectEdge(doc1, { from: { nodeId: 'n_prompt_1', port: 'prompt' }, to: { nodeId: 'n_gen_1', port: 'prompt' } });
    expect(c1.ok).toBe(true);
    if (!c1.ok) return;
    const c2 = connectEdge(c1.doc, { from: { nodeId: 'n_folder_1', port: 'refs' }, to: { nodeId: 'n_gen_1', port: 'references' } });
    expect(c2.ok).toBe(true);
    if (!c2.ok) return;
    const c3 = connectEdge(c2.doc, { from: { nodeId: 'n_img_1', port: 'image' }, to: { nodeId: 'n_gen_1', port: 'references' } });
    expect(c3.ok).toBe(true);
    if (!c3.ok) return;
    const c4 = connectEdge(c3.doc, { from: { nodeId: 'n_img_local', port: 'image' }, to: { nodeId: 'n_gen_1', port: 'references' } });
    expect(c4.ok).toBe(true);
    if (!c4.ok) return;
    const inputs = resolveGeneratorInputs(c4.doc, 'n_gen_1');
    expect(inputs.prompt).toBe('窗边人像');
    expect(inputs.promptSource).toBe('connected');
    expect(inputs.issues).toEqual([]);
    expect(inputs.references).toEqual([
      { kind: 'folder', folderId: 'fld_1', relPath: 'a.jpg' },
      { kind: 'folder', folderId: 'fld_1', relPath: 'b.jpg' },
      { kind: 'asset', assetId: 'sha256:abc' }
    ]);
  });

  it('没有提示词时回退到 inlinePrompt；空文件夹节点给出缺失参考提示', () => {
    const doc = baseDoc();
    const inline: GeneratorNode = {
      ...generatorNode('n_gen_inline'),
      data: { promptMode: 'connected', inlinePrompt: '直接输入的提示词', providerId: 'prov_1', model: 'img-1', params: {} }
    };
    const emptyFolder = folderNode('n_folder_empty', 'fld_2', [], 0, 500);
    const connected = connectEdge({ ...doc, nodes: [...doc.nodes, inline, emptyFolder] }, {
      from: { nodeId: 'n_folder_empty', port: 'refs' },
      to: { nodeId: 'n_gen_inline', port: 'references' }
    });
    expect(connected.ok).toBe(true);
    if (!connected.ok) return;
    const inputs = resolveGeneratorInputs(connected.doc, 'n_gen_inline');
    expect(inputs.prompt).toBe('直接输入的提示词');
    expect(inputs.promptSource).toBe('inline');
    expect(inputs.emptyFolderNodeIds).toEqual(['n_folder_empty']);
    expect(inputs.issues).toContain('missing_references');
  });
});

describe('历史记录', () => {
  it('提交/撤销/重做，并在新提交后清空重做栈', () => {
    const history = new History<number>(3);
    const s0 = 0;
    history.commit('一', s0, 1);
    history.commit('二', 1, 2);
    expect(history.canUndo).toBe(true);
    expect(history.undoLabel).toBe('二');
    const undone = history.undo(2);
    expect(undone).toEqual({ state: 1, label: '二' });
    expect(history.canRedo).toBe(true);
    const redone = history.redo(1);
    expect(redone).toEqual({ state: 2, label: '二' });
    history.undo(2);
    history.commit('新分支', 1, 5);
    expect(history.canRedo).toBe(false);
    history.commit('三', 5, 6);
    history.commit('四', 6, 7);
    expect(history.depth).toBe(3);
    // 最早的“一”被丢弃
    expect(history.undo(7)?.state).toBe(6);
    expect(history.undo(6)?.state).toBe(5);
    expect(history.undo(5)?.state).toBe(1);
    expect(history.undo(1)).toBeNull();
  });

  it('没有变化时不记入历史', () => {
    const history = new History<{ a: number }>(10);
    const state = { a: 1 };
    expect(history.commit('无变化', state, state)).toBe(false);
    expect(history.canUndo).toBe(false);
  });
});

describe('布局算法', () => {
  it('期望位置被占用时寻找不重叠的位置', () => {
    const doc = baseDoc();
    const pos = findFreePosition(doc, 300, 190, { x: 0, y: 0 });
    expect(pos).not.toEqual({ x: 0, y: 0 });
    const overlapsAny = doc.nodes.some(
      (node) =>
        !(pos.x + 300 + 28 <= node.x || node.x + node.width + 28 <= pos.x || pos.y + 190 + 28 <= node.y || node.y + node.height + 28 <= pos.y)
    );
    expect(overlapsAny).toBe(false);
    expect(findFreePosition(doc, 300, 190, { x: 5000, y: 5000 })).toEqual({ x: 5000, y: 5000 });
  });

  it('图片节点按原始宽高比计算尺寸并限制高度', () => {
    expect(imageNodeSize(1024, 1024)).toEqual({ width: 320, height: 320 });
    const portrait = imageNodeSize(1024, 1536);
    expect(portrait.height).toBe(460);
    expect(portrait.width).toBeLessThan(320);
    const landscape = imageNodeSize(1600, 900);
    expect(landscape.height).toBeGreaterThan(150);
    expect(landscape.width / landscape.height).toBeCloseTo(1600 / 900, 1);
    expect(imageNodeSize(null, null)).toEqual({ width: 320, height: 320 });
  });
});
