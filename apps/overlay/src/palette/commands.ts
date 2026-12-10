/**
 * Command list for the palette (Raycast-style root view). DOM-free.
 * Typing filters commands with a forgiving subsequence match; "Ask Engine" is always first
 * so Enter on any text asks the Engine.
 */

export type CommandId = "ask" | "continue" | "new" | "claude" | "rituals" | "settings" | "memory" | "hide";

export interface Command {
  readonly id: CommandId;
  readonly title: string;
  readonly subtitle?: string;
  /** Shortcut hint shown on the right, e.g. "⌘N". */
  readonly shortcut?: string;
  /** Extra words that match while filtering. */
  readonly keywords?: readonly string[];
}

export interface CommandContext {
  readonly query: string;
  readonly hasConversation: boolean;
  /** Spoken turns go to Claude Code (spec claude-code-voice-bridge). Absent: treated as false. */
  readonly talkingToClaudeCode?: boolean;
}

/**
 * Score how well `query` matches `text` (higher is better), or -1 for no match.
 * Every query character must appear in order; word starts and contiguous runs score more.
 */
export function matchScore(text: string, query: string): number {
  const t = text.toLowerCase();
  const q = query.toLowerCase().replace(/\s+/g, "");
  if (q === "") return 0;
  let score = 0;
  let ti = 0;
  let prev = -2;
  for (const ch of q) {
    const found = t.indexOf(ch, ti);
    if (found === -1) return -1;
    const wordStart = found === 0 || t[found - 1] === " ";
    score += 1 + (found === prev + 1 ? 2 : 0) + (wordStart ? 3 : 0);
    prev = found;
    ti = found + 1;
  }
  return score;
}

function baseCommands(ctx: CommandContext): Command[] {
  const list: Command[] = [];
  if (ctx.hasConversation) {
    list.push({ id: "continue", title: "Continue conversation", subtitle: "Back to the current chat", keywords: ["chat", "resume"] });
  }
  // Claude Code is a tool of Engine now ("ask Claude to …" by voice); there is no command to switch
  // the voice to it. Only a voice still switched by an earlier build or a dev channel gets a way back.
  if (ctx.talkingToClaudeCode) {
    list.push({ id: "claude", title: "Talk to Engine again", subtitle: "Voice goes back to Engine", keywords: ["claude", "code", "voice", "engine"] });
  }
  list.push(
    { id: "new", title: "New conversation", subtitle: "Start fresh", shortcut: "⌘N", keywords: ["chat", "reset", "clear"] },
    { id: "rituals", title: "Rituals & commitments", subtitle: "What you promised, drafts, your rituals", keywords: ["todo", "tasks", "promises", "drafts", "routine", "ritual"] },
    { id: "settings", title: "Settings", subtitle: "Models, voice, connectors", shortcut: "⌘,", keywords: ["preferences", "keys", "provider", "connectors", "mcp"] },
    { id: "memory", title: "Memory", subtitle: "See, edit or forget what I remember", keywords: ["remember", "forget", "facts"] },
    { id: "hide", title: "Hide Engine", shortcut: "esc", keywords: ["close", "dismiss"] },
  );
  return list;
}

/** The root list for a query: Ask first, then matching commands, best match first. */
export function visibleCommands(ctx: CommandContext): Command[] {
  const q = ctx.query.trim();
  const ask: Command = {
    id: "ask",
    title: q === "" ? "Ask Engine" : q,
    subtitle: q === "" ? "Type a question, then press ↵" : "Ask Engine",
    shortcut: "↵",
  };
  if (q === "") return [ask, ...baseCommands(ctx)];
  const scored = baseCommands(ctx)
    .map((c) => {
      const words = [c.title, ...(c.keywords ?? [])];
      return { c, s: Math.max(...words.map((w) => matchScore(w, q))) };
    })
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .map((x) => x.c);
  return [ask, ...scored];
}
