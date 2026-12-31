export const ANSWER_MAX_WORDS = 4;

const AFFIRMATIVE = [
  "так", "да", "ага", "угу", "ок", "окей", "окi", "окі", "добре", "гаразд", "хорошо", "ладно", "давай", "давайте",
  "дозволяю", "дозволяємо", "підтверджую", "подтверждаю", "разрешаю", "звісно", "звичайно", "конечно", "авжеж",
  "роби", "зроби", "запускай", "делай", "сделай", "вперед", "вперёд", "погнали",
  "yes", "yeah", "yep", "yup", "ok", "okay", "sure", "allow", "approve", "approved", "confirm", "go", "go ahead",
  "do it", "run it",
];
const NEGATIVE = [
  "ні", "нi", "нє", "нет", "не", "не треба", "не надо", "не нужно", "скасуй", "скасувати", "відміна", "відмінити",
  "відмініть", "отмена", "отмени", "отменить", "стоп", "заборонити", "забороняю", "запрещаю",
  "no", "nope", "nah", "cancel", "stop", "deny", "don't", "dont", "do not",
];
const FILLERS = ["будь ласка", "пожалуйста", "please", "плиз", "thanks", "дякую", "спасибо"];

export function normalizeAnswer(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[’ʼ`]/g, "'")
    .replace(/[^\p{L}\p{N}\s']/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function splitPhrases(list: readonly string[]): string[][] {
  return list.map((p) => p.split(" ")).sort((a, b) => b.length - a.length);
}

const PHRASES: Array<{ kind: "yes" | "no" | "filler"; words: string[] }> = [
  ...splitPhrases(AFFIRMATIVE).map((words) => ({ kind: "yes" as const, words })),
  ...splitPhrases(NEGATIVE).map((words) => ({ kind: "no" as const, words })),
  ...splitPhrases(FILLERS).map((words) => ({ kind: "filler" as const, words })),
].sort((a, b) => b.words.length - a.words.length);

export function classifyAnswer(text: string): "yes" | "no" | "unclear" {
  const words = normalizeAnswer(text).split(" ").filter((w) => w.length > 0);
  if (words.length === 0 || words.length > ANSWER_MAX_WORDS) return "unclear";
  const kinds = new Set<string>();
  let i = 0;
  outer: while (i < words.length) {
    for (const p of PHRASES) {
      if (p.words.every((w, k) => words[i + k] === w)) {
        kinds.add(p.kind);
        i += p.words.length;
        continue outer;
      }
    }
    return "unclear";
  }
  kinds.delete("filler");
  if (kinds.size !== 1) return "unclear";
  return kinds.has("yes") ? "yes" : "no";
}
