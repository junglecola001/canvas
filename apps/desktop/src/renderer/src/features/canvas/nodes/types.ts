import type { Node } from '@xyflow/react';
import type { CanvasNode } from '@canvas/canvas-core';

export type CanvasRFNode = Node<{ doc: CanvasNode }, CanvasNode['type']>;
