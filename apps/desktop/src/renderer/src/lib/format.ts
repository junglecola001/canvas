const pad = (value: number): string => String(value).padStart(2, '0');

/** 格式化为本地时间：同年显示 MM-DD HH:mm，跨年显示 YYYY-MM-DD HH:mm。 */
export function formatTime(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (date.getFullYear() === now.getFullYear()) return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${time}`;
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${time}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function shortId(id: string, length = 10): string {
  if (id.length <= length + 3) return id;
  return `${id.slice(0, length)}…`;
}

export function basename(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] ?? path;
}

export function parseListInput(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/[\n,，]/)) {
    const value = raw.trim();
    if (value && !out.includes(value)) out.push(value);
  }
  return out;
}
