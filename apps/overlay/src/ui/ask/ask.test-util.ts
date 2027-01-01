export const asked = (): string | undefined => document.querySelector("dialog[open]")?.querySelector(".ds-ask-text")?.textContent;

export function answer(name: "Cancel" | "Delete"): void {
  const press = [...document.querySelectorAll<HTMLButtonElement>("dialog[open] button")].find((b) => b.textContent === name);
  if (press === undefined) throw new Error(`nothing asks with ${name}`);
  press.click();
}
