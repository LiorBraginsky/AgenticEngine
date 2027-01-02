import { BODIES, type BodyName } from "./data.js";
import { type Line, Spring } from "./num.js";

export const MOVES = ["none", "sit", "stand", "glide", "rush", "hop"] as const;
export type Move = (typeof MOVES)[number];

export interface Warp {
  readonly from: Line;
  readonly to: Line;
  readonly amount: number;
}
export interface Glide {
  readonly a: BodyName;
  readonly b: BodyName;
  readonly from: BodyName;
  readonly to: BodyName;
  readonly amount: number;
  readonly fade: number;
  readonly warpA: Warp;
  readonly warpB: Warp;
}
export interface Spark {
  readonly kind: "spark" | "puff" | "dash" | "line";
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly size: number;
  readonly width: number;
  readonly born: number;
  readonly life: number;
}

export const freshPose = () => ({
  body: "pockets" as BodyName, seated: false, laptop: false, laptopY: 0,
  crouch: 0, lift: 0, sx: 1, sy: 1, lean: 0, armL: 0, armR: 0, bodyYaw: 0, arm: 0, peek: 0,
  stepping: 0, stepPhase: 0, stepWay: 0, dots: false, snore: false, lid: 1, breath: 0, pout: false, talking: false,
  fall: 0, drawn: 0, nod: 0, mute: 0, muteTurn: 0, muteEye: 0, muteShake: 0,
  hands: 0, handsBefore: 0, handsFade: 1, handsMove: 1,
  glide: undefined as Glide | undefined, warp: undefined as Warp | undefined,
});
export type Posture = ReturnType<typeof freshPose>;

const freshNumbers = () => ({
  t: 0, body: 0, at: 0, side: 1, left: 0, calm: 0, seed: 7, offset: 0,
  move: 0, moveFrom: 0, moveTo: 0, moveAt: 0, moveWay: 0, movePlace: 0, moveDone: 0,
  nextLook: 1.2, lookX: 0, lookY: 0, arrived: -9, blinkNext: 2, blinkAt: -9, earL: 0, earR: 0,
  speakFrom: 0, speakTo: 0, accentNext: 0, accentAt: -9, peek: 0, sleptAt: -1,
  mute: 0, muteAt: 0, muteTurn: 0, tongue: 0, tongueOut: 0,
  glanceTill: -9, glanceYaw: 0, glancePitch: 0, glanceUp: 0,
  tapNext: 0, tapsLeft: 0, tapHand: 0, bursts: 0, hands: 0, handsBefore: 0, handsAt: -9,
});

export class Hand {
  up = 0;
  upGoal = 0;
  x = 0;
  y = 0;
  xGoal = 0;
  yGoal = 0;
  wiggleTill = 0;
  downAt = 0;
  slamAt = 0;
  lastFinger = -1;
  readonly lift = [0, 0, 0, 0];
  readonly tapAt = [0, 0, 0, 0];
  readonly power = [1, 1, 1, 1];
  readonly hit = [1, 1, 1, 1];
}

export class Puppet {
  readonly p: Posture = freshPose();
  readonly n = freshNumbers();
  readonly yaw = new Spring(0, 70, 15);
  readonly pitch = new Spring(0, 80, 16);
  readonly roll = new Spring(0, 60, 13);
  readonly gazeX = new Spring(0, 400, 40);
  readonly gazeY = new Spring(0, 400, 40);
  readonly mouth = new Spring(1, 260, 26);
  readonly brow = new Spring(0, 140, 18);
  readonly open = new Spring(0, 190, 27.5);
  readonly glow = new Spring(0, 60, 15);
  readonly wide = new Spring(1, 210, 20);
  readonly talk = new Spring(0, 900, 48);
  readonly drag = new Spring(0, 90, 14);
  readonly hands = [new Hand(), new Hand()] as const;
  sparks: Spark[] = [];
  protected readonly springs = [
    this.yaw, this.pitch, this.roll, this.gazeX, this.gazeY, this.mouth, this.brow, this.open, this.glow, this.wide, this.talk, this.drag,
  ];

  get body(): BodyName {
    return BODIES[this.n.body]!;
  }

  get busy(): boolean {
    return this.move !== "none";
  }

  protected get move(): Move {
    return MOVES[this.n.move]!;
  }

  protected random(): number {
    this.n.seed = (this.n.seed * 16807) % 2147483647;
    return this.n.seed / 2147483647;
  }

  protected once(bit: number): boolean {
    if ((this.n.moveDone & bit) !== 0) return false;
    this.n.moveDone |= bit;
    return true;
  }

  protected twitch(): void {
    this.n.earL = this.n.earR = 1;
  }

  protected start(move: Move, to: BodyName, way = 0, place = this.n.at): void {
    const { n } = this;
    this.talk.target = 0;
    n.glanceTill = -9;
    n.move = MOVES.indexOf(move);
    n.moveFrom = n.body;
    n.moveTo = BODIES.indexOf(to);
    n.moveAt = n.t;
    n.moveWay = way;
    n.movePlace = place;
    n.moveDone = 0;
  }

  protected finish(): void {
    this.n.move = 0;
    this.n.body = this.n.moveTo;
  }

  protected puffs(count: number, size: number): void {
    for (let i = 0; i < count; i++) {
      const way = i % 2 ? 1 : -1, r = (): number => this.random();
      this.sparks.push({
        kind: "puff", x: 960 + way * (200 + r() * 170), y: 1985 + r() * 30, vx: way * (120 + r() * 260) * size, vy: 30 + r() * 110 * size,
        size: (34 + r() * 38) * size, width: 0, born: this.n.t + r() * 0.04, life: 0.5 + r() * 0.25,
      });
    }
  }
}
