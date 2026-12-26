import type { CanvasNode, ProjectDocument } from './schema';

export const NODE_DEFAULT_SIZES = {
  prompt: { width: 300, height: 190 },
  'folder-ref': { width: 340, height: 360 },
  generator: { width: 360, height: 320 },
  image: { width: 320, height: 320 },
  'image-portrait': { width: 300, height: 420 },
  'image-landscape': { width: 380, height: 280 }
} as const;

export const PLACEMENT_GAP = 28;

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

function overlaps(a: Rect, b: Rect, gap: number): boolean {
  return !(
    a.x + a.width + gap <= b.x ||
    b.x + b.width + gap <= a.x ||
    a.y + a.height + gap <= b.y ||
    b.y + b.height + gap <= a.y
  );
}

/**
 * 从期望位置开始，按环形扩展的网格寻找不与现有节点重叠的位置。
 * 找不到时（极端拥挤）返回期望位置，由用户自行调整。
 */
export function findFreePosition(
  doc: ProjectDocument,
  width: number,
  height: number,
  desired: { x: number; y: number },
  opts?: { ignoreNodeIds?: string[]; gap?: number; maxRings?: number }
): { x: number; y: number } {
  const gap = opts?.gap ?? PLACEMENT_GAP;
  const ignore = new Set(opts?.ignoreNodeIds ?? []);
  const others = doc.nodes.filter((node) => !ignore.has(node.id));
  const stepX = width + gap;
  const stepY = height + gap;
  const maxRings = opts?.maxRings ?? 24;
  const fits = (x: number, y: number): boolean => {
    const candidate = { x, y, width, height };
    return !others.some((node) => overlaps(candidate, node, gap));
  };

  const baseX = Math.round(desired.x);
  const baseY = Math.round(desired.y);
  if (!others.some((node) => overlaps({ x: baseX, y: baseY, width, height }, node, gap))) {
    return { x: baseX, y: baseY };
  }
  // 环形搜索：依次尝试右侧、下方、左侧、上方以及斜向位置。
  const ringOffsets: Array<[number, number]> = [];
  for (let ring = 1; ring <= maxRings; ring += 1) {
    for (let dx = -ring; dx <= ring; dx += 1) {
      for (let dy = -ring; dy <= ring; dy += 1) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
        ringOffsets.push([dx, dy]);
      }
    }
  }
  ringOffsets.sort((a, b) => {
    const da = Math.abs(a[0]) + Math.abs(a[1]) + (a[0] < 0 ? 0.2 : 0);
    const db = Math.abs(b[0]) + Math.abs(b[1]) + (b[0] < 0 ? 0.2 : 0);
    return da - db;
  });
  for (const [dx, dy] of ringOffsets) {
    const x = baseX + dx * stepX;
    const y = baseY + dy * stepY;
    if (fits(x, y)) return { x, y };
  }
  return { x: baseX, y: baseY };
}

/** 根据图片原始宽高比计算默认节点显示尺寸（横向更宽、纵向更高，保持比例）。 */
export function imageNodeSize(
  naturalWidth?: number | null,
  naturalHeight?: number | null,
  opts?: { baseWidth?: number; minHeight?: number; maxHeight?: number }
): { width: number; height: number } {
  const baseWidth = opts?.baseWidth ?? 320;
  const minHeight = opts?.minHeight ?? 200;
  const maxHeight = opts?.maxHeight ?? 460;
  if (!naturalWidth || !naturalHeight || naturalWidth <= 0 || naturalHeight <= 0) {
    return { width: baseWidth, height: baseWidth };
  }
  const aspect = naturalWidth / naturalHeight;
  let width = baseWidth;
  let height = Math.round(width / aspect);
  if (height > maxHeight) {
    height = maxHeight;
    width = Math.round(height * aspect);
  } else if (height < minHeight) {
    height = minHeight;
    width = Math.round(height * aspect);
  }
  width = Math.min(560, Math.max(160, width));
  height = Math.min(maxHeight, Math.max(120, height));
  return { width, height };
}

/** 计算一组节点的包围盒（用于适应视图/粘贴定位）。 */
export function nodesBounds(nodes: CanvasNode[]): Rect | null {
  if (!nodes.length) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const node of nodes) {
    minX = Math.min(minX, node.x);
    minY = Math.min(minY, node.y);
    maxX = Math.max(maxX, node.x + node.width);
    maxY = Math.max(maxY, node.y + node.height);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}
