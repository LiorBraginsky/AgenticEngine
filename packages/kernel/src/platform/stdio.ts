/**
 * The door to this process's standard streams for newline-delimited servers that a parent
 * process starts over stdio: stdin read as UTF-8 and split into lines, stdout written as is.
 */

export interface LineSplitOptions {
  /** Unfinished text longer than this many characters is dropped. Left out: no cap. */
  maxPending?: number;
  /**
   * When the cap is checked: "before-split" checks the whole buffer as soon as a chunk is added
   * (complete lines in it are dropped too); "after-split" checks only what is left after the
   * complete lines were handed out. Default "after-split".
   */
  capCheck?: "before-split" | "after-split";
}

/**
 * A feeder for text chunks: each complete line ("\n"-terminated), trimmed, goes to `onLine`
 * unless it is empty, in order, as soon as its chunk arrives. A line given to `onLine` is
 * already out of the buffer, so a throwing `onLine` loses that line only; the lines after it
 * stay buffered for the next chunk.
 */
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

/**
 * Reads stdin as UTF-8 (a character split across chunks is joined), hands its lines to `onLine`
 * as `lineSplitter` does, and when stdin ends runs `beforeExit` and exits the process with code 0.
 */
export function serveStdioLines(onLine: (line: string) => void, opts: LineSplitOptions & { beforeExit?: () => void } = {}): void {
  const feed = lineSplitter(onLine, opts);
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => feed(chunk));
  process.stdin.on("end", () => {
    opts.beforeExit?.();
    process.exit(0);
  });
}

/** Writes `text` to stdout as is. false: it was queued (the stream's own backpressure signal). */
export function writeStdout(text: string): boolean {
  return process.stdout.write(text);
}
