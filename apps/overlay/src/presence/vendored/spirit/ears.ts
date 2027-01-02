import { type Bone, Matrix4, Quaternion, Vector3 } from "three";
import type { Model } from "./data.js";

interface Side {
  readonly arm: Bone;
  readonly hand: Bone;
  readonly limb: Vector3;
  readonly fingers: Vector3;
  readonly ear: Vector3;
  readonly wrist: Vector3;
  readonly up: Vector3;
  readonly roll: number;
}

const EARS = {
  left: { ear: [-0.18, 0.185, 0.03], wrist: [-0.203, 0.14, 0.06], up: [0.7, 1, -0.1], roll: 0.8 },
  right: { ear: [0.145, 0.185, 0.04], wrist: [0.147, 0.14, 0.092], up: [-0.7, 1, -0.1], roll: -0.9 },
};

export class Ears {
  press = 0;
  readonly places: readonly Vector3[];
  private readonly sides: readonly Side[];
  private readonly head: Bone;
  private readonly target = new Vector3();
  private readonly shoulder = new Vector3();
  private readonly way = new Vector3();
  private readonly size = new Vector3();
  private readonly turn = new Quaternion();
  private readonly parent = new Quaternion();
  private readonly spin = new Quaternion();
  private readonly headTurn = new Quaternion();
  private readonly toChest = new Matrix4();

  constructor(bones: Readonly<Record<string, Bone>>, model: Model) {
    const at = (name: string): Vector3 => new Vector3(...model.bones.find(([n]) => n === name)![2]);
    this.head = bones.head!;
    const headAt = at("head");
    const side = (arm: string, hand: string, fingers: Vector3, look: (typeof EARS)["left"]): Side => ({
      arm: bones[arm]!, hand: bones[hand]!, limb: at(hand).sub(at(arm)), fingers: fingers.normalize(),
      ear: new Vector3(...look.ear), wrist: new Vector3(...look.wrist).sub(headAt), up: new Vector3(...look.up).normalize(), roll: look.roll,
    });
    this.sides = [
      side("armL", "handL", new Vector3(-0.097, -0.015, 0.055), EARS.left),
      side("armR", "handR", new Vector3(0.095, -0.042, -0.01), EARS.right),
    ];
    this.places = this.sides.map((s) => s.ear);
  }

  step(amount: number, t: number): void {
    this.press = amount * amount * (1 + 0.08 * Math.sin(t * 1.7));
    const { target, shoulder, way, size, turn, parent, spin, headTurn, toChest } = this;
    for (const s of this.sides) {
      s.hand.position.copy(s.limb);
      if (amount < 0.002) continue;
      const chest = s.arm.parent!;
      toChest.copy(chest.matrixWorld).invert();
      target.copy(s.wrist).applyMatrix4(this.head.matrixWorld).applyMatrix4(toChest);
      way.copy(target).sub(s.arm.position);
      const reach = way.length();
      turn.setFromUnitVectors(shoulder.copy(s.limb).normalize(), way.normalize());
      s.arm.quaternion.slerp(turn, amount);
      s.hand.position.multiplyScalar(1 + (reach / s.limb.length() - 1) * amount);
      s.arm.updateMatrix();
      s.arm.matrixWorld.multiplyMatrices(chest.matrixWorld, s.arm.matrix);
      s.arm.matrixWorld.decompose(shoulder, parent, size);
      this.head.matrixWorld.decompose(shoulder, headTurn, size);
      turn.setFromUnitVectors(s.fingers, s.up).premultiply(spin.setFromAxisAngle(s.up, s.roll));
      turn.premultiply(headTurn).premultiply(parent.invert());
      s.hand.quaternion.slerp(turn, amount);
    }
  }
}
