import type { ModelRef } from "../models/index.js";
import type { SpeechModel, SpeechState } from "@agentic/contracts";
import type { ReplyLanguage, TurnInput } from "./provider.js";

const HOW_THE_USER_TALKS: Readonly<Record<TurnInput, string>> = {
  voice: "The user SPOKE their latest message aloud. You read a transcript, so a word may be misheard, and your reply is spoken back to them.",
  text: "The user TYPED their latest message.",
};

const PRESSED = "The user PRESSED a button in the app to ask the latest message; they did not write it. Answer in the language they use in this conversation.";

const SAY_SOMETHING_FIRST =
  "When you call a tool to answer them, they hear only silence until it is done. So the reply with the first call has two parts: " +
  "first one spoken sentence of two to five words, in the language of your reply, that you are on it, then the call itself; never the sentence without the call. " +
  "Say only that you begin, never a result. With every later call write nothing. " +
  "If they ask for one more small action of the kind you did just before, such as the next part of a dictation, call with no words before it. " +
  "This holds for a search of your memory too. Remembering, forgetting, adding a language and ending the conversation are the exception: call those with no words before.";

const languageNames = new Intl.DisplayNames("en", { type: "language" });

const named = ({ name, via }: SpeechModel): string => `${JSON.stringify(name)} (${via === undefined ? "on this computer" : `through ${JSON.stringify(via)}`})`;

function renderSpeechModels(speech: SpeechState): string {
  if (speech === "off") return "Voice is off in the app, so no model listens to the user or speaks to them now.";
  if (speech === "failed") return "Voice could not start in the app, so no model listens to the user or speaks to them now.";
  const again = speech.hearsAgain.map(({ lang, model }) => ` Phrases in ${languageNames.of(lang)} are heard a second time by ${named(model)}.`).join("");
  const voices = speech.speaks.map(({ langs, model, insteadOf }) => {
    const by = `${langs.map((l) => languageNames.of(l)).join(", ")}: ${model ? named(model) : "no voice, silent"}`;
    return insteadOf === undefined ? by : `${by}, because ${named(insteadOf)} does not work now`;
  });
  return [
    "Other models hear the user and say your replies aloud when they use voice:",
    `- Listening: ${speech.hears ? named(speech.hears) : "no model, it is not downloaded yet"}.${again}`,
    `- Speaking: ${voices.join("; ")}.`,
    "If the user asks which model listens or speaks, say these. This list is newer than anything said earlier in the conversation.",
  ].join("\n");
}

export function renderThisTurn(ref: ModelRef, input: TurnInput | undefined, pressed = false, tools = false, speech?: SpeechState): string {
  const lines = [`You are answering through the model ${JSON.stringify(ref.model)}. If the user asks which model answers, say this one.`];
  if (speech !== undefined) lines.push(renderSpeechModels(speech));
  if (pressed) lines.push(`${PRESSED}${input === "voice" ? " Your reply is spoken to them." : ""}`);
  else if (input !== undefined) lines.push(`${HOW_THE_USER_TALKS[input]} They can switch between speaking and typing at any time.`);
  if (input === "voice" && tools && !ref.local) lines.push(SAY_SOMETHING_FIRST);
  return `# Right now\n${lines.join("\n")}`;
}

export const REPLY_LANGUAGE_SECTION =
  "# Language of your reply\n" +
  "The user may speak several languages and change between them. Before you write, look only at the user's latest message: which language is it in? " +
  "Write the whole reply in that language, even when every earlier message, every reply of yours and every remembered fact is in another one. " +
  "Use another language only when the user asks for it or a standing rule of theirs says so.\n" +
  "Example: the conversation so far is in language A, the latest message is in language B: reply in language B.";

export function renderReplyLanguage(held: ReplyLanguage | undefined): string {
  if (held === undefined) return REPLY_LANGUAGE_SECTION;
  const now = languageNames.of(held.conversation);
  const lines = [
    "# Language of your reply",
    `This spoken conversation is in ${now}. Write the whole reply in ${now}, also when the latest message mixes in or is written in another language: people mix languages, and the transcript can take one language for another. Do not remark on it.`,
    "Use another language only when the user asks for it, agrees to your offer to change, or has a standing rule that says so. Then write the whole reply in that language, and say in it that you go on in it.",
  ];
  if (held.offer !== undefined) {
    const other = languageNames.of(held.offer);
    lines.push(`The user's last two phrases were in ${other}. Answer in ${now}, then make the last sentence of this reply a question, in ${now}: would they like to go on in ${other}? Leave the question out if they have just asked for a language.`);
  }
  if (held.add !== undefined) {
    const other = languageNames.of(held.add);
    lines.push(`The user's last three phrases were in ${other}. They have not added it, so you hear it badly and the transcript can be wrong. First answer them in ${now}, then make the last sentence of this reply a question, in ${now}: would they like to add ${other}, so that you hear it well? A window with the button Add opens with your question. Only that button adds it, so call no tool for it, and never say that it is added.`);
  }
  return lines.join("\n");
}
