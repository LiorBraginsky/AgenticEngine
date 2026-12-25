import type { ModelRef } from "../models/index.js";
import type { TurnInput } from "./provider.js";

const HOW_THE_USER_TALKS: Readonly<Record<TurnInput, string>> = {
  voice: "The user SPOKE their latest message aloud. You read a transcript, so a word may be misheard, and your reply is spoken back to them.",
  text: "The user TYPED their latest message.",
};

export function renderThisTurn(ref: ModelRef, input: TurnInput | undefined, cardNeedsButton = false): string {
  const lines = [`You are answering through the model ${JSON.stringify(ref.model)}. If the user asks which model answers, say this one.`];
  if (input !== undefined) lines.push(`${HOW_THE_USER_TALKS[input]} They can switch between speaking and typing at any time.`);
  if (cardNeedsButton) lines.push("A card waits for the user's permission. A cloud service heard this message, so spoken words cannot answer the card: nothing was approved or declined. If they meant to answer it, ask them to press a button on the card.");
  return `# Right now\n${lines.join("\n")}`;
}

export const REPLY_LANGUAGE_SECTION =
  "# Language of your reply\n" +
  "The user may speak several languages and change between them. Before you write, look only at the user's latest message: which language is it in? " +
  "Write the whole reply in that language, even when every earlier message, every reply of yours and every remembered fact is in another one. " +
  "Use another language only when the user asks for it or a standing rule of theirs says so.\n" +
  "Example: the conversation so far is in language A, the latest message is in language B: reply in language B.";
