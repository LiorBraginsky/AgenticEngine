import { SAME_CANONICAL, ANCHOR } from "../../../test-setup/fixtures/rephrase-matrix.fixture.js";

export interface GoldenPositive { klass: string; seedDisplay: string; canonical: string; query: string; }
export interface GoldenNegative { klass: string; seedDisplay: string; canonical: string; query: string; }

export const DEMO3: GoldenPositive[] = [
  { klass: "demo3-restate", seedDisplay: ANCHOR.display, canonical: ANCHOR.canonical, query: "my favorite color is blue" },
  { klass: "demo3-change",  seedDisplay: ANCHOR.display, canonical: ANCHOR.canonical, query: "Тепер мій улюблений колір зелений" },
];

export const REPHRASE: GoldenPositive[] = SAME_CANONICAL.map((c) => ({
  klass: `rephrase-${c.klass}`, seedDisplay: ANCHOR.display, canonical: ANCHOR.canonical, query: c.text,
}));

export const CROSS_LANGUAGE: GoldenPositive[] = [
  { klass: "xl-ua", seedDisplay: "мій улюблений напій — кава", canonical: "favorite drink coffee", query: "I really love drinking coffee" },
  { klass: "xl-es", seedDisplay: "los fines de semana me gusta pasear en bicicleta por el parque", canonical: "enjoys cycling on weekends", query: "riding a bike outdoors is my cherished way to relax" },
  { klass: "xl-de", seedDisplay: "Jeden Samstag spiele ich mit meinem Vater eine Partie Schach", canonical: "enjoys playing chess", query: "board games are something I truly value" },
];

export const NEGATIVES: GoldenNegative[] = [
  { klass: "neg-schedule-en", seedDisplay: "the team standup is at 9am", canonical: "standup at 9am", query: "favorite color blue" },
  { klass: "neg-schedule-de", seedDisplay: "das Meeting ist um 15 Uhr",  canonical: "meeting at 3pm",  query: "favorite color blue" },
];

export const ALL_POSITIVES: GoldenPositive[] = [...DEMO3, ...REPHRASE, ...CROSS_LANGUAGE];
