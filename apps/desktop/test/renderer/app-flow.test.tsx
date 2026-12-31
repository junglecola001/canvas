import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../../src/renderer/src/App';
import { resetMockBridgeForTests } from '../../src/renderer/src/lib/mockBridge';
import { useWorkspaceStore } from '../../src/renderer/src/stores/workspace';

/**
 * 完整前端流程（jsdom + Mock Bridge）：
 * 新建项目 → 提示词“用此提示词生成” → 生成图片 → PhotoCraft 自动同步子节点与版本切换 →
 * 手动取回最新版本 → 撤销 → 添加本地文件夹 → 勾选参考图 → 在检查器中连接参考并带参考图生成。
 */
describe('App 完整创作流程（Mock Bridge）', () => {
  beforeAll(() => {
    resetMockBridgeForTests();
  });

  afterEach(() => {
    cleanup();
  });

  it(
    '从提示词到生成、PhotoCraft 版本、文件夹参考图与撤销',
    async () => {
      const user = userEvent.setup();
      render(<App />);

      // 项目列表
      expect(await screen.findByRole('heading', { name: '我的项目' })).toBeInTheDocument();
      expect(screen.getByText('浏览器演示模式')).toBeInTheDocument();

      // 新建项目并进入画布
      await user.type(screen.getByPlaceholderText('输入新项目名称'), '春季人像探索');
      await user.click(screen.getByRole('button', { name: '新建项目' }));
      expect(await screen.findByRole('button', { name: /春季人像探索/ })).toBeInTheDocument();
      expect(screen.getByText('从一条创作流程开始')).toBeInTheDocument();
      const projectId = useWorkspaceStore.getState().current!.id;

      // 提示词库：用内置提示词“窗边自然光人像”生成
      const promptPanel = screen.getByRole('complementary', { name: '提示词库' });
      const card = (await within(promptPanel).findByText('窗边自然光人像')).closest('article');
      expect(card).not.toBeNull();
      await user.click(within(card as HTMLElement).getByRole('button', { name: '用此提示词生成' }));
      let doc = useWorkspaceStore.getState().doc!;
      expect(doc.nodes.filter((node) => node.type === 'prompt')).toHaveLength(1);
      expect(doc.nodes.filter((node) => node.type === 'generator')).toHaveLength(1);
      expect(doc.edges.filter((edge) => edge.kind === 'prompt')).toHaveLength(1);
      const generatorId = doc.nodes.find((node) => node.type === 'generator')!.id;
      await waitFor(() => expect(document.querySelectorAll('.react-flow__node').length).toBe(2));

      // 检查器里直接点击「生成」
      const inspector = screen.getByRole('complementary', { name: '检查器' });
      expect(within(inspector).getByText(/窗边自然光人像/)).toBeInTheDocument();
      await user.click(within(inspector).getByRole('button', { name: '生成' }));

      // 等待 Mock 生成完成，画布上出现结果图片节点并自动选中
      await waitFor(
        () => {
          const current = useWorkspaceStore.getState().doc!;
          expect(current.nodes.filter((node) => node.type === 'image')).toHaveLength(1);
          expect(current.edges.filter((edge) => edge.kind === 'result')).toHaveLength(1);
        },
        { timeout: 5000 }
      );
      await screen.findByText('生成完成，结果已保存到素材库');
      doc = useWorkspaceStore.getState().doc!;
      const generatedNode = doc.nodes.find((node) => node.type === 'image')!;
      expect(generatedNode.type === 'image' && generatedNode.data.origin).toBe('generated');
      expect(generatedNode.type === 'image' && generatedNode.data.assetId).toMatch(/^sha256:/);
      expect(useWorkspaceStore.getState().selectedNodeIds).toEqual([generatedNode.id]);
      await waitFor(() => expect(document.querySelectorAll('.react-flow__node').length).toBe(3));

      // 在 PhotoCraft 编辑（结果节点已选中，检查器显示图片节点操作）
      const editButton = await within(inspector).findByRole('button', { name: '在 PhotoCraft 编辑' });
      await user.click(editButton);

      // Mock PhotoCraft 650ms 后自动回传一个修改版本 → 前端创建子节点并保留原节点
      await waitFor(
        () => {
          const current = useWorkspaceStore.getState().doc!;
          expect(current.nodes.some((node) => node.type === 'image' && node.data.origin === 'photocraft-edit')).toBe(true);
        },
        { timeout: 5000 }
      );
      doc = useWorkspaceStore.getState().doc!;
      const childNode = doc.nodes.find((node) => node.type === 'image' && node.data.origin === 'photocraft-edit')!;
      expect(childNode.type === 'image' && childNode.data.derivedFromAssetId).toBe(generatedNode.type === 'image' ? generatedNode.data.assetId : null);
      expect(childNode.type === 'image' && childNode.data.sourceNodeId).toBe(generatedNode.id);
      expect(doc.nodes.filter((node) => node.id === generatedNode.id)).toHaveLength(1);
      expect(doc.edges.filter((edge) => edge.kind === 'edit')).toHaveLength(1);
      const originalAfter = doc.nodes.find((node) => node.id === generatedNode.id)!;
      expect(originalAfter.type === 'image' && originalAfter.data.versions).toHaveLength(0);

      // 检查器显示版本列表：子节点的第一个修改版本 v1 作为基础版本显示
      await within(inspector).findByRole('button', { name: /PhotoCraft 修改 v1/ });

      // 手动「取回最新版本」→ 追加 v2
      await user.click(within(inspector).getByRole('button', { name: '取回最新版本' }));
      await waitFor(
        () => {
          const node = useWorkspaceStore.getState().doc!.nodes.find((item) => item.id === childNode.id) as { data: { versions: unknown[]; currentVersion: number } };
          expect(node.data.versions).toHaveLength(1);
          expect(node.data.currentVersion).toBe(1);
        },
        { timeout: 4000 }
      );
      await within(inspector).findByRole('button', { name: /PhotoCraft 修改 v2/ });

      // 撤销：回到只有 v1 的状态（Ctrl+Z）
      fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
      await waitFor(() => {
        const node = useWorkspaceStore.getState().doc!.nodes.find((item) => item.id === childNode.id) as { data: { versions: unknown[]; currentVersion: number } };
        expect(node.data.versions).toHaveLength(0);
        expect(node.data.currentVersion).toBe(0);
      });
      // 重做：再回到 v2（Ctrl+Y）
      fireEvent.keyDown(window, { key: 'y', ctrlKey: true });
      await waitFor(() => {
        const node = useWorkspaceStore.getState().doc!.nodes.find((item) => item.id === childNode.id) as { data: { versions: unknown[] } };
        expect(node.data.versions).toHaveLength(1);
      });

      // 版本切换：v1（基础版本）→ v2
      const versionButtons = () => within(inspector).getAllByRole('button').filter((button) => /PhotoCraft 修改 v\d/.test(button.textContent ?? ''));
      expect(versionButtons().length).toBeGreaterThanOrEqual(2);
      await user.click(versionButtons().find((button) => button.textContent?.includes('PhotoCraft 修改 v1'))!);
      expect((useWorkspaceStore.getState().doc!.nodes.find((node) => node.id === childNode.id) as { data: { currentVersion: number } }).data.currentVersion).toBe(0);
      await user.click(versionButtons().find((button) => button.textContent?.includes('PhotoCraft 修改 v2'))!);
      expect((useWorkspaceStore.getState().doc!.nodes.find((node) => node.id === childNode.id) as { data: { currentVersion: number } }).data.currentVersion).toBe(1);

      // 本地文件夹面板：添加文件夹、添加到画布
      const header = screen.getByRole('banner');
      await user.click(within(header).getByRole('button', { name: '本地文件夹' }));
      const leftPanel = screen.getByRole('complementary', { name: '本地文件夹' });
      await user.click(within(leftPanel).getAllByRole('button', { name: '添加文件夹' })[0]!);
      await waitFor(() => expect(within(leftPanel).getByTestId('folder-grid')).toBeInTheDocument());
      expect(within(leftPanel).getAllByText('looks').length).toBeGreaterThan(0);
      await user.click(within(leftPanel).getAllByRole('button', { name: '添加到画布' })[0]!);
      doc = useWorkspaceStore.getState().doc!;
      const folderNode = doc.nodes.find((node) => node.type === 'folder-ref')!;
      expect(folderNode.type === 'folder-ref' && folderNode.data.selectedPaths).toEqual([]);
      expect(folderNode.type === 'folder-ref' && folderNode.data.folderId).toMatch(/^fld_mock_/);

      // 文件夹节点主界面只展示子文件夹入口，子文件夹内的照片需进入后显示；滚轮区带 nowheel 防止缩放画布
      const folderNodeEl = document.querySelector(`.react-flow__node[data-id="${folderNode.id}"]`) as HTMLElement;
      expect(folderNodeEl).not.toBeNull();
      const scrollArea = within(folderNodeEl).getByTestId('folder-ref-scroll');
      expect(scrollArea).toHaveClass('nowheel');
      expect(within(folderNodeEl).queryByRole('button', { name: 'looks/coat-01.jpg' })).not.toBeInTheDocument();
      expect(within(folderNodeEl).queryByText('上一页')).not.toBeInTheDocument();
      await user.click(await within(folderNodeEl).findByRole('button', { name: 'looks' }));

      // 在文件夹节点里勾选两张图片
      const firstThumb = await within(folderNodeEl).findByRole('button', { name: 'looks/coat-01.jpg' });
      await user.click(firstThumb);
      await user.click(within(folderNodeEl).getByRole('button', { name: 'looks/coat-02.jpg' }));
      await waitFor(() => {
        const node = useWorkspaceStore.getState().doc!.nodes.find((item) => item.id === folderNode.id) as { data: { selectedPaths: string[] } };
        expect(node.data.selectedPaths).toEqual(['looks/coat-01.jpg', 'looks/coat-02.jpg']);
      });
      expect((await screen.findAllByText('已选 2 张')).length).toBeGreaterThan(0);

      // 选中生成节点，在检查器里把文件夹节点连接为参考来源
      // （jsdom 中 React Flow 节点没有布局尺寸，点击命中测试不可用，这里直接设置选中状态；
      //   浏览器里的真实点选由 Playwright E2E 覆盖）
      expect(document.querySelector(`.react-flow__node[data-id="${generatorId}"]`)).not.toBeNull();
      act(() => useWorkspaceStore.getState().setSelection([generatorId], []));
      await waitFor(() => expect(useWorkspaceStore.getState().selectedNodeIds).toEqual([generatorId]));
      await waitFor(() => expect(document.querySelector('.react-flow__node.selected')).not.toBeNull());
      const inspectorNow = screen.getByRole('complementary', { name: '检查器' });
      const connectRow = (await within(inspectorNow).findByText(/已选 2 张/)).closest('div');
      expect(connectRow).not.toBeNull();
      await user.click(within(connectRow as HTMLElement).getByRole('button', { name: '连接' }));
      doc = useWorkspaceStore.getState().doc!;
      expect(doc.edges.filter((edge) => edge.kind === 'references' && edge.from.nodeId === folderNode.id && edge.to.nodeId === generatorId)).toHaveLength(1);
      expect(within(inspectorNow).getByText(/将上传 2 张参考图/)).toBeInTheDocument();

      // 带参考图再生成一次：结果节点追加，旧结果保留
      const imageCountBefore = doc.nodes.filter((node) => node.type === 'image').length;
      await user.click(within(inspectorNow).getByRole('button', { name: '生成' }));
      await waitFor(
        () => {
          const current = useWorkspaceStore.getState().doc!;
          expect(current.nodes.filter((node) => node.type === 'image').length).toBe(imageCountBefore + 1);
        },
        { timeout: 5000 }
      );

      // 强制落盘，mock 后端保存成功
      await act(async () => {
        await useWorkspaceStore.getState().flush('manual');
      });
      expect(useWorkspaceStore.getState().saveState).toBe('saved');
      const stored = JSON.parse(localStorage.getItem('canvas.mock.state.v2') as string) as { projects: Array<{ record: { id: string; document: { nodes: unknown[] } } }> };
      const savedProject = stored.projects.find((item) => item.record.id === projectId);
      expect(savedProject?.record.document.nodes.length).toBe(useWorkspaceStore.getState().doc!.nodes.length);
      expect(screen.getAllByText('已保存').length).toBeGreaterThan(0);
    },
    120_000
  );
});
