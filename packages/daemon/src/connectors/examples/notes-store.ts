/**
 * The Engine examples' notes, kept in one small JSON file so they survive restarts:
 * `<dataDir>/examples/notes.json` (file 0600, directory 0700), written atomically (temp file +
 * rename). The file is parsed with zod on every read; a file that does not parse is moved aside
 * (`.bad-<ts>`) and the store starts empty. Bounded: at most MAX_NOTES notes of MAX_NOTE_CHARS.
 *
 * The example server is a stdio child that gets only PATH, HOME, TMPDIR and LANG (manager.ts),
 * so the path is injected: tests pass a temp file, production resolves it with `defaultNotesPath`.
 * The child does NOT receive AGENTIC_DATA_DIR, so in practice that is $HOME/.agentic-engine even
 * when the daemon runs on a custom data dir (logged in overnight-decisions-2026-12-10-connectors.md).
 * Everything is synchronous, so the one server process never interleaves two writes.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";

export const MAX_NOTES = 500;
export const MAX_NOTE_CHARS = 2000;
export const MAX_NOTE_TITLE = 120;

export const Note = z.object({
  id: z.string().uuid(),
  title: z.string().max(MAX_NOTE_TITLE).optional(),
  text: z.string().min(1).max(MAX_NOTE_CHARS),
  created_at: z.string().datetime(),
});
export type Note = z.infer<typeof Note>;

const NotesFile = z.object({ version: z.literal(1), notes: z.array(Note).max(MAX_NOTES) });

/** `<dataDir>/examples/notes.json`, dataDir resolved like the daemon's resolveDataDir. */
export function defaultNotesPath(env: Record<string, string | undefined> = process.env): string {
  const dataDir = env["AGENTIC_DATA_DIR"] || join(env["HOME"] || ".", ".agentic-engine");
  return join(dataDir, "examples", "notes.json");
}

export class NotesFullError extends Error {}

export class NotesStore {
  constructor(private readonly path: string) {}

  /** All notes, oldest first. Reads the file each time (it is small and bounded). */
  list(): Note[] {
    if (!existsSync(this.path)) return [];
    // An I/O error (permissions, too many open files) throws, so the tool call fails, and the
    // file is left alone; only content that does not parse is moved aside. Gone meanwhile: empty.
    let raw: string;
    try {
      raw = readFileSync(this.path, "utf8");
    } catch (err: unknown) {
      if (typeof err === "object" && err !== null && (err as { code?: unknown }).code === "ENOENT") return [];
      throw err;
    }
    try {
      const parsed = NotesFile.safeParse(JSON.parse(raw));
      if (parsed.success) return parsed.data.notes;
    } catch {
      // not JSON: fall through to quarantine
    }
    const bad = `${this.path}.bad-${Date.now()}`;
    try {
      renameSync(this.path, bad);
    } catch (err: unknown) {
      console.error("[engine-examples] could not move a bad notes.json aside:", err instanceof Error ? err.message : String(err));
    }
    console.error(`[engine-examples] notes.json failed to parse; moved to ${bad}; starting with no notes`);
    return [];
  }

  /** Adds a note; throws NotesFullError at MAX_NOTES. Text/title must already be validated. */
  add(input: { text: string; title?: string }, now: Date = new Date()): Note {
    const notes = this.list();
    if (notes.length >= MAX_NOTES) throw new NotesFullError(`There are already ${MAX_NOTES} notes, the most this example keeps. Delete some first.`);
    const note: Note = Note.parse({
      id: crypto.randomUUID(),
      ...(input.title ? { title: input.title } : {}),
      text: input.text,
      created_at: now.toISOString(),
    });
    this.save([...notes, note]);
    return note;
  }

  /** Deletes a note by id; false when there is no such note. */
  delete(id: string): boolean {
    const notes = this.list();
    const kept = notes.filter((n) => n.id !== id);
    if (kept.length === notes.length) return false;
    this.save(kept);
    return true;
  }

  private save(notes: Note[]): void {
    const dir = dirname(this.path);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    const tmp = `${this.path}.tmp-${process.pid}-${crypto.randomUUID()}`;
    writeFileSync(tmp, JSON.stringify({ version: 1, notes }, null, 2), { mode: 0o600 });
    chmodSync(tmp, 0o600); // the mode option applies only on create; umask cannot widen it
    renameSync(tmp, this.path);
  }
}
