export type CommandId = "ask" | "claude" | "rituals" | "settings" | "memory" | "tasks" | "model" | "hide";

export interface Command {
  readonly id: CommandId;
  readonly title: string;
  readonly subtitle?: string;
  readonly shortcut?: string;
  readonly keywords?: readonly string[];
}

export interface CommandContext {
  readonly query: string;
  readonly talkingToClaudeCode?: boolean;
  readonly tasks?: boolean;
}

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
  if (ctx.talkingToClaudeCode) {
    list.push({ id: "claude", title: "Talk to Engine again", subtitle: "Voice goes back to Engine", keywords: ["claude", "code", "voice", "engine"] });
  }
  if (ctx.tasks) list.push({ id: "tasks", title: "Tasks", subtitle: "What Engine does in the background", keywords: ["background", "jobs"] });
  list.push(
    { id: "rituals", title: "Rituals & commitments", subtitle: "What you promised, drafts, your rituals", keywords: ["todo", "tasks", "promises", "drafts", "routine", "ritual"] },
    { id: "settings", title: "Settings", subtitle: "Models, voice, connectors", shortcut: "⌘,", keywords: ["preferences", "keys", "provider", "connectors", "mcp"] },
    { id: "memory", title: "Memory", subtitle: "See, edit or forget what I remember", keywords: ["remember", "forget", "facts"] },
    { id: "hide", title: "Hide Engine", shortcut: "esc", keywords: ["close", "dismiss"] },
  );
  return list;
}

const SWITCH_MODEL: Command = { id: "model", title: "Switch model", subtitle: "Talk with another of your models", keywords: ["llm", "ai", "change model"] };

export const CONVERSATION_TITLE = "To conversation";

export function visibleCommands(ctx: CommandContext): Command[] {
  const q = ctx.query.trim();
  const ask: Command = {
    id: "ask",
    title: q === "" ? CONVERSATION_TITLE : q,
    subtitle: q === "" ? "Type a question, or press ↵ to open it" : "Ask Engine",
    shortcut: "↵",
  };
  if (q === "") return [ask, ...baseCommands(ctx)];
  const scored = [...baseCommands(ctx), SWITCH_MODEL]
    .map((c) => {
      const words = [c.title, ...(c.keywords ?? [])];
      return { c, s: Math.max(...words.map((w) => matchScore(w, q))) };
    })
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .map((x) => x.c);
  return [ask, ...scored];
}
