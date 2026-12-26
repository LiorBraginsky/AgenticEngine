const BREAK = "\u2028 \u2028";
const ENDS_LINE = /[\n\v\f\r\u0085\u2028\u2029]/u;

export const withLineBreaks = (shown: string): string => shown.replace(/\u2028 ?\u2028| ?\u2028 ?/gu, "\n");

export const asShown = (text: string): string => withLineBreaks(text).replace(/ ?(?:\r\n|[\n\v\f\r\u0085\u2029])/gu, BREAK);

function insertAsOneStep(input: HTMLInputElement, text: string): void {
  const { selectionStart: from, selectionEnd: to } = input;
  input.setSelectionRange(0, 0);
  input.setSelectionRange(from, to);
  document.execCommand("insertText", false, text);
  const after = input.selectionEnd;
  const seen = after === input.value.length ? input.scrollWidth : input.scrollLeft;
  input.setSelectionRange(0, 0);
  input.setSelectionRange(after, after);
  input.scrollLeft = seen;
}

export function keepPastedLines(input: HTMLInputElement): void {
  let dropped: string | undefined;
  const linesIn = (from: DataTransfer | null): string | undefined => {
    const text = from?.getData("text/plain") ?? "";
    return ENDS_LINE.test(text.trim()) ? asShown(text) : undefined;
  };
  const selected = (): string => input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0);
  const copy = (e: ClipboardEvent): boolean => {
    if (!selected().includes("\u2028")) return false;
    e.preventDefault();
    e.clipboardData?.setData("text/plain", withLineBreaks(selected()));
    return true;
  };
  input.addEventListener("paste", (e) => {
    const text = linesIn(e.clipboardData);
    if (text === undefined) return;
    e.preventDefault();
    insertAsOneStep(input, text);
  });
  input.addEventListener("drop", (e) => { dropped = linesIn(e.dataTransfer); });
  input.addEventListener("input", (e) => {
    const text = dropped;
    dropped = undefined;
    if (text !== undefined && e instanceof InputEvent && e.inputType === "insertFromDrop" && document.activeElement === input) insertAsOneStep(input, text);
  });
  input.addEventListener("copy", copy);
  input.addEventListener("cut", (e) => { if (copy(e)) document.execCommand("delete"); });
}
