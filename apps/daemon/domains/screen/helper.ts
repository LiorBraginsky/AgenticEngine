import { ScreenAnswer, type ScreenGlow, ScreenLeft, type ScreenAsk, type ScreenPaint, type ScreenRect, type ScreenSeen } from "@agentic/contracts";
import { background, type ChildProcess, lineSplitter, startProcess } from "@agentic/kernel";

export type Trouble = Extract<ScreenAnswer, { ok: false }>["error"] | "helper_failed";
export type Looked = { ok: true; seen: ScreenSeen } | { ok: false; error: Trouble };

export interface Eyes {
  look(at?: { ahead?: boolean; engine?: boolean }): Promise<Looked>;
  frame(look: number, blocks: number[][]): Promise<number>;
  clear(): Promise<void>;
  workFrame(rect: ScreenRect | null): Promise<void>;
  glow(level: ScreenGlow): Promise<void>;
  paint(colors: ScreenPaint): Promise<void>;
  rest(): void;
  stop(): void;
  onLeft?: (look: number) => void;
  onLost?: () => void;
}

const LOOK_TIMEOUT_MS = 10_000;
const FRAME_TIMEOUT_MS = 3_000;
const MAX_LINE_CHARS = 8_000_000;

type Order<T = ScreenAsk> = T extends ScreenAsk ? Omit<T, "id"> : never;
type Child = ChildProcess<"pipe", "pipe", "ignore">;

export class ScreenHelper implements Eyes {
  onLeft?: (look: number) => void;
  onLost?: () => void;
  private stopped = false;
  private child: Child | undefined;
  private nextId = 1;
  private glowing: ScreenGlow = "off";
  private colors: ScreenPaint | undefined;
  private readonly waiting = new Map<number, (answer: ScreenAnswer | undefined) => void>();

  constructor(private readonly command: readonly string[]) {}

  async look({ ahead = false, engine = false }: { ahead?: boolean; engine?: boolean } = {}): Promise<Looked> {
    const answer = await this.ask({ do: "look", ahead, engine }, LOOK_TIMEOUT_MS);
    if (answer?.ok && "nodes" in answer) return { ok: true, seen: answer };
    const error = answer && !answer.ok ? answer.error : "helper_failed";
    if (error === "closed" || (engine && error === "no_window")) return { ok: false, error };
    this.kill();
    if (this.glowing !== "off") background(this.glow(this.glowing), "screen");
    return { ok: false, error };
  }

  async frame(look: number, blocks: number[][]): Promise<number> {
    const answer = this.child ? await this.ask({ do: "frame", look, blocks }, FRAME_TIMEOUT_MS) : undefined;
    return answer?.ok && "shown" in answer ? answer.shown : 0;
  }

  async clear(): Promise<void> {
    if (this.child) await this.ask({ do: "clear" }, FRAME_TIMEOUT_MS);
  }

  async workFrame(rect: ScreenRect | null): Promise<void> {
    if (this.child) await this.ask({ do: "work_frame", rect }, FRAME_TIMEOUT_MS);
  }

  async glow(level: ScreenGlow): Promise<void> {
    this.glowing = level;
    if (this.child || level !== "off") await this.ask({ do: "glow", glow: level }, FRAME_TIMEOUT_MS);
  }

  async paint(colors: ScreenPaint): Promise<void> {
    this.colors = colors;
    if (this.child) await this.ask({ do: "paint", ...colors }, FRAME_TIMEOUT_MS);
  }

  rest(): void {
    if (this.glowing === "off") this.kill();
  }

  stop(): void {
    this.stopped = true;
    this.kill();
  }

  private kill(): void {
    this.child?.kill();
    this.gone(this.child);
  }

  private ask(order: Order, timeoutMs: number): Promise<ScreenAnswer | undefined> {
    if (this.stopped) return Promise.resolve(undefined);
    const id = this.nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.settle(id, undefined), timeoutMs);
      this.waiting.set(id, (answer) => {
        clearTimeout(timer);
        resolve(answer);
      });
      try {
        if (!this.child) {
          this.child = this.start();
          if (this.colors) this.send({ do: "paint", ...this.colors, id: this.nextId++ });
        }
        this.send({ ...order, id });
      } catch (err) {
        console.error("[screen] the helper cannot be reached:", err instanceof Error ? err.name : "error");
        this.kill();
        this.settle(id, undefined);
      }
    });
  }

  private send(ask: ScreenAsk): void {
    if (!this.child) return;
    const { stdin } = this.child;
    background(Promise.all([stdin.write(`${JSON.stringify(ask)}\n`), stdin.flush()]), "screen");
  }

  private settle(id: number, answer: ScreenAnswer | undefined): void {
    const done = this.waiting.get(id);
    this.waiting.delete(id);
    done?.(answer);
  }

  private start(): Child {
    const child = startProcess([...this.command], { stdin: "pipe", stdout: "pipe", stderr: "ignore" });
    background(this.read(child), "screen");
    return child;
  }

  private async read(child: Child): Promise<void> {
    const feed = lineSplitter((line) => this.heard(line), { maxPending: MAX_LINE_CHARS });
    const decoder = new TextDecoder();
    for await (const chunk of child.stdout) feed(decoder.decode(chunk, { stream: true }));
    await child.exited;
    if (this.child === child) {
      this.glowing = "off";
      this.onLost?.();
    }
    this.gone(child);
  }

  private heard(line: string): void {
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      raw = undefined;
    }
    const left = ScreenLeft.safeParse(raw);
    if (left.success) return this.onLeft?.(left.data.left);
    const answer = ScreenAnswer.safeParse(raw);
    if (answer.success) this.settle(answer.data.id, answer.data);
    else console.error("[screen] the helper sent a line that does not match the contract");
  }

  private gone(child: Child | undefined): void {
    if (child === undefined || this.child !== child) return;
    this.child = undefined;
    for (const id of [...this.waiting.keys()]) this.settle(id, undefined);
  }
}
