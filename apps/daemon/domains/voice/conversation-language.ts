import type { SpokenLang } from "@agentic/voice-wire";
import { identifyLang, ownScriptText, readableBy, wordsOf } from "./text.js";

const TURNS_KEPT = 8;
const WHOLE_PHRASE_WORDS = 3;
const PHRASES_IN_A_ROW = 2;
const ANSWERS_EARLY_MS = 1_000;

interface HeardTurn {
  id: string;
  lang: SpokenLang;
  whole: boolean;
}

export interface TurnLanguage {
  conversation: SpokenLang;
  offer: SpokenLang | undefined;
}

export class ReplyLanguages {
  private readonly said: SpokenLang[] = [];
  private quoted: SpokenLang | undefined;

  constructor(
    private readonly held: SpokenLang | undefined,
    private readonly heard: SpokenLang | undefined,
    private readonly known: readonly SpokenLang[],
  ) {}

  get lead(): SpokenLang | undefined {
    return this.wholeIn ?? this.held;
  }

  add(sentence: string, lang: SpokenLang): void {
    if (wordsOf(sentence).length === 0) return;
    const own = ownScriptText(sentence);
    const readers = [this.held, this.heard].filter((l) => l !== undefined);
    if (readers.length === 0 || readers.some((l) => readableBy(own, l))) this.said.push(lang);
    else this.quoted = lang;
  }

  private get wholeIn(): SpokenLang | undefined {
    const [lang] = this.said;
    return this.said.every((l) => l === lang) ? lang : undefined;
  }

  goesOnIn(anyLanguage: boolean): SpokenLang | undefined {
    const lang = this.wholeIn;
    if (lang === undefined) return undefined;
    return anyLanguage || lang === this.heard || this.known.includes(lang) || this.said.length > 1 ? lang : undefined;
  }

  get perhapsIn(): SpokenLang | undefined {
    return this.said.length === 0 ? this.quoted : this.wholeIn;
  }
}

interface Held {
  langs: SpokenLang[];
  change: { from: SpokenLang; to: SpokenLang; refused: number } | undefined;
}

export class ConversationLanguage {
  private state: Held = { langs: [], change: undefined };
  private settled = false;
  private turns: HeardTurn[] = [];
  private offer: { turn: string; lang: SpokenLang; heardAt: number | undefined } | undefined;
  private readonly offered = new Set<SpokenLang>();
  private before: { turn: string; state: Held } | undefined;

  get current(): SpokenLang | undefined {
    return this.state.langs[0];
  }

  get known(): readonly SpokenLang[] {
    return this.state.langs;
  }

  goOnFrom(lastReplies: readonly string[], added: readonly SpokenLang[]): void {
    const lang = languageOfReplies(lastReplies, added);
    if (lang !== undefined) this.goOnIn(lang);
  }

  goOnIn(lang: SpokenLang): void {
    if (this.settled) return;
    this.moveTo(lang);
    this.settled = true;
  }

  heard(turn: { turnId: string; lang: SpokenLang; text: string; startedAt: number }, answered = true): void {
    const { turnId: id, lang } = turn;
    if (this.offer?.heardAt !== undefined && turn.startedAt >= this.offer.heardAt - ANSWERS_EARLY_MS) this.offered.add(this.offer.lang);
    this.offer = undefined;
    this.before = { turn: id, state: this.state };
    this.turns = [...this.turns, { id, lang, whole: wordsOf(turn.text).length >= WHOLE_PHRASE_WORDS }].slice(-TURNS_KEPT);
    if (!this.settled) return this.moveTo(lang);
    this.noteOther(lang);
    this.weighChange(lang);
    if (!answered && this.goesOnIn(id) === lang) this.moveTo(lang);
  }

  retracted(id: string): void {
    this.turns = this.turns.filter((t) => t.id !== id);
    if (this.before?.turn === id) this.state = this.before.state;
  }

  reply(id: string, added: readonly SpokenLang[]): ReplyLanguages {
    return new ReplyLanguages(this.current, this.turns.find((t) => t.id === id)?.lang, [...this.known, ...added]);
  }

  ofTurn(id: string): TurnLanguage | undefined {
    const conversation = this.current;
    if (conversation === undefined) return undefined;
    const lang = this.goesOnIn(id);
    const offer = lang === undefined || lang === conversation || this.offered.has(lang) ? undefined : lang;
    if (offer !== undefined) this.offer = { turn: id, lang: offer, heardAt: undefined };
    return { conversation, offer };
  }

  replied(id: string, reply: ReplyLanguages, heardAt: number | undefined): void {
    const turn = this.turns.find((t) => t.id === id);
    const held = this.current;
    if (turn === undefined || held === undefined) return;
    this.before = undefined;
    if (this.offer?.turn === id) this.offer.heardAt = heardAt;
    const to = reply.goesOnIn(!this.settled);
    if (to !== undefined && to !== held) {
      if (turn.lang === to) this.agreeOn(to);
      else {
        this.moveTo(to);
        this.state = { ...this.state, change: { from: held, to, refused: 0 } };
      }
    } else if (reply.perhapsIn !== undefined && reply.perhapsIn !== held) {
      this.state = { ...this.state, change: { from: held, to: reply.perhapsIn, refused: 0 } };
    }
    this.settled = true;
  }

  cut(at: number): void {
    if (this.offer?.heardAt !== undefined && at < this.offer.heardAt - ANSWERS_EARLY_MS) this.offer.heardAt = undefined;
  }

  private weighChange(lang: SpokenLang): void {
    const { change } = this.state;
    if (change === undefined || !this.turns.at(-1)?.whole) return;
    if (lang === change.to) this.agreeOn(lang);
    else if (this.current === change.from) this.state = { ...this.state, change: undefined };
    else if (change.refused + 1 >= PHRASES_IN_A_ROW) this.moveTo(change.from);
    else this.state = { ...this.state, change: { ...change, refused: change.refused + 1 } };
  }

  private goesOnIn(id: string): SpokenLang | undefined {
    const last = this.turns.filter((t) => t.whole).slice(-PHRASES_IN_A_ROW);
    const newest = last.at(-1);
    return last.length === PHRASES_IN_A_ROW && newest?.id === id && last.every((t) => t.lang === newest.lang) ? newest.lang : undefined;
  }

  private agreeOn(lang: SpokenLang): void {
    this.moveTo(lang);
    this.offered.delete(lang);
  }

  private moveTo(lang: SpokenLang): void {
    this.state = { langs: [lang, ...this.known.filter((l) => l !== lang)], change: undefined };
  }

  private noteOther(lang: SpokenLang): void {
    const [first, ...rest] = this.known;
    if (first !== undefined && lang !== first) this.state = { ...this.state, langs: [first, lang, ...rest.filter((l) => l !== lang)] };
  }
}

export function languageOfReplies(newestFirst: readonly string[], added: readonly SpokenLang[]): SpokenLang | undefined {
  const count = new Map<SpokenLang, number>();
  for (const text of newestFirst) {
    if (wordsOf(ownScriptText(text)).length < WHOLE_PHRASE_WORDS) continue;
    const lang = identifyLang(text, added);
    count.set(lang, (count.get(lang) ?? 0) + 1);
  }
  return [...count].sort((a, b) => b[1] - a[1])[0]?.[0];
}
