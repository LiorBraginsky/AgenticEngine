import type { Heard } from "./listening.js";
import type { PhraseVoice } from "./phrase-voice.js";
import type { Accepts } from "./short-words.js";

export type TurnRecord = {
  id: string;
  audio: Int16Array;
  endedAt: number;
  startedAt: number;
  emitted: boolean;
  retracted: boolean;
  superseded: boolean;
  replying: boolean;
  done: boolean;
  forced: boolean;
  accepts?: Accepts | undefined;
  parts: Promise<Heard>[];
  stt?: Promise<Heard>;
  voices?: readonly PhraseVoice[];
  ms?: number;
  text?: string;
};

const MAX_TURN_RECORDS = 32;

export class TurnRecords extends Map<string, TurnRecord> {
  add(rec: TurnRecord): TurnRecord {
    this.set(rec.id, rec);
    if (this.size > MAX_TURN_RECORDS) {
      const oldest = this.keys().next().value;
      if (oldest !== undefined) this.delete(oldest);
    }
    return rec;
  }

  beginReply(id: string): boolean {
    const rec = this.get(id);
    if (!rec || !rec.emitted || rec.retracted || rec.superseded || rec.done) return false;
    return (rec.replying = true);
  }

  endReply(id: string): TurnRecord | undefined {
    const rec = this.get(id);
    return rec && Object.assign(rec, { replying: false, done: true });
  }

  stillWorking(id: string, now: number): boolean {
    const rec = this.get(id);
    if (!rec || rec.done) return false;
    Object.assign(rec, { endedAt: now, replying: false });
    return true;
  }
}

export const withoutSpeech = (id: string, now: number): TurnRecord => ({
  id,
  audio: new Int16Array(0),
  endedAt: now,
  startedAt: now,
  emitted: true,
  retracted: false,
  superseded: false,
  replying: false,
  done: false,
  forced: true,
  parts: [],
});
