import type { MountedVoice } from "../voice/mount.js";

export interface TellDeps {
  voiceOn(): Promise<boolean | undefined>;
  voice(): Pick<MountedVoice, "active" | "ask"> | undefined;
  openVoice(): void;
  busy(): boolean;
  openPalette(): Promise<boolean>;
  submit(text: string): void;
}

export function createTell(d: TellDeps): (title: string) => Promise<boolean> {
  return async (title) => {
    const words = `“${title}”?`;
    const voice = d.voice();
    if (voice !== undefined && (voice.active || (await d.voiceOn()) === true)) {
      voice.ask(words);
      if (!voice.active) d.openVoice();
      return true;
    }
    if (d.busy() || !(await d.openPalette())) return false;
    d.submit(words);
    return true;
  };
}
