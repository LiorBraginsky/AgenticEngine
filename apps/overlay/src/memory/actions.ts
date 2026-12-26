import { freeText } from "../ui/ds.js";

const RELEASE_LABEL = "Release the reference? (the agent forgets this — your conversation stays)";
const FORGET_LABEL = "Forget fact";

export interface ConfirmLabels {
  readonly ask: string;
  readonly confirm: string;
  readonly working: string;
}
const FORGET: ConfirmLabels = { ask: FORGET_LABEL, confirm: RELEASE_LABEL, working: "Releasing…" };
const NOT_SAVED = "Engine did not save this. Change the text and try again.";

export function disarmForget(btn: HTMLButtonElement): void {
  if (btn.disabled) return;
  delete btn.dataset.armed;
  btn.classList.remove("armed");
  btn.textContent = btn.dataset.ask ?? FORGET_LABEL;
}

export function buildForgetControl(onConfirm: () => void, labels: ConfirmLabels = FORGET): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "act-btn act-forget";
  btn.textContent = labels.ask;
  btn.dataset.ask = labels.ask;
  btn.addEventListener("click", () => {
    if (btn.dataset.armed !== "1") {
      btn.dataset.armed = "1";
      btn.classList.add("armed");
      btn.textContent = labels.confirm;
      return;
    }
    btn.disabled = true;
    btn.textContent = labels.working;
    onConfirm();
  });
  return btn;
}

export function buildEditControl(current: string, onSave: (newText: string, refused: () => void) => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "act-btn act-edit";
  btn.textContent = "Edit";
  btn.addEventListener("click", () => {
    const host = btn.parentElement;
    if (host === null || host.querySelector(".inline-editor") !== null) return;
    btn.disabled = true;

    const editor = document.createElement("div");
    editor.className = "inline-editor";
    const ta = freeText(document.createElement("textarea"));
    ta.value = current;
    ta.rows = 3;
    const save = document.createElement("button");
    save.type = "button";
    save.className = "act-btn act-save";
    save.textContent = "Save";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "act-btn act-cancel";
    cancel.textContent = "Cancel";

    const note = document.createElement("p");
    note.className = "fact-meta";
    note.setAttribute("role", "status");

    const blank = (): boolean => ta.value.trim() === "";
    const ready = (): void => { save.disabled = cancel.disabled || blank(); };
    ready();
    ta.addEventListener("input", ready);
    const refused = (): void => {
      cancel.disabled = false;
      ready();
      save.textContent = "Save";
      note.textContent = NOT_SAVED;
    };
    const close = (): void => { editor.remove(); btn.disabled = false; };
    cancel.addEventListener("click", close);
    save.addEventListener("click", () => {
      if (blank()) { ready(); return; }
      save.disabled = true;
      cancel.disabled = true;
      save.textContent = "Saving…";
      note.textContent = "";
      onSave(ta.value, refused);
    });

    editor.appendChild(ta);
    editor.appendChild(save);
    editor.appendChild(cancel);
    editor.appendChild(note);
    host.appendChild(editor);
  });
  return btn;
}
