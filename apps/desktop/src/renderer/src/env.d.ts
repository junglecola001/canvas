/// <reference types="vite/client" />

import type { CanvasBridge } from '../../shared/api';

declare global {
  interface Window {
    canvasBridge?: CanvasBridge;
  }
}

export {};
