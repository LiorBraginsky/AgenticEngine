export function background(work: Promise<unknown> | undefined, name: string): void {
  work?.catch((err: unknown) => {
    console.error(`[${name}] background work failed (non-fatal):`, err instanceof Error ? err.message : "non-Error thrown");
  });
}
