import rig from "./model/spirit.json";

type Range = [start: number, length: number];
type Point = [x: number, y: number, z: number];

export interface Rig {
  readonly layout: Readonly<Record<"position" | "normal" | "uv" | "skinIndex" | "skinWeight" | "index", Range>>;
  readonly bones: readonly (readonly [name: string, parent: number, at: Point])[];
  readonly eyes: readonly (readonly [x: number, y: number, z: number, halfWidth: number, halfHeight: number])[];
}

export interface Model extends Rig {
  readonly mesh: ArrayBuffer;
  readonly skin: ImageBitmap;
}

async function read(url: string): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`The spirit's model did not load: ${response.status}`);
  return response;
}

async function load(): Promise<Model> {
  const [mesh, picture] = await Promise.all([
    read(new URL("./model/spirit.bin", import.meta.url).href).then((r) => r.arrayBuffer()),
    read(new URL("./model/spirit.webp", import.meta.url).href).then((r) => r.blob()),
  ]);
  const skin = await createImageBitmap(picture, { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  return { ...(rig as unknown as Rig), mesh, skin };
}

interface Held {
  readonly model: Promise<Model>;
  users: number;
}

export interface ModelHold {
  readonly model: Promise<Model>;
  release(): void;
}

let held: Held | undefined;

export function holdModel(from: () => Promise<Model> = load): ModelHold {
  const mine = (held ??= { model: from(), users: 0 });
  mine.users++;
  let holding = true;
  const forget = (): void => {
    if (held === mine) held = undefined;
  };
  mine.model.catch(forget);
  return {
    model: mine.model,
    release() {
      if (!holding) return;
      holding = false;
      if (--mine.users > 0) return;
      forget();
      mine.model.then(({ skin }) => skin.close(), () => undefined);
    },
  };
}
