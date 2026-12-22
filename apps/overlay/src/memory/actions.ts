const RELEASE_LABEL = "Release the reference? (the agent forgets this — your conversation stays)";
const FORGET_LABEL = "Forget fact";

export function disarmForget(btn: HTMLButtonElement): void {
  if (btn.disabled) return;
  delete btn.dataset.armed;
  btn.classList.remove("armed");
  btn.textContent = FORGET_LABEL;
}

export function buildForgetControl(onConfirm: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "act-btn act-forget";
  btn.textContent = FORGET_LABEL;
  btn.addEventListener("click", () => {
    if (btn.dataset.armed !== "1") {
      btn.dataset.armed = "1";
      btn.classList.add("armed");
      btn.textContent = RELEASE_LABEL;
      return;
    }
    btn.disabled = true;
    btn.textContent = "Releasing…";
    onConfirm();
  });
  return btn;
}

export function buildEditControl(current: string, onSave: (newText: string) => void): HTMLButtonElement {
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
    const ta = document.createElement("textarea");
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

    const close = (): void => { editor.remove(); btn.disabled = false; };
    cancel.addEventListener("click", close);
    save.addEventListener("click", () => {
      save.disabled = true;
      cancel.disabled = true;
      save.textContent = "Saving…";
      onSave(ta.value);
    });

    editor.appendChild(ta);
    editor.appendChild(save);
    editor.appendChild(cancel);
    host.appendChild(editor);
  });
  return btn;
}
