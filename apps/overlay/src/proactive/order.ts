/**
 * Small pure helpers for the widget's speak-first card (spec proactivity-speak-first).
 */

/**
 * Card events go to the daemon in the order they happened, per item: a "withdrawn" that overtook
 * its "shown" would leave the sentence armed for a card no longer on screen. Items do not wait on
 * each other. A failed post never rejects the chain (it resolves with `failed`).
 */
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

/**
 * The card left the screen. Closed by the user (×, Mute, Never, its action finishing): nothing
 * more. Anything else (a turn drew over it): the sentence must not follow now ("withdrawn"), and
 * the card comes back later, unless its own action is running (a started ritual's turn drew over
 * it: done, not taken away).
 */
export function teardownEffects(s: { closingByUser: boolean; actionRunning: boolean }): { withdraw: boolean; requeue: boolean } {
  if (s.closingByUser) return { withdraw: false, requeue: false };
  return { withdraw: true, requeue: !s.actionRunning };
}
