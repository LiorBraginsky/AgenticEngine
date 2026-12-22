export class HideScheduler {
  private handle: ReturnType<typeof setTimeout> | undefined;

  scheduleHide(ms: number, onHide: () => void): void {
    this.cancelPending();
    this.handle = setTimeout(() => {
      this.handle = undefined;
      onHide();
    }, ms);
  }

  cancelPending(): void {
    if (this.handle !== undefined) {
      clearTimeout(this.handle);
      this.handle = undefined;
    }
  }
}
