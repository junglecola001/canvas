import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { App } from '../../src/renderer/src/App';
import { api } from '../../src/renderer/src/lib/ipc';
import { resetMockBridgeForTests } from '../../src/renderer/src/lib/mockBridge';
import { useUiStore } from '../../src/renderer/src/stores/ui';
import { useWorkspaceStore } from '../../src/renderer/src/stores/workspace';

async function createProject(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  render(<App />);
  expect(await screen.findByRole('heading', { name: '我的项目' })).toBeInTheDocument();
  await user.type(screen.getByPlaceholderText('输入新项目名称'), '新功能测试');
  await user.click(screen.getByRole('button', { name: '新建项目' }));
  expect(await screen.findByRole('button', { name: /新功能测试/ })).toBeInTheDocument();
}

describe('边栏宽度、输出文件夹与子文件夹分类', () => {
  beforeEach(() => {
    resetMockBridgeForTests();
    useWorkspaceStore.setState({
      ready: false,
      projects: [],
      current: null,
      doc: null,
      dirty: false,
      saveState: 'saved',
      saveError: null,
      selectedNodeIds: [],
      selectedEdgeIds: []
    });
    useUiStore.setState({
      leftPanelOpen: true,
      leftPanelWidth: 336,
      leftTab: 'prompts',
      inspectorOpen: true,
      inspectorWidth: 312,
      settingsOpen: false,
      toasts: []
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('可拖拽调整左右边栏宽度并持久化到配置', async () => {
    const user = userEvent.setup();
    await createProject(user);
    const resizer = screen.getByTestId('left-panel-resizer');
    fireEvent.mouseDown(resizer, { button: 0, clientX: 336 });
    fireEvent.mouseMove(window, { clientX: 436 });
    fireEvent.mouseUp(window);
    await waitFor(async () => {
      expect((await api.configGet()).leftPanelWidth).toBe(436);
    });
    expect(screen.getByRole('complementary', { name: '提示词库' })).toHaveStyle({ width: '436px' });

    const inspectorResizer = screen.getByTestId('right-panel-resizer');
    fireEvent.mouseDown(inspectorResizer, { button: 0, clientX: 800 });
    fireEvent.mouseMove(window, { clientX: 700 });
    fireEvent.mouseUp(window);
    await waitFor(async () => {
      expect((await api.configGet()).inspectorWidth).toBe(412);
    });
    expect(screen.getByRole('complementary', { name: '检查器' })).toHaveStyle({ width: '412px' });
  });

  it('设置中选择生成图片保存文件夹，并能在本地文件夹面板按子文件夹分类浏览', async () => {
    const user = userEvent.setup();
    await createProject(user);

    // 设置 → 通用与数据 → 选择输出文件夹
    await user.click(screen.getByRole('button', { name: '设置' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: '通用与数据' }));
    await user.click(within(dialog).getByRole('button', { name: /选择文件夹/ }));
    await waitFor(async () => {
      expect((await api.configGet()).outputDir).toBeTruthy();
    });
    await user.click(within(dialog).getByRole('button', { name: '关闭' }));

    // 本地文件夹：根目录只展示子文件夹入口，子文件夹内的照片不放在主界面
    const header = screen.getByRole('banner');
    await user.click(within(header).getByRole('button', { name: '本地文件夹' }));
    const leftPanel = screen.getByRole('complementary', { name: '本地文件夹' });
    await user.click(within(leftPanel).getAllByRole('button', { name: '添加文件夹' })[0]!);
    await waitFor(() => expect(within(leftPanel).getByTestId('folder-grid')).toBeInTheDocument());
    await waitFor(() => expect(within(leftPanel).getByTestId('folder-dirs')).toBeInTheDocument());
    expect(within(leftPanel).queryByAltText('coat-01.jpg')).not.toBeInTheDocument();
    expect(within(leftPanel).queryByAltText('street-01.webp')).not.toBeInTheDocument();

    // 点击子文件夹进入该文件夹，仅显示该子文件夹的图片
    await user.click(within(leftPanel).getByRole('button', { name: 'looks' }));
    await waitFor(() => expect(within(leftPanel).getByAltText('coat-01.jpg')).toBeInTheDocument());
    expect(within(leftPanel).queryByAltText('street-01.webp')).not.toBeInTheDocument();
  });
});
