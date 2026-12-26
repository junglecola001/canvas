export interface EventSink {
  emit(event: string, payload: unknown): void;
}

/** 测试与无窗口模式下使用的事件收集器。 */
export class MemoryEventSink implements EventSink {
  readonly events: Array<{ event: string; payload: any }> = [];
  private waiters: Array<{ event: string; predicate?: (payload: any) => boolean; resolve: (payload: any) => void }> = [];

  emit(event: string, payload: unknown): void {
    this.events.push({ event, payload });
    for (const waiter of [...this.waiters]) {
      if (waiter.event === event && (!waiter.predicate || waiter.predicate(payload))) {
        this.waiters.splice(this.waiters.indexOf(waiter), 1);
        waiter.resolve(payload);
      }
    }
  }

  waitFor<T = any>(event: string, predicate?: (payload: any) => boolean, timeoutMs = 5000): Promise<T> {
    const found = this.events.find((item) => item.event === event && (!predicate || predicate(item.payload)));
    if (found) return Promise.resolve(found.payload as T);
    return new Promise<T>((resolve, reject) => {
      const waiter = {
        event,
        predicate,
        resolve: (payload: T) => {
          clearTimeout(timer);
          resolve(payload);
        }
      };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((item) => item !== waiter);
        reject(new Error(`等待事件 ${event} 超时`));
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }
}
