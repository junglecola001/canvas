import { expect, test, type Page } from '@playwright/test';

/**
 * 浏览器层端到端用例：前端运行在纯 Web 模式（Vite preview + Mock Bridge），
 * 覆盖「新建项目 → 提示词 → 生成 → PhotoCraft 版本 → 撤销重做 → 刷新恢复 → 项目包/删除」，
 * 以及「本地文件夹参考图」流程。真实桌面端（Electron）走同一套渲染代码与 IPC 契约。
 */

async function createProject(page: Page, name: string): Promise<void> {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '我的项目' })).toBeVisible();
  await expect(page.getByText('浏览器演示模式').first()).toBeVisible();
  await page.getByPlaceholder('输入新项目名称').fill(name);
  await page.getByRole('button', { name: '新建项目' }).click();
  await expect(page.getByRole('banner').getByRole('button', { name: new RegExp(name) })).toBeVisible();
  await expect(page.getByText('从一条创作流程开始')).toBeVisible();
}

test('提示词生成 → PhotoCraft 版本 → 撤销重做 → 刷新恢复 → 导出/删除项目', async ({ page }) => {
  await createProject(page, '春季人像探索');

  // 1. 提示词库：用内置提示词「窗边自然光人像」生成
  const promptCard = page.locator('article', { hasText: '窗边自然光人像' }).first();
  await promptCard.getByRole('button', { name: '用此提示词生成' }).click();
  const nodes = page.locator('.react-flow__node');
  await expect(nodes).toHaveCount(2);
  await expect(page.locator('.react-flow__edge')).toHaveCount(1);

  // 2. 检查器直接点击「生成」，结果成为图片节点
  const inspector = page.getByRole('complementary', { name: '检查器' });
  await expect(inspector.getByText(/窗边自然光人像/)).toBeVisible();
  await inspector.getByRole('button', { name: '生成', exact: true }).click();
  await expect(nodes).toHaveCount(3, { timeout: 10_000 });
  await expect(page.getByText('生成完成，结果已保存到素材库')).toBeVisible();
  const imageNode = page.locator('.react-flow__node[data-id]').filter({ hasText: '生成结果' });
  await expect(imageNode).toHaveCount(1);
  await expect(imageNode.locator('img')).toHaveAttribute('src', /^data:image\/svg\+xml/);

  // 3. 在 PhotoCraft 编辑：自动同步为子节点（原图节点不变，保留版本关系）
  await inspector.getByRole('button', { name: '在 PhotoCraft 编辑' }).click();
  await expect(nodes).toHaveCount(4, { timeout: 10_000 });
  await expect(page.getByText('PhotoCraft 修改已同步为新版本')).toBeVisible();
  await expect(inspector.getByRole('button', { name: /PhotoCraft 修改 v1/ })).toBeVisible();
  const childNode = page.locator('.react-flow__node[data-id]').filter({ hasText: 'PhotoCraft 修改' });
  await expect(childNode).toHaveCount(1);
  // 子节点与来源节点之间的 edit 连线
  await expect(page.locator('.react-flow__edge')).toHaveCount(3);

  // 4. 手动取回最新版本 → v2
  await inspector.getByRole('button', { name: '取回最新版本' }).click();
  await expect(inspector.getByRole('button', { name: /PhotoCraft 修改 v2/ })).toBeVisible({ timeout: 10_000 });

  // 5. 撤销 / 重做（键盘快捷键）：撤销删除 v2，重做恢复 v2
  await page.keyboard.press('Control+z');
  await expect(inspector.getByRole('button', { name: /PhotoCraft 修改 v2/ })).toHaveCount(0);
  await page.keyboard.press('Control+y');
  await expect(inspector.getByRole('button', { name: /PhotoCraft 修改 v2/ })).toBeVisible();

  // 版本切换：v1 → v2（当前版本徽标随选择变化）
  const versionButton = (name: RegExp) => inspector.getByRole('button', { name });
  await versionButton(/PhotoCraft 修改 v1/).click();
  await expect(versionButton(/PhotoCraft 修改 v1/)).toContainText('当前显示');
  await versionButton(/PhotoCraft 修改 v2/).click();
  await expect(versionButton(/PhotoCraft 修改 v2/)).toContainText('当前显示');

  // 6. 等待自动保存完成后刷新页面：项目、节点、版本完整恢复（自动打开最近项目）
  await expect(page.getByRole('banner').getByText('已保存')).toBeVisible({ timeout: 8000 });
  await page.reload();
  await expect(page.getByRole('banner').getByRole('button', { name: /春季人像探索/ })).toBeVisible();
  await expect(page.locator('.react-flow__node')).toHaveCount(4);
  await page.getByRole('complementary', { name: '检查器' }).getByRole('button', { name: '导出项目包…' }).click();

  // 7. 返回项目列表：导出项目包（Mock 写出到演示路径）并删除项目
  await page.getByRole('button', { name: '返回项目列表' }).click();
  await expect(page.getByRole('heading', { name: '我的项目' })).toBeVisible();
  const projectCard = page.getByTestId('project-card').first();
  await expect(projectCard).toContainText('春季人像探索');
  await projectCard.getByRole('button', { name: '导出项目包' }).click();
  await expect(page.getByText(/项目包已导出/).last()).toBeVisible();
  await projectCard.getByRole('button', { name: '删除项目' }).click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await page.getByRole('alertdialog').getByRole('checkbox').check();
  await page.getByRole('alertdialog').getByRole('button', { name: '删除项目' }).click();
  await expect(page.getByTestId('project-card')).toHaveCount(0);
  await expect(page.getByText('还没有项目')).toBeVisible();
});

