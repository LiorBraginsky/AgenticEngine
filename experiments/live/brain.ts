import { z } from "zod";

export interface Turn {
  lang: string;
  user: string;
  engine: string;
}

export interface Language {
  code: string;
  name: string;
}

export function named(codes: readonly string[]): Language[] {
  const names = new Intl.DisplayNames(["en"], { type: "language" });
  return codes.map((code) => ({ code, name: names.of(code) ?? code }));
}

export interface Heard {
  languages: readonly Language[];
  history: readonly Turn[];
  ears: Ears;
  draft: string;
}

export type Ears = "sound" | "text" | "both";

export interface ReplyEvents {
  onHeard(text: string): void;
  onLanguage(name: string): void;
  onReply(delta: string): void;
}

const MAX_TURNS = 12;
const DROP_TURNS = 6;
const NOTHING = "-";
const FLOOR_RULES = [
  "A voice assistant is talking and the person made a short sound over it.",
  "Answer LISTEN if it is only a sound of listening or agreeing, such as mhm, uh-huh, yeah, or a cough.",
  "Answer TALK if the person wants the assistant to stop or wait, asks something, or starts to speak.",
  "One word only.",
].join("\n");

const ANSWER = "One or two short, natural sentences. Talk with the person: never repeat or translate what they said. No lists, no markdown, no emoji. You have no internet, clock, reminders or access to the computer here: say so instead of inventing. If you did not understand, ask briefly.";

export function rules(languages: readonly Language[], ears: Ears): string {
  const start = `You are Engine, a warm and quick voice assistant in a live spoken conversation. The person speaks ${languages.map((l) => l.name).join(", ")}, often with a strong accent from another of these languages, and may switch between them.`;
  if (ears === "text") {
    return [
      start,
      "You read what a speech recogniser wrote. It can spell a phrase in the wrong language or alphabet, so think how it sounds and which language the person meant.",
      `Start with the name of that language and a colon, then your spoken answer in that same language. ${ANSWER}`,
    ].join("\n");
  }
  return [
    start,
    "You hear the person's voice. Decide the language by the words, not by the accent.",
    ...(ears === "both" ? ["You also get a recogniser's transcript. Its sounds are mostly right, its language or alphabet can be wrong. Trust it when it is a sensible phrase that fits what you hear."] : []),
    "Always answer in exactly two lines.",
    `Line 1: exactly what the person said, in the language they meant and in its normal spelling and alphabet. If there are no words, write only ${NOTHING}`,
    `Line 2: the name of that language and a colon, then your spoken answer in the same language. ${ANSWER}`,
  ].join("\n");
}

const OTHER_LETTERS = "\\u0370-\\u1DFF\\u2E80-\\uFFFF";
const LATIN_LETTERS = "A-Za-z\\u00C0-\\u024F";
const isLatin = (l: Language) => new Intl.Locale(l.code).maximize().script === "Latn";

export function grammar(languages: readonly Language[], ears: Ears): string {
  const kinds = [
    { rule: "latin", of: languages.filter(isLatin) },
    { rule: "other", of: languages.filter((l) => !isLatin(l)) },
  ].filter((k) => k.of.length > 0);
  const forms = kinds.map(({ rule, of }) => {
    const reply = `(${of.map((l) => `"${l.name}: "`).join(" | ")}) ${rule}`;
    return ears === "text" ? reply : `${rule}-heard ("\\n" | " ") ${reply}`;
  });
  if (ears !== "text") forms.push(`"${NOTHING}"`);
  return [
    `root ::= ${forms.join(" | ")}`,
    `latin ::= [^\\n${OTHER_LETTERS}]+`,
    `other ::= [^\\n${LATIN_LETTERS}${OTHER_LETTERS}]* [${OTHER_LETTERS}] [^\\n]*`,
    `latin-heard ::= [^\\n:${OTHER_LETTERS}]+`,
    `other-heard ::= [^\\n:${OTHER_LETTERS}]* [${OTHER_LETTERS}] [^\\n:]*`,
  ].join("\n");
}

export function wav(pcm: Int16Array, rate = 16_000): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(44 + pcm.length * 2);
  const v = new DataView(out.buffer);
  const tag = (at: number, s: string) => out.set(new TextEncoder().encode(s), at);
  tag(0, "RIFF");
  v.setUint32(4, 36 + pcm.length * 2, true);
  tag(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  tag(36, "data");
  v.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) v.setInt16(44 + i * 2, pcm[i] ?? 0, true);
  return out;
}

