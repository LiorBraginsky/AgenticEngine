export function scrollPage(page: HTMLElement): void {
  page.classList.add("ds-scroll-page");
  new window.ResizeObserver(() => page.toggleAttribute("data-bar", page.offsetWidth > page.clientWidth)).observe(page);
}
