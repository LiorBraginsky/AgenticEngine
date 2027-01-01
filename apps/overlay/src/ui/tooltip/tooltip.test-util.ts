export function pointsIn(root: ParentNode | null | undefined): { title: string; text: string }[] {
  return [...(root?.querySelectorAll(".ds-tip-point") ?? [])].map((p) => {
    const title = p.querySelector(".ds-tip-title")?.textContent ?? "";
    return { title, text: p.textContent.slice(title.length).trim() };
  });
}
