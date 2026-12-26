const JOINT_CHARS = 24;

export function putLinesBack(shown: string, pasted: string): string {
  const parts = pasted.trim().replace(/\r\n?/gu, "\n").split(/([^\S\n\u2028\u2029]*[\n\u2028\u2029]\s*)/u);
  let out = "";
  let rest = shown;
  for (let i = 0; i + 2 < parts.length; i += 2) {
    const [before, gap, after] = [parts[i]!.slice(-JOINT_CHARS), parts[i + 1]!, parts[i + 2]!.slice(0, JOINT_CHARS)];
    const joint = jointIn(rest, before, after) ?? jointIn(rest, /\S+$/u.exec(before)![0], /^\S+/u.exec(after)![0]);
    if (joint === undefined) continue;
    out += rest.slice(0, joint[0]) + gap;
    rest = rest.slice(joint[1]);
  }
  return out + rest;
}

function jointIn(text: string, before: string, after: string): [from: number, to: number] | undefined {
  for (let at = text.indexOf(before); at !== -1; at = text.indexOf(before, at + 1)) {
    const from = at + before.length;
    const to = from + /^\s*/u.exec(text.slice(from))![0].length;
    if (text.startsWith(after, to)) return [from, to];
  }
  return undefined;
}

export function rememberPastedLines(input: HTMLInputElement): (shown: string) => string {
  let pasted: string[] = [];
  const keep = (from: DataTransfer | null): void => {
    if (input.value === "") pasted = [];
    const text = from?.getData("text/plain") ?? "";
    if (/[\n\r\u2028\u2029]/u.test(text.trim())) pasted.push(text);
  };
  input.addEventListener("paste", (e) => keep(e.clipboardData));
  input.addEventListener("drop", (e) => keep(e.dataTransfer));
  return (shown) => pasted.reduce(putLinesBack, shown);
}
