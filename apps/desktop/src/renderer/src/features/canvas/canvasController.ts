import type { Viewport } from '@canvas/canvas-core';

/**
 * 画布控制器：让画布外部的 store / 面板（添加节点、适应视图等）能调用 React Flow 实例，
 * 同时避免这些模块直接依赖 React 组件。
 */
export interface CanvasController {
  getCenterInFlow: () => { x: number; y: number };
  getViewport: () => Viewport;
  fitView: () => void;
  zoomTo: (zoom: number) => void;
  focusNodes: (nodeIds: string[]) => void;
  screenToFlow: (clientX: number, clientY: number) => { x: number; y: number };
}

let controller: CanvasController | null = null;

export function registerCanvasController(next: CanvasController | null): void {
  controller = next;
}

/** 新节点的插入中心（流坐标）；画布未挂载时退回一个固定点。 */
export function getCanvasInsertionPoint(): { x: number; y: number } {
  if (controller) {
    try {
      return controller.getCenterInFlow();
    } catch {
      // 忽略：画布可能正在卸载
    }
  }
  return { x: 240, y: 180 };
}

export function getCanvasController(): CanvasController | null {
  return controller;
}
