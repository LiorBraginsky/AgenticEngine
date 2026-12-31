import { jest } from "bun:test";
import { loadLangStats } from "../../apps/daemon/domains/voice/text.js";
import { Bench, type BenchOptions } from "./bench.js";
import type { Row } from "./fake/dialects.js";

const open: Bench[] = [];

export async function bench(row: Row, o: BenchOptions = {}): Promise<Bench> {
  await loadLangStats();
  if (open.length === 0) jest.useFakeTimers({ now: 1_800_000_000_000 });
  const b = new Bench(row, o, (ms) => void jest.advanceTimersByTime(ms));
  open.push(b);
  await b.start();
  return b;
}

export async function closeAll(): Promise<number[]> {
  const left: number[] = [];
  for (const b of open.splice(0)) left.push((await b.stop()).sockets);
  jest.useRealTimers();
  return left;
}
