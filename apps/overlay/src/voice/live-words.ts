const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });

const NEW_WORD_STEP_MS = 40;
const NEW_WORD_MAX_WAIT_MS = 320;
const SLIDE_MS = 240;

export interface LiveWords {
  set(text: string, draft?: number): void;
}

export function createLiveWords(el: HTMLElement): LiveWords {
  let shownDraft = 0;
  return {
    set(text, draft = 0) {
      if (text === el.textContent && draft === shownDraft) return;
      shownDraft = draft;
      const height = el.offsetHeight;
      const old = [...el.children] as HTMLElement[];
      const words = splitWords(text);
      const kept = matchWords(old.map((n) => key(n.textContent ?? "")), words.map(key));
      let end = 0;
      let fresh = 0;
      const next = words.map((word, i) => {
        end += word.length;
        const from = kept[i];
        const span = from === undefined ? document.createElement("span") : old[from]!;
        if (span.textContent !== word) span.textContent = word;
        span.className = "lw";
        if (from === undefined) {
          span.classList.add("lw-new");
          span.style.animationDelay = `${Math.min(fresh++ * NEW_WORD_STEP_MS, NEW_WORD_MAX_WAIT_MS)}ms`;
        }
        if (end > text.length - draft) span.classList.add("lw-draft");
        return span;
      });
      if (old.length === 0) el.textContent = "";
      const stays = new Set(next);
      for (const span of old) if (!stays.has(span)) span.remove();
      let at = el.firstElementChild;
      for (const span of next) {
        if (span === at) at = at.nextElementSibling;
        else el.insertBefore(span, at);
      }
      if (height > 0) slideUp(el, el.offsetHeight - height);
    },
  };
}

function splitWords(text: string): string[] {
  const words: string[] = [];
  let lead = "";
  for (const { segment, isWordLike } of segmenter.segment(text)) {
    if (isWordLike) {
      words.push(lead + segment);
      lead = "";
    } else if (words.length === 0) lead += segment;
    else words[words.length - 1] += segment;
  }
  if (lead !== "") words.push(lead);
  return words;
}

function key(word: string): string {
  return word.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, "");
}

function matchWords(old: readonly string[], next: readonly string[]): (number | undefined)[] {
  const best = Array.from({ length: old.length + 1 }, () => new Array<number>(next.length + 1).fill(0));
  for (let i = old.length - 1; i >= 0; i--) {
    for (let j = next.length - 1; j >= 0; j--) {
      best[i]![j] = old[i] === next[j] ? best[i + 1]![j + 1]! + 1 : Math.max(best[i + 1]![j]!, best[i]![j + 1]!);
    }
  }
  let i = 0;
  return next.map((word, j) => {
    while (i < old.length && old[i] !== word && best[i + 1]![j]! >= best[i]![j + 1]!) i++;
    return i < old.length && old[i] === word ? i++ : undefined;
  });
}

function slideUp(el: HTMLElement, by: number): void {
  if (by <= 0 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  el.animate([{ transform: `translateY(${by}px)` }, { transform: "none" }], { duration: SLIDE_MS, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
}
