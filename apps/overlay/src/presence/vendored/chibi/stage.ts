import map from "./model/chibi.json";
import { Face, FACE_BOX, FACE_SIZE } from "./face.js";
import { Effects, FX_BOX, FX_SIZE } from "./fx.js";
import type { Pt } from "./num.js";

type Box = readonly [x: number, y: number, w: number, h: number];
interface Entry {
  readonly box: Box;
  readonly at: Box;
  readonly step: number;
  readonly cells: string;
  readonly next?: string;
  readonly back?: string;
}

export interface Piece {
  readonly name: string;
  readonly rest: Float32Array;
  readonly pos: Float32Array;
  readonly next?: Int8Array;
  readonly back?: Int8Array;
  readonly count: number;
  readonly indices: number;
  readonly texture: WebGLTexture;
  readonly moving: WebGLBuffer;
  readonly uv: WebGLBuffer;
  readonly index: WebGLBuffer;
}
export interface Look {
  readonly shift?: Pt;
  readonly flat?: readonly [r: number, g: number, b: number, a: number];
  readonly glow?: number;
  readonly cut?: number;
  readonly opacity?: number;
}
export type Mask = "off" | "write" | "inside";

const VERTEX = `attribute vec2 p,t;varying vec2 v,q;uniform vec2 shift;uniform vec4 view;
void main(){v=t;q=p;gl_Position=vec4((p+shift)*view.xy+view.zw,0.,1.);}`;
const FRAGMENT = `precision mediump float;varying highp vec2 v,q;uniform sampler2D s;uniform vec4 flatColor;uniform float glow,cut,opacity;
void main(){vec4 c=texture2D(s,v,-.35);if(cut>0.&&c.a<cut)discard;if(flatColor.a>0.)c=vec4(flatColor.rgb,1.)*flatColor.a*c.a;
float g=glow*smoothstep(620.,60.,distance(q,vec2(820.,1480.)))*c.a;
c.rgb+=(vec3(c.a)-c.rgb)*vec3(.205,.623,.8)*g*(.25+.75*c.g/max(c.a,.01));gl_FragColor=c*opacity;}`;
const UNIFORMS = ["shift", "view", "flatColor", "glow", "cut", "opacity"] as const;
const IRISES = ["irisL", "irisR"] as const;
const MIDDLE: Pt = [1032, 1022];
const SCALE = 0.632 / 2048;
const NO_COLOR = [0, 0, 0, 0] as const;
const bytes = (text: string | undefined): Int8Array | undefined => (text === undefined ? undefined : Int8Array.from(atob(text), (c) => c.charCodeAt(0)));
const STILL: Pt = [0, 0];

function canvasOf(width: number, height: number): CanvasRenderingContext2D {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const c = canvas.getContext("2d", { willReadFrequently: true });
  if (c === null) throw new Error("No 2D context");
  return c;
}

async function loadSheet(): Promise<CanvasRenderingContext2D> {
  const response = await fetch(new URL("./model/chibi.webp", import.meta.url).href);
  if (!response.ok) throw new Error(`The chibi's picture did not load: ${response.status}`);
  const picture = await createImageBitmap(await response.blob());
  const c = canvasOf(picture.width, picture.height);
  c.drawImage(picture, 0, 0);
  picture.close();
  return c;
}

export class Stage {
  readonly pieces = new Map<string, Piece>();
  readonly users = new Set<() => void>();
  readonly ready: Promise<void>;
  face!: Face;
  effects!: Effects;
  faceMap!: Piece;
  lineMap!: Piece;
  fxMap!: Piece;
  private readonly at = {} as Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>;
  private open = true;

