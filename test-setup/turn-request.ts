interface AskedModel {
  readonly messages: readonly { readonly role: string; readonly content?: unknown }[];
}

export function requestOfTurn<T extends AskedModel>(requests: readonly T[], said: string): T {
  const lastUserText = (r: T): unknown => r.messages.findLast((m) => m.role === "user")?.content;
  const found = requests.find((r) => lastUserText(r) === said);
  if (!found) throw new Error(`the model was never asked "${said}"; it was asked: ${JSON.stringify(requests.map(lastUserText))}`);
  return found;
}
