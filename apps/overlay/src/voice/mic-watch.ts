import { background } from "../lifecycle/background.js";

interface Devices extends Pick<EventTarget, "addEventListener" | "removeEventListener"> {
  enumerateDevices(): Promise<readonly { kind: string; deviceId: string }[]>;
}

interface MicTrack extends Pick<EventTarget, "addEventListener" | "removeEventListener"> {
  readonly readyState: string;
}

async function defaultMic(devices: Devices): Promise<string | undefined> {
  const id = (await devices.enumerateDevices()).find((d) => d.kind === "audioinput")?.deviceId;
  return id === "" ? undefined : id;
}

export class MicWatch {
  private done = false;
  private known: string | undefined;
  private track: MicTrack | undefined;
  private reading: Promise<void> = Promise.resolve();

  constructor(
    private readonly devices: Devices,
    private readonly onOtherMic: () => void,
  ) {
    devices.addEventListener("devicechange", this.check);
    this.check();
  }

  opened(track: MicTrack): void {
    if (this.done) return;
    this.track = track;
    track.addEventListener("ended", this.tell);
    if (track.readyState === "ended") this.tell();
    else this.check();
  }

  stop(): void {
    this.done = true;
    this.devices.removeEventListener("devicechange", this.check);
    this.track?.removeEventListener("ended", this.tell);
  }

  private readonly tell = (): void => {
    if (this.done) return;
    this.stop();
    this.onOtherMic();
  };

  private readonly check = (): void => {
    this.reading = this.reading.catch(() => undefined).then(() => this.compare());
    background(this.reading, "voice/mic-watch");
  };

  private async compare(): Promise<void> {
    if (this.done) return;
    const now = await defaultMic(this.devices);
    if (now === undefined) return;
    const before = this.known;
    this.known = now;
    if (before !== undefined && now !== before) this.tell();
  }
}
