import { type Camera, LinearSRGBColorSpace, type Scene, WebGLRenderer } from "three";

export interface Stage {
  readonly renderer: WebGLRenderer;
  draw(to: CanvasRenderingContext2D, scene: Scene, camera: Camera): void;
  release(): void;
}

interface Shared {
  readonly renderer: WebGLRenderer;
  readonly users: Set<() => void>;
  readonly free: () => void;
  width: number;
  height: number;
}

let shared: Shared | undefined;

export function joinStage(onLost: () => void): Stage | null {
  shared ??= open();
  const mine = shared;
  if (mine === undefined) return null;
  mine.users.add(onLost);
  const { renderer } = mine;
  return {
    renderer,
    draw(to, scene, camera) {
      const { width, height } = to.canvas;
      if (width > mine.width || height > mine.height) {
        mine.width = Math.max(width, mine.width);
        mine.height = Math.max(height, mine.height);
        renderer.setSize(mine.width, mine.height, false);
      }
      renderer.setViewport(0, 0, width, height);
      renderer.setScissor(0, 0, width, height);
      renderer.setScissorTest(true);
      renderer.render(scene, camera);
      to.clearRect(0, 0, width, height);
      to.drawImage(renderer.domElement, 0, mine.height - height, width, height, 0, 0, width, height);
    },
    release() {
      if (mine.users.delete(onLost) && mine.users.size === 0) mine.free();
    },
  };
}

function open(): Shared | undefined {
  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ alpha: true, antialias: true, premultipliedAlpha: true, powerPreference: "low-power" });
  } catch {
    return undefined;
  }
  renderer.setPixelRatio(1);
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = LinearSRGBColorSpace;
  const users = new Set<() => void>();
  const onContextLost = (): void => {
    if (shared === mine) shared = undefined;
    for (const lost of [...users]) lost();
  };
  const free = (): void => {
    if (shared === mine) shared = undefined;
    renderer.domElement.removeEventListener("webglcontextlost", onContextLost);
    renderer.dispose();
    renderer.forceContextLoss();
  };
  renderer.domElement.addEventListener("webglcontextlost", onContextLost);
  const mine: Shared = { renderer, users, free, width: 0, height: 0 };
  return mine;
}
