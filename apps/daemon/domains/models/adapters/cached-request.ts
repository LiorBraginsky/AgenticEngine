import type { ModelMessage as AiMessage, SystemModelMessage } from "ai";
import type { ModelRequest } from "../types.js";
import type { ProviderOptions } from "./ai-sdk-client.js";

export interface CachedRequest {
  instructions: string | SystemModelMessage[];
  messages: AiMessage[];
  allowSystemInMessages?: true;
}

export function cachedRequest(req: ModelRequest, messages: AiMessage[], cache: ProviderOptions, notesAfterMessages: boolean): CachedRequest {
  if (!req.cacheSystem) return { instructions: req.system, messages: req.cacheMessages ? marked(messages, [messages.length - 1], cache) : messages };
  const fixed = req.system.slice(0, req.fixedSystemChars);
  const lasting = req.system.slice(fixed.length, Math.max(fixed.length, req.lastingSystemChars ?? 0));
  const changing = req.system.slice(fixed.length + lasting.length);
  const instructions: SystemModelMessage[] = [{ role: "system", content: fixed, providerOptions: cache as never }];
  if (lasting !== "") instructions.push({ role: "system", content: lasting.trimStart(), providerOptions: cache as never });
  const asked = messages.findLastIndex((m) => m.role === "user");
  if (changing !== "" && req.cacheMessages && notesAfterMessages && asked >= 0) {
    const cached = marked(messages, [asked, messages.length - 1], cache);
    return {
      instructions,
      messages: [...cached.slice(0, asked + 1), { role: "system", content: changing.trimStart() }, ...cached.slice(asked + 1)],
      allowSystemInMessages: true,
    };
  }
  if (changing !== "") instructions.push({ role: "system", content: changing });
  return { instructions, messages: req.cacheMessages ? marked(messages, [messages.length - 1], cache) : messages };
}

function marked(messages: AiMessage[], at: number[], cache: ProviderOptions): AiMessage[] {
  return messages.map((m, i) => (at.includes(i) ? { ...m, providerOptions: cache as never } : m));
}
