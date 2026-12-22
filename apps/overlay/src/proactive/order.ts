export function createEventQueue<E, R>(post: (id: string, ev: E) => Promise<R>, failed: R): (id: string, ev: E) => Promise<R> {
  const chains = new Map<string, Promise<unknown>>();
  return (id, ev) => {
    const next = (chains.get(id) ?? Promise.resolve()).then(() => post(id, ev)).catch(() => failed);
    chains.set(id, next);
    void next.then(() => {
      if (chains.get(id) === next) chains.delete(id);
    });
    return next;
  };
}

export function teardownEffects(s: { closingByUser: boolean; actionRunning: boolean }): { withdraw: boolean; requeue: boolean } {
  if (s.closingByUser) return { withdraw: false, requeue: false };
  return { withdraw: true, requeue: !s.actionRunning };
}