test('本地文件夹参考图：添加文件夹、勾选图片、连接生成节点并带参考图生成', async ({ page }) => {
  await createProject(page, '文件夹参考测试');

  // 从空画布入口「直接生成」创建生成节点（内联提示词）
  await page.getByRole('button', { name: /直接生成/ }).click();
  const nodes = page.locator('.react-flow__node');
  await expect(nodes).toHaveCount(1);
  const inspector = page.getByRole('complementary', { name: '检查器' });
  await inspector.getByLabel('提示词正文（直接生成）').fill('参考图里的外套颜色，生成棚拍人像');
  // 修改提示词后失焦提交历史快照
  await inspector.getByLabel('提示词正文（直接生成）').blur();

  // 添加本地文件夹并放到画布
  const header = page.getByRole('banner');
  await header.getByRole('button', { name: '本地文件夹' }).click();
  const leftPanel = page.getByRole('complementary', { name: '本地文件夹' });
  await leftPanel.getByRole('button', { name: '添加文件夹' }).first().click();
  await expect(leftPanel.getByTestId('folder-grid')).toBeVisible();
  await expect(leftPanel.getByRole('button', { name: '添加到画布' })).toBeEnabled();
  await expect(leftPanel.getByAltText('coat-01.jpg')).toHaveCount(0);
  await leftPanel.getByRole('button', { name: '添加到画布' }).click();
  await expect(nodes).toHaveCount(2);

  // 进入子文件夹后双击面板缩略图 → 创建单张本地文件夹图片节点（引用同一个本地文件）
  await leftPanel.getByRole('button', { name: 'looks' }).click();
  await leftPanel.getByAltText('coat-01.jpg').dblclick();
  await expect(nodes).toHaveCount(3);
  const localImageNode = page.locator('.react-flow__node[data-id]').filter({ hasText: '本地文件夹' });
  await expect(localImageNode).toHaveCount(1);
  await expect(localImageNode.locator('img')).toHaveAttribute('src', /^data:image\/svg\+xml/);

  // 让所有节点都在视口内，便于点选缩略图与生成节点
  await page.getByRole('button', { name: '适应内容' }).click();
  await page.waitForTimeout(400);

  // 在文件夹节点里进入子文件夹并勾选两张图片
  const folderNode = page.locator('.react-flow__node[data-id]').filter({ hasText: 'looks' }).first();
  await folderNode.getByRole('button', { name: 'looks' }).click();
  await folderNode.getByRole('button', { name: 'looks/coat-01.jpg' }).click();
  await folderNode.getByRole('button', { name: 'looks/coat-02.jpg' }).click();
  await expect(folderNode.getByText('已选 2 张')).toBeVisible();

  // 选中生成节点（点击节点卡片左上角头部区域，避免点到节点内的按钮）：检查器里把文件夹节点连接为参考来源
  const generatorNode = page.locator('.react-flow__node[data-id]').filter({ hasText: '生成' }).first();
  const generatorBox = await generatorNode.boundingBox();
  expect(generatorBox).not.toBeNull();
  await page.mouse.click(generatorBox!.x + 26, generatorBox!.y + 14);
  await expect(inspector.getByRole('button', { name: '生成', exact: true })).toBeVisible();
  await expect(inspector.getByText(/已选 2 张/)).toBeVisible();
  const connectRow = inspector.locator('div', { hasText: '已选 2 张' }).filter({ has: page.getByRole('button', { name: '连接' }) }).last();
  await connectRow.getByRole('button', { name: '连接' }).click();
  await expect(inspector.getByText(/将上传 2 张参考图/)).toBeVisible();

  // 带参考图生成
  await inspector.getByRole('button', { name: '生成', exact: true }).click();
  await expect(nodes).toHaveCount(4, { timeout: 10_000 });
  await expect(page.locator('.react-flow__node[data-id]').filter({ hasText: '生成结果' })).toHaveCount(1);

  // 文件夹节点交互：mock 中无法直接删除文件，这里验证“清空/全选当前文件夹”交互
  await folderNode.getByRole('button', { name: '清空' }).click();
  await expect(folderNode.getByText('已选 0 张')).toBeVisible();
  await folderNode.getByRole('button', { name: '全选当前文件夹' }).click();
  await expect(folderNode.getByText('已选 4 张')).toBeVisible();
});