  constructor(private readonly gl: WebGL2RenderingContext) {
    const program = gl.createProgram();
    for (const [kind, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const shader = gl.createShader(kind);
      if (shader === null) throw new Error("No shader");
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.bindAttribLocation(program, 0, "p");
    gl.bindAttribLocation(program, 1, "t");
    gl.linkProgram(program);
    if (gl.getProgramParameter(program, gl.LINK_STATUS) !== true) throw new Error(gl.getProgramInfoLog(program) ?? "The shader did not link");
    gl.useProgram(program);
    for (const name of UNIFORMS) this.at[name] = gl.getUniformLocation(program, name);
    gl.enableVertexAttribArray(0);
    gl.enableVertexAttribArray(1);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.canvas.addEventListener("webglcontextlost", this.lost);
    this.ready = this.load();
  }

  private async load(): Promise<void> {
    const sheet = await loadSheet();
    if (!this.open) return;
    const pieces = map.pieces as unknown as Readonly<Record<string, Entry>>, [W, H] = map.size as [number, number];
    const texture = this.texture(sheet.canvas);
    for (const [name, e] of Object.entries(pieces)) {
      if (!(IRISES as readonly string[]).includes(name)) this.pieces.set(name, this.piece(name, e.box, [e.at[0] / W, e.at[1] / H, e.at[2] / W, e.at[3] / H], e.step, texture, e));
    }
    const irises = IRISES.map((name) => {
      const { at, box } = pieces[name]!, c = canvasOf(at[2], at[3]);
      c.drawImage(sheet.canvas, -at[0], -at[1]);
      return { picture: c.canvas, box };
    });
    sheet.canvas.width = sheet.canvas.height = 0;
    const lines = canvasOf(...FACE_SIZE), skin = canvasOf(...FACE_SIZE), fx = canvasOf(...FX_SIZE), whole = [0, 0, 1, 1] as const;
    this.face = new Face(skin, lines, irises);
    this.effects = new Effects(fx);
    this.faceMap = this.piece("feat", FACE_BOX, whole, 26, this.texture(skin.canvas));
    this.lineMap = this.piece("over", FACE_BOX, whole, 26, this.texture(lines.canvas));
    this.fxMap = this.piece("fx", FX_BOX, whole, FX_BOX[2], this.texture(fx.canvas));
    this.pieces.set("feat", this.faceMap);
    this.pieces.set("over", this.lineMap);
  }

  private readonly lost = (): void => {
    if (shared === this) shared = undefined;
    for (const user of [...this.users]) user();
  };

  private texture(from: HTMLCanvasElement): WebGLTexture {
    const { gl } = this, texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    this.refill(texture, from);
    return texture;
  }
  private refill(texture: WebGLTexture, from: HTMLCanvasElement): void {
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, from);
    gl.generateMipmap(gl.TEXTURE_2D);
  }
  upload(piece: Piece, from: CanvasRenderingContext2D): void {
    this.refill(piece.texture, from.canvas);
  }

  private piece(name: string, [x, y, w, h]: Box, [u, v, uw, vh]: Box, step: number, texture: WebGLTexture, { cells, next, back }: Partial<Entry> = {}): Piece {
    const { gl } = this, nx = Math.ceil(w / step), ny = Math.ceil(h / step), count = (nx + 1) * (ny + 1);
    const rest = new Float32Array(count * 2), uv = new Float32Array(count * 2), faces: number[] = [];
    for (let j = 0, q = 0; j <= ny; j++) {
      for (let i = 0; i <= nx; i++, q += 2) {
        rest[q] = x + (w * i) / nx;
        rest[q + 1] = y + (h * j) / ny;
        uv[q] = u + (uw * i) / nx;
        uv[q + 1] = v + (vh * j) / ny;
      }
    }
    const filled = (i: number): boolean => cells === undefined || ((parseInt(cells[cells.length - 1 - (i >> 2)] ?? "0", 16) >> (i & 3)) & 1) === 1;
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        if (!filled(j * nx + i)) continue;
        const a = j * (nx + 1) + i, b = a + nx + 1;
        faces.push(a, a + 1, b, a + 1, b + 1, b);
      }
    }
    const moving = gl.createBuffer(), uvs = gl.createBuffer(), index = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, uvs);
    gl.bufferData(gl.ARRAY_BUFFER, uv, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(faces), gl.STATIC_DRAW);
    return { name, rest, next: bytes(next), back: bytes(back), pos: rest.slice(), count, indices: faces.length, texture, moving, uv: uvs, index };
  }

  begin(width: number, height: number, size: number, aside: number): void {
    const { gl } = this, { canvas } = gl;
    if (width > canvas.width) canvas.width = width;
    if (height > canvas.height) canvas.height = height;
    gl.viewport(0, 0, width, height);
    const k = Math.min(width, height) * SCALE * size * 2, sx = k / width, sy = -k / height;
    gl.uniform4f(this.at.view, sx, sy, (aside - MIDDLE[0]) * sx, -MIDDLE[1] * sy);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
  }

  mask(mode: Mask): void {
    const { gl } = this;
    if (mode === "off") {
      gl.disable(gl.STENCIL_TEST);
      return;
    }
    gl.enable(gl.STENCIL_TEST);
    gl.stencilFunc(mode === "write" ? gl.ALWAYS : gl.EQUAL, 1, 1);
    gl.stencilOp(gl.KEEP, gl.KEEP, mode === "write" ? gl.REPLACE : gl.KEEP);
  }

  draw(piece: Piece, { shift = STILL, flat = NO_COLOR, glow = 0, cut = 0, opacity = 1 }: Look = {}): void {
    const { gl, at } = this;
    gl.bindTexture(gl.TEXTURE_2D, piece.texture);
    gl.bindBuffer(gl.ARRAY_BUFFER, piece.moving);
    gl.bufferData(gl.ARRAY_BUFFER, piece.pos, gl.DYNAMIC_DRAW);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, piece.uv);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, piece.index);
    gl.uniform2f(at.shift, ...shift);
    gl.uniform4f(at.flatColor, ...flat);
    gl.uniform1f(at.glow, glow);
    gl.uniform1f(at.cut, cut);
    gl.uniform1f(at.opacity, opacity);
    gl.drawElements(gl.TRIANGLES, piece.indices, gl.UNSIGNED_SHORT, 0);
  }

  show(to: CanvasRenderingContext2D): void {
    const { width, height } = to.canvas, { canvas } = this.gl;
    to.clearRect(0, 0, width, height);
    to.drawImage(canvas as HTMLCanvasElement, 0, canvas.height - height, width, height, 0, 0, width, height);
  }

  leave(user: () => void): void {
    if (!this.users.delete(user) || this.users.size > 0) return;
    this.open = false;
    if (shared === this) shared = undefined;
    this.gl.canvas.removeEventListener("webglcontextlost", this.lost);
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
    this.pieces.clear();
    this.gl.canvas.width = this.gl.canvas.height = 0;
  }
}

let shared: Stage | undefined;

export function joinStage(onLost: () => void): Stage | null {
  if (shared === undefined) {
    const gl = document.createElement("canvas").getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: true, stencil: true, powerPreference: "low-power" });
    if (gl === null) return null;
    try {
      shared = new Stage(gl);
    } catch {
      return null;
    }
  }
  shared.users.add(onLost);
  return shared;
}