function audio(pcm: Int16Array): unknown {
  return { type: "input_audio", input_audio: { data: Buffer.from(wav(pcm)).toString("base64"), format: "wav" } };
}

export function firstTurn(turns: number): number {
  return turns <= MAX_TURNS ? 0 : Math.ceil((turns - MAX_TURNS) / DROP_TURNS) * DROP_TURNS;
}

export function messages(pcm: Int16Array, said: Heard): unknown[] {
  const { ears } = said;
  const past = said.history.slice(firstTurn(said.history.length)).flatMap((t) => {
    const reply = `${t.lang}: ${t.engine || "..."}`;
    return [
      { role: "user", content: t.user },
      { role: "assistant", content: ears === "text" ? reply : `${t.user}\n${reply}` },
    ];
  });
  const now = {
    sound: [audio(pcm)],
    text: said.draft,
    both: [{ type: "text", text: `Transcript: ${said.draft}` }, audio(pcm)],
  }[ears];
  return [{ role: "system", content: rules(said.languages, ears) }, ...past, { role: "user", content: now }];
}

export class TwoLines {
  private buf = "";
  private at: "heard" | "tag" | "reply" = "heard";
  private readonly tag: RegExp;

  constructor(
    private readonly events: ReplyEvents,
    languages: readonly Language[],
    known?: string,
  ) {
    this.tag = new RegExp(`(?:^|\\s)(${languages.map((l) => l.name).join("|")}):\\s*`);
    if (known !== undefined) this.hear(known);
  }

  push(delta: string): void {
    if (this.at === "reply") return this.events.onReply(delta);
    this.buf = (this.buf + delta).trimStart();
    const tag = this.tag.exec(this.buf);
    const nl = this.buf.indexOf("\n");
    if (this.at === "heard" && (nl >= 0 || tag)) {
      const end = Math.min(nl < 0 ? Infinity : nl, tag?.index ?? Infinity);
      this.hear(this.buf.slice(0, end));
    }
    if (!tag) return;
    this.at = "reply";
    this.events.onLanguage(tag[1] ?? "");
    const rest = this.buf.slice(tag.index + tag[0].length);
    if (rest) this.events.onReply(rest);
  }

  end(): void {
    if (this.at === "heard") this.hear(this.buf);
  }

  private hear(line: string): void {
    this.at = "tag";
    const text = line.trim();
    this.events.onHeard(text === NOTHING ? "" : text);
  }
}

const Chunk = z.object({
  choices: z.array(z.object({ delta: z.object({ content: z.string().nullish() }) })),
});

const Whole = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string().nullish() }) })),
});

export class Brain {
  constructor(
    private readonly baseUrl: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  async wantsTheFloor(pcm: Int16Array, signal: AbortSignal): Promise<boolean> {
    const res = await this.post(
      {
        messages: [
          { role: "system", content: FLOOR_RULES },
          { role: "user", content: [audio(pcm)] },
        ],
        grammar: 'root ::= "TALK" | "LISTEN"',
        temperature: 0,
        max_tokens: 4,
      },
      signal,
    );
    const reply = Whole.safeParse(await res.json());
    return !(reply.success && /listen/i.test(reply.data.choices[0]?.message.content ?? ""));
  }

  private async post(body: Record<string, unknown>, signal: AbortSignal): Promise<Response> {
    const res = await this.fetchFn(`${this.baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal,
      body: JSON.stringify({ ...body, cache_prompt: true, chat_template_kwargs: { enable_thinking: false } }),
    });
    if (!res.ok) throw new Error(`the model server answered ${res.status}`);
    return res;
  }

  async answer(pcm: Int16Array, said: Heard, events: ReplyEvents, signal: AbortSignal): Promise<void> {
    const res = await this.post({ messages: messages(pcm, said), grammar: grammar(said.languages, said.ears), stream: true, temperature: 0.1, max_tokens: 220 }, signal);
    if (!res.body) throw new Error("the model server sent no answer");
    const lines = new TwoLines(events, said.languages, said.ears === "text" ? said.draft : undefined);
    const decoder = new TextDecoder();
    let buf = "";
    for await (const part of res.body) {
      buf += decoder.decode(part, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith("data:") || line === "data: [DONE]") continue;
        const chunk = Chunk.safeParse(JSON.parse(line.slice(5)));
        const text = chunk.success ? chunk.data.choices[0]?.delta.content : undefined;
        if (text) lines.push(text);
      }
    }
    lines.end();
  }
}
