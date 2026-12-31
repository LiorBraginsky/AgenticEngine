import type { SpokenLang } from "@agentic/voice-wire";
import { hasLetters, identifyLang, isWholePhrase, openingLang, ownScriptText, readableBy, wordsOf } from "./text.js";

const TURNS_KEPT = 24;
const PHRASES_IN_A_ROW = 2;
const FOREIGN_IN_A_ROW = 3;
const ANSWERS_EARLY_MS = 1_000;

interface HeardTurn {
  id: string;
  lang: SpokenLang;
  foreign: SpokenLang | undefined;
  whole: boolean;
}

interface Offer {
  turn: string;
  lang: SpokenLang;
  heardAt: number | undefined;
}

export interface TurnLanguage {
  conversation: SpokenLang;
  offer: SpokenLang | undefined;
  add?: SpokenLang;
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

  next(sentence: string, { previous, ahead, tail, known }: { previous: SpokenLang | undefined; ahead: readonly string[]; tail: boolean; known: readonly SpokenLang[] }): SpokenLang {
    const user = this.lead;
    const lang = (tail ? previous : undefined) ?? (previous ? undefined : openingLang(sentence, ahead, known)) ?? identifyLang(sentence, [hasLetters(sentence) ? user : previous, user, previous, ...known]);
    this.add(sentence, lang);
    return lang;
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
  private offer: Offer | undefined;
  private answered: { turn: string; offer: Offer } | undefined;
  private readonly offered = new Set<SpokenLang>();
  private readonly askedToAdd = new Map<SpokenLang, string>();
  private before: { turn: string; state: Held } | undefined;

  get current(): SpokenLang | undefined {
    return this.state.langs[0];
  }

  get known(): readonly SpokenLang[] {
    return this.state.langs;
  }

  get offeredToAdd(): readonly SpokenLang[] {
    return [...this.askedToAdd.keys()];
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

  heard(turn: { turnId: string; lang: SpokenLang; foreign?: SpokenLang; text: string; startedAt: number }, answered = true): void {
    const { turnId: id, lang, foreign } = turn;
    const { offer } = this;
    this.answered = offer?.heardAt !== undefined && turn.startedAt >= offer.heardAt - ANSWERS_EARLY_MS ? { turn: id, offer } : undefined;
    if (this.answered) this.offered.add(this.answered.offer.lang);
    this.offer = undefined;
    this.before = { turn: id, state: this.state };
    this.turns = [...this.turns, { id, lang, foreign, whole: isWholePhrase(turn.text) }].slice(-TURNS_KEPT);
    if (!this.settled) return this.moveTo(lang);
    this.noteOther(lang);
    this.weighChange(lang);
    if (!answered && this.goesOnIn(id) === lang) this.moveTo(lang);
  }

  retracted(id: string): SpokenLang | undefined {
    this.turns = this.turns.filter((t) => t.id !== id);
    if (this.before?.turn === id) this.state = this.before.state;
    if (this.answered?.turn === id) this.offer = this.answered.offer;
    else if (this.offer?.turn === id) this.offer = undefined;
    const unasked = [...this.askedToAdd].find(([, turn]) => turn === id)?.[0];
    if (unasked !== undefined) this.askedToAdd.delete(unasked);
    return unasked;
  }

  reply(id: string, added: readonly SpokenLang[]): ReplyLanguages {
    return new ReplyLanguages(this.current, this.turnOf(id)?.lang, [...this.known, ...added]);
  }

  ofTurn(id: string, added?: readonly SpokenLang[]): TurnLanguage | undefined {
    const conversation = this.current;
    if (conversation === undefined) return undefined;
    const add = this.inARow(id, FOREIGN_IN_A_ROW, (t) => t.foreign);
    if (add !== undefined && (this.askedToAdd.get(add) ?? id) === id && added?.includes(add) !== true) {
      this.askedToAdd.set(add, id);
      return { conversation, offer: undefined, add };
    }
    const lang = this.goesOnIn(id);
    const offer = lang === undefined || lang === conversation || added?.includes(lang) === false || this.offered.has(lang) ? undefined : lang;
    if (offer !== undefined) this.offer = { turn: id, lang: offer, heardAt: undefined };
    return { conversation, offer };
  }

  nowAdded(added: readonly SpokenLang[]): void {
    this.turns = this.turns.map((t) => (t.foreign !== undefined && added.includes(t.foreign) ? { ...t, foreign: undefined } : t));
    for (const lang of added) this.askedToAdd.delete(lang);
  }

  replied(id: string, reply: ReplyLanguages, heardAt: number | undefined): void {
    if (this.offer?.turn === id) this.offer.heardAt = heardAt;
    const turn = this.turnOf(id);
    const held = this.current;
    if (turn === undefined || held === undefined) return;
    this.before = undefined;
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

  private turnOf(id: string): HeardTurn | undefined {
    return this.turns.find((t) => t.id === id);
  }

  private goesOnIn(id: string): SpokenLang | undefined {
    return this.inARow(id, PHRASES_IN_A_ROW, (t) => t.foreign ?? t.lang);
  }

  private inARow(id: string, count: number, langOf: (t: HeardTurn) => SpokenLang | undefined): SpokenLang | undefined {
    const last = this.turns.filter((t) => t.whole).slice(-count);
    const newest = last.at(-1);
    if (last.length < count || newest?.id !== id) return undefined;
    const lang = langOf(newest);
    return last.every((t) => langOf(t) === lang) ? lang : undefined;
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
    if (!isWholePhrase(ownScriptText(text))) continue;
    const lang = identifyLang(text, added);
    count.set(lang, (count.get(lang) ?? 0) + 1);
  }
  return [...count].sort((a, b) => b[1] - a[1])[0]?.[0];
}
