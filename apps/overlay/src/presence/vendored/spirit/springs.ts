import { type Bone, Quaternion, Vector3 } from "three";
import { lerp } from "./num.js";

interface Link {
  readonly bone: Bone;
  readonly axis: Vector3;
  readonly length: number;
  readonly stiffness: number;
  readonly drag: number;
  readonly wind: number;
  readonly tip: Vector3;
  readonly before: Vector3;
}

const LIMIT = 0.45;
const STEPS = 2;

export class Springs {
  private readonly links: Link[] = [];
  private started = false;
  private readonly root = new Vector3();
  private readonly rest = new Vector3();
  private readonly v = new Vector3();
  private readonly turn = new Quaternion();
  private readonly swing = new Quaternion();
  private readonly back = new Quaternion();

  constructor(private readonly bones: Readonly<Record<string, Bone>>) {
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4;
      this.add(`leaf${i}a`, 1, 0.18, 0.55);
      this.add(`leaf${i}b`, 0.62, 0.13, 1, new Vector3(Math.sin(a) * 0.05, -0.08, Math.cos(a) * 0.04));
    }
    this.add("tail1", 1.1, 0.2, 0.5);
    this.add("tail2", 0.8, 0.16, 0.7);
    this.add("tail3", 0.6, 0.13, 0.9);
    this.add("tail4", 0.5, 0.11, 1);
    this.add("tail5", 0.45, 0.1, 1, new Vector3(0.03, -0.03, 0));
    this.add("hood1", 1.7, 0.22, 0.25);
    this.add("hood2", 1.1, 0.16, 0.4);
    this.add("sprout", 0.8, 0.07, 0.5, new Vector3(0.03, 0.07, 0));
  }

  restart(): void {
    this.started = false;
  }

  private add(name: string, stiffness: number, drag: number, wind: number, end?: Vector3): void {
    const bone = this.bones[name]!;
    const to = end ?? bone.children[0]!.position;
    this.links.push({
      bone, axis: to.clone().normalize(), length: to.length(), stiffness, drag, wind, tip: new Vector3(), before: new Vector3(),
    });
  }

  step(dt: number, t: number, vx: number, vy: number, softness: number): void {
    const { root, rest, v, turn, swing, back } = this;
    const soft = lerp(1.9, 0.35, softness);
    const h = dt / STEPS;
    const gust = 1 + 2.2 * Math.hypot(vx, vy);
    for (let s = 0; s < STEPS; s++) {
      this.links.forEach((k, i) => {
        const { bone, tip, before } = k;
        const parent = bone.parent!;
        bone.quaternion.identity();
        parent.updateWorldMatrix(false, false);
        bone.updateMatrix();
        bone.matrixWorld.multiplyMatrices(parent.matrixWorld, bone.matrix);
        root.setFromMatrixPosition(bone.matrixWorld);
        bone.matrixWorld.decompose(v, turn, rest);
        rest.copy(k.axis).applyQuaternion(turn);
        if (!this.started) {
          tip.copy(root).addScaledVector(rest, k.length);
          before.copy(tip);
        }
        const flutter = 0.0035 * k.wind * gust;
        v.copy(tip).sub(before).multiplyScalar((1 - k.drag) ** (h * 60));
        before.copy(tip);
        tip.add(v).addScaledVector(rest, k.stiffness * soft * 62 * h * h * k.length * 8);
        tip.x += -vx * 0.55 * k.wind * 9 * h * h + flutter * Math.sin(t * 2.1 + i * 1.7) * h * 6;
        tip.y += -vy * 0.5 * k.wind * 9 * h * h;
        tip.z += flutter * Math.sin(t * 1.7 + i * 2.3) * h * 6;
        tip.sub(root).normalize();
        const along = tip.dot(rest);
        if (along < LIMIT) tip.addScaledVector(rest, LIMIT - along).normalize();
        swing.setFromUnitVectors(rest, tip);
        tip.multiplyScalar(k.length).add(root);
        back.copy(turn).invert();
        bone.quaternion.copy(back).multiply(swing).multiply(turn);
        bone.updateMatrix();
        bone.matrixWorld.multiplyMatrices(parent.matrixWorld, bone.matrix);
      });
      this.started = true;
    }
  }
}
