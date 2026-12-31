import { hasOpenList } from "../ui/index.js";
import { onScreen } from "./reveal.js";

const TYPED = "textarea, input:not([type=radio], [type=checkbox], [type=range])";

const holdsUnsavedText = (field: HTMLInputElement | HTMLTextAreaElement): boolean =>
  field.type !== "search" && field.value !== field.defaultValue && onScreen(field);

export function watchBusy(page: HTMLElement, isSaving: () => boolean): () => boolean {
  let isPressed = false;
  const lifted = (): void => { isPressed = false; };
  page.addEventListener("pointerdown", () => { isPressed = true; }, true);
  for (const type of ["pointerup", "pointercancel", "blur"]) window.addEventListener(type, lifted, true);

  return () => {
    const focused = document.activeElement;
    return isPressed || isSaving() || hasOpenList(page)
      || (focused !== null && page.contains(focused) && focused.matches(TYPED))
      || [...page.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(TYPED)].some(holdsUnsavedText)
      || [...page.querySelectorAll("[data-question]")].some(onScreen);
  };
}
