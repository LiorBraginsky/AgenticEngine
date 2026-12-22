export interface LineSplitOptions {
  maxPending?: number;
  capCheck?: "before-split" | "after-split";
}

export function lineSplitter(onLine: (line: string) => void, opts: LineSplitOptions = {}): (chunk: string) => void {
  const max = opts.maxPending;
  const before = opts.capCheck === "before-split";
  let buf = "";
  return (chunk) => {
    buf += chunk;
    if (max !== undefined && before && buf.length > max) buf = "";
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) onLine(line);
    }
    if (max !== undefined && !before && buf.length > max) buf = "";
  };
}

export function serveStdioLines(onLine: (line: string) => void, opts: LineSplitOptions & { beforeExit?: () => void } = {}): void {
  const feed = lineSplitter(onLine, opts);
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => feed(chunk));
  process.stdin.on("end", () => {
    opts.beforeExit?.();
    process.exit(0);
  });
}

export function writeStdout(text: string): boolean {
  return process.stdout.write(text);
}
