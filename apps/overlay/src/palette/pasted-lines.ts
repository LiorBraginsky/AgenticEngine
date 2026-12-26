const BREAK = " \u2028";

export const withLineBreaks = (shown: string): string => shown.replace(/ ?\u2028/gu, "\n");

export function keepPastedLines(input: HTMLInputElement): void {
  const insert = (e: Event, from: DataTransfer | null): void => {
    const text = (from?.getData("text/plain") ?? "").trim().replace(/ ?(?:\r\n?|[\n\u2028\u2029])/gu, BREAK);
    if (!text.includes(BREAK)) return;
    e.preventDefault();
    input.focus();
    document.execCommand("insertText", false, text);
  };
  input.addEventListener("paste", (e) => insert(e, e.clipboardData));
  input.addEventListener("drop", (e) => insert(e, e.dataTransfer));
}
