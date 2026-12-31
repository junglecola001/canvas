import { useEffect } from 'react';
import { getCanvasController } from './canvasController';
import { useGenerationStore } from '../../stores/generation';
import { useUiStore } from '../../stores/ui';
import { useWorkspaceStore } from '../../stores/workspace';
import { editImageNodeInPhotoCraft } from '../photocraft/usePhotoCraft';

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable;
}

/**
 * 画布快捷键（输入法组合期间不触发；输入框聚焦时不触发删除/撤销等破坏性操作）：
 * 空格+拖动/中键 平移（由 React Flow 处理）· 滚轮缩放 · Ctrl+0 适应内容 · Ctrl+1 100%
 * Ctrl+A 全选 · Ctrl+C/X/V/D 复制/剪切/粘贴/副本 · Delete/Backspace 删除
 * Ctrl+Z 撤销 · Ctrl+Y / Ctrl+Shift+Z 重做 · Ctrl+Enter 运行选中的生成节点
 * Ctrl+E 在 PhotoCraft 编辑选中的图片 · Ctrl+S 强制落盘 · Esc 取消选择
 */
export function useCanvasShortcuts(): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      const workspace = useWorkspaceStore.getState();
      if (!workspace.current || !workspace.doc) return;
      const ui = useUiStore.getState();
      if (ui.chatOpen || ui.settingsOpen || ui.lightbox || ui.confirmState || ui.photoCraftGuide) return;

      const target = event.target;
      const editing = isEditableTarget(target);
      const mod = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      const selectedNodes = workspace.doc.nodes.filter((node) => workspace.selectedNodeIds.includes(node.id));

      if (mod && key === 's') {
        event.preventDefault();
        void workspace.flush('manual');
        return;
      }
      if (mod && key === '0') {
        event.preventDefault();
        getCanvasController()?.fitView();
        return;
      }
      if (mod && key === '1') {
        event.preventDefault();
        getCanvasController()?.zoomTo(1);
        return;
      }
      if (mod && key === 'enter') {
        const generator = selectedNodes.find((node) => node.type === 'generator');
        if (generator) {
          event.preventDefault();
          void useGenerationStore.getState().startForNode(workspace.current.id, generator.id);
        }
        return;
      }
      if (mod && key === 'e') {
        const image = selectedNodes.find((node) => node.type === 'image');
        if (image && image.type === 'image') {
          event.preventDefault();
          void editImageNodeInPhotoCraft(image);
        }
        return;
      }
      if (editing) return;

      if (mod && key === 'z' && !event.shiftKey) {
        event.preventDefault();
        workspace.undo();
        return;
      }
      if (mod && (key === 'y' || (key === 'z' && event.shiftKey))) {
        event.preventDefault();
        workspace.redo();
        return;
      }
      if (mod && key === 'a') {
        event.preventDefault();
        workspace.selectAll();
        return;
      }
      if (mod && key === 'c') {
        if (window.getSelection()?.toString()) return;
        workspace.copySelected();
        return;
      }
      if (mod && key === 'x') {
        event.preventDefault();
        workspace.cutSelected();
        return;
      }
      if (mod && key === 'v') {
        if (workspace.clipboard && workspace.clipboard.nodes.length > 0) {
          event.preventDefault();
          workspace.paste();
        }
        // 剪贴板里没有节点时不拦截，让 paste 事件处理图片
        return;
      }
      if (mod && key === 'd') {
        event.preventDefault();
        workspace.duplicateSelected();
        return;
      }
      if ((key === 'delete' || key === 'backspace') && !mod && !event.altKey) {
        event.preventDefault();
        workspace.deleteSelected();
        return;
      }
      if (key === 'escape' && !mod) {
        workspace.setSelection([], []);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
