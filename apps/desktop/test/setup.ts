/**
 * jsdom 环境的最小 polyfill（React Flow 需要 ResizeObserver / DOMMatrixReadOnly）。
 * 注意：这里不导入 Testing Library / jest-dom 等较重的模块，避免拖慢 worker 启动；
 * 需要它们的测试文件在自己的顶部导入。
 */

class ResizeObserverMock {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

if (typeof window !== 'undefined') {
  if (!('ResizeObserver' in window)) {
    (window as unknown as { ResizeObserver: typeof ResizeObserverMock }).ResizeObserver = ResizeObserverMock;
  }
  if (!('DOMMatrixReadOnly' in window)) {
    class DOMMatrixReadOnlyMock {
      m22 = 1;
      constructor(transform?: number[]) {
        if (transform && transform.length === 6) this.m22 = transform[3] ?? 1;
      }
    }
    (window as unknown as { DOMMatrixReadOnly: typeof DOMMatrixReadOnlyMock }).DOMMatrixReadOnly = DOMMatrixReadOnlyMock;
  }
  if (!window.matchMedia) {
    window.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false
    })) as unknown as typeof window.matchMedia;
  }
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => undefined;
  }
  if (!Element.prototype.hasPointerCapture) {
    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.setPointerCapture = () => undefined;
    Element.prototype.releasePointerCapture = () => undefined;
  }
}
