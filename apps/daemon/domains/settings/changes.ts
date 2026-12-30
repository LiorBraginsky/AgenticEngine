import type { SettingChange } from "@agentic/contracts";

export interface ProposedChange extends Omit<SettingChange, "id" | "kind"> {
  key: string;
  apply(): boolean;
}

const WAITING_MAX = 4;

export class SettingChanges {
  private changes: { id: string; change: ProposedChange }[] = [];

  propose(change: ProposedChange): void {
    const known = this.changes.find((c) => c.change.key === change.key);
    if (known) known.change = change;
    else this.changes = [...this.changes, { id: crypto.randomUUID(), change }].slice(-WAITING_MAX);
  }

  withdraw(key: string): void {
    this.changes = this.changes.filter((c) => c.change.key !== key);
  }

  waits(key: string): boolean {
    return this.changes.some((c) => c.change.key === key);
  }

  waiting(): SettingChange[] {
    return this.changes.map(({ id, change: { text, detail, accept, refuse, done } }) => ({ id, kind: "change", text, ...(detail === undefined ? {} : { detail }), accept, refuse, done }));
  }

  answer(id: string, answer: "save" | "remove"): { ok: true } | { ok: false; reason: "failed" } | undefined {
    const asked = this.changes.find((c) => c.id === id);
    if (asked === undefined) return undefined;
    if (answer === "save" && !asked.change.apply()) return { ok: false, reason: "failed" };
    this.changes = this.changes.filter((c) => c !== asked);
    return { ok: true };
  }
}
