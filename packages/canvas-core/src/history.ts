export interface HistorySnapshot<T> {
  label: string;
  state: T;
}

/**
 * 基于快照的撤销/重做历史。画布文档只是轻量 JSON（不含图片 base64），
 * 100 步快照的内存占用可控，并且天然不会出现“逆命令”不同步的问题。
 */
export class History<T> {
  private past: HistorySnapshot<T>[] = [];
  private future: HistorySnapshot<T>[] = [];

  constructor(readonly limit = 100) {}

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }

  get undoLabel(): string | null {
    return this.past.length ? (this.past[this.past.length - 1] as HistorySnapshot<T>).label : null;
  }

  get redoLabel(): string | null {
    return this.future.length ? (this.future[this.future.length - 1] as HistorySnapshot<T>).label : null;
  }

  get depth(): number {
    return this.past.length;
  }

  /** 在已经得到新状态之后调用：prev 为变更前状态，next 仅用于判断是否真的发生变化。 */
  commit(label: string, prev: T, next: T): boolean {
    if (Object.is(prev, next)) return false;
    this.past.push({ label, state: prev });
    if (this.past.length > this.limit) this.past.splice(0, this.past.length - this.limit);
    this.future = [];
    return true;
  }

  undo(current: T): { state: T; label: string } | null {
    const entry = this.past.pop();
    if (!entry) return null;
    this.future.push({ label: entry.label, state: current });
    return { state: entry.state, label: entry.label };
  }

  redo(current: T): { state: T; label: string } | null {
    const entry = this.future.pop();
    if (!entry) return null;
    this.past.push({ label: entry.label, state: current });
    return { state: entry.state, label: entry.label };
  }

  clear(): void {
    this.past = [];
    this.future = [];
  }
}
