import { hasOpenList } from "../ui/index.js";
import { onScreen } from "./reveal.js";

const TYPED = "textarea, input:not([type=radio], [type=checkbox], [type=range])";

const holdsUnsavedText = (field: HTMLInputElement | HTMLTextAreaElement): boolean =>
  field.type !== "search" && field.value !== field.defaultValue && onScreen(field);

function focusedField(page: HTMLElement): HTMLInputElement | HTMLTextAreaElement | null {
  const focused = document.activeElement;
  return focused !== null && page.contains(focused) && focused.matches(TYPED) ? (focused as HTMLInputElement | HTMLTextAreaElement) : null;
}

export function isTyping(page: HTMLElement): boolean {
  const field = focusedField(page);
  return field !== null && holdsUnsavedText(field);
}

export function watchBusy(page: HTMLElement, isSaving: () => boolean): () => boolean {
  let isPressed = false;
  const lifted = (): void => { isPressed = false; };
  page.addEventListener("pointerdown", () => { isPressed = true; }, true);
  for (const type of ["pointerup", "pointercancel", "blur"]) window.addEventListener(type, lifted, true);

  return () => isPressed || isSaving() || hasOpenList(page)
    || focusedField(page) !== null
    || [...page.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(TYPED)].some(holdsUnsavedText)
    || [...document.querySelectorAll("[data-question]")].some(onScreen);
}
