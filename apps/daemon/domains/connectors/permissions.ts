export const WORK_IDLE_MS = 5 * 60_000;

interface Grant {
  connectorId: string;
  instance: string | undefined;
  usedAt: number;
  onItsOwn: boolean;
}

const keyOf = (threadId: string, connectorId: string): string => JSON.stringify([threadId, connectorId]);

export class Permissions {
  private readonly grants = new Map<string, Grant>();

  constructor(private readonly clock: () => number) {}

  allow(threadId: string, connectorId: string, instance: string | undefined, onItsOwn: boolean): void {
    this.grants.set(keyOf(threadId, connectorId), { connectorId, instance, usedAt: this.clock(), onItsOwn });
  }

  covers(threadId: string | undefined, connectorId: string, instance: string | undefined): boolean {
    const grant = this.find(threadId, connectorId);
    return grant !== undefined && grant.instance === instance && this.isFresh(grant);
  }

  allowedOnACard(threadId: string | undefined, connectorId: string, instance: string | undefined): boolean {
    return this.covers(threadId, connectorId, instance) && this.find(threadId, connectorId)?.onItsOwn === false;
  }

  dropIfIdle(threadId: string | undefined, connectorId: string): void {
    const grant = this.find(threadId, connectorId);
    if (threadId !== undefined && grant && !this.isFresh(grant)) this.grants.delete(keyOf(threadId, connectorId));
  }

  dropIdle(now: number): void {
    for (const [key, grant] of this.grants) if (now - grant.usedAt >= WORK_IDLE_MS) this.grants.delete(key);
  }

  used(threadId: string | undefined, connectorId: string): void {
    const grant = this.find(threadId, connectorId);
    if (grant) grant.usedAt = this.clock();
  }

  end(only?: string): void {
    for (const [key, grant] of this.grants) if (only === undefined || grant.connectorId === only) this.grants.delete(key);
  }

  get any(): boolean {
    return this.grants.size > 0;
  }

  get anyFresh(): boolean {
    return [...this.grants.values()].some((grant) => this.isFresh(grant));
  }

  get lastUsedAt(): number {
    return Math.max(...[...this.grants.values()].map((grant) => grant.usedAt));
  }

  get connectorIds(): string[] {
    return [...this.grants.values()].map((grant) => grant.connectorId);
  }

  private find(threadId: string | undefined, connectorId: string): Grant | undefined {
    return threadId === undefined ? undefined : this.grants.get(keyOf(threadId, connectorId));
  }

  private isFresh(grant: Grant): boolean {
    return this.clock() - grant.usedAt < WORK_IDLE_MS;
  }
}
