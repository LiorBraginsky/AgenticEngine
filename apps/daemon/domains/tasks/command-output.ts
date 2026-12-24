const DRAIN_MS = 1_000;

export class Output {
  private head = "";
  private tail = "";
  private length = 0;

  constructor(private readonly keep: number) {}

  add(text: string): void {
    this.length += text.length;
    const room = this.keep - this.head.length;
    this.head += text.slice(0, room);
    if (text.length > room) this.tail = (this.tail + text.slice(Math.max(0, room))).slice(-this.keep);
  }

  text(): string {
    const hidden = this.length - this.head.length - this.tail.length;
    return hidden === 0 ? this.head + this.tail : `${this.head}\n[${hidden} characters in the middle were not kept]\n${this.tail}`;
  }
}

export interface Reading {
  finish: () => Promise<void>;
}

export function readInto(stream: ReadableStream<Uint8Array>, onText: (text: string) => void): Reading {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const all = (async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      onText(decoder.decode(value, { stream: true }));
    }
  })();
  const done = all.catch(() => undefined);
  return {
    finish: async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<"late">((resolve) => (timer = setTimeout(() => resolve("late"), DRAIN_MS)));
      const ended = await Promise.race([done, late]);
      clearTimeout(timer);
      if (ended === "late") await reader.cancel().catch(() => undefined);
    },
  };
}
