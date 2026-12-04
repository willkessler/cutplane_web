import type RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { ROOM, type Mat4 } from '@cutplane/kernel';
import { GRAVITY, sampled, slab, type Motion } from './gravity.ts';

/**
 * Permanent gravity's dangling, among the other objects (new): what is held
 * whole hangs from where it was taken hold of on a spring, firm in the air but
 * giving way to what it meets. It swings as it's carried, and slid up over a
 * block it catches on the block's top, tips and comes to lie on it. Pressed
 * into something, it stops there and the crosshair goes on (the spring pulls
 * no harder than a few times its weight); brought back, it follows again.
 * Let go, it falls on as it was moving.
 * In Rapier, as falls are, but live: one body, the held object (a convex hull
 * per part), against the room's other objects (their triangles) and its floor.
 * The spring is a joint's motors, worked out with the contacts (so it stays
 * steady however stiff), between it and a body that goes where the crosshair
 * carries it.
 */

/** How quickly the spring brings it back to the hold (a second), and how hard it can pull (times its weight). */
const SPRING_HZ = 5;
const MOST_PULL = 3;
/** How fast a swing dies away (a second), as the pendulum's did. */
const SPIN_DAMPING = 1.6;
/** Physics steps: no longer than this (a second). */
const LONGEST_STEP = 1 / 240;
/** An obstacle it is into deeper than this as it's taken (room units) it passes through, till they're apart. */
const OVERLAP = 1;
/**
 * Solver groups (Rapier's: who pushes whom; contacts are still found): the held
 * object's colliders, and an obstacle it's passing through, which don't push each other.
 */
const HELD = (0x0001 << 16) | 0xffff;
const PASSED = (0x0002 << 16) | 0xfffe;
const ALL = 0xffffffff;
const GRIP = 0.9;

type V3 = [number, number, number];

/** One of the room's other objects, for a scene: `key` unchanged, it isn't built again. */
export interface Obstacle {
  id: unknown;
  key: readonly unknown[];
  /** Its triangles in the room (x y z × 3 a triangle), asked for only when it's (re)built. */
  triangles: () => Float32Array | null;
}

/**
 * What hanging things meet: the room's floor and its other objects, kept from
 * one hold to the next (a big model's triangles take Rapier a while to take in:
 * a fifth of a second for 200,000), only those changed since built again.
 */
export class HangScene {
  readonly world: RAPIER.World;
  private readonly kept = new Map<unknown, { key: readonly unknown[]; collider: RAPIER.Collider }>(); // prettier-ignore
  /** How many obstacles it has built (to tell it kept them). */
  built = 0;

  constructor(readonly R: typeof RAPIER) {
    const world = (this.world = new R.World({ x: 0, y: -GRAVITY, z: 0 }));
    world.lengthUnit = 100;
    const T = 200;
    world.createCollider(
      R.ColliderDesc.cuboid(1e5, T, 1e5)
        .setTranslation(0, ROOM.min[1] - T, 0)
        .setFriction(GRIP),
    );
  }

  /** Brings its obstacles up to these: the new built, the changed built again, the gone taken out. */
  sync(obstacles: readonly Obstacle[]): void {
    const R = this.R;
    const now = new Set<unknown>();
    // As solids (wound outward), their faces' inner edges smoothed over: what is pressed
    // into one is pushed back out the way it came, not off along an edge.
    const flags = R.TriMeshFlags.ORIENTED | R.TriMeshFlags.FIX_INTERNAL_EDGES;
    for (const o of obstacles) {
      now.add(o.id);
      const k = this.kept.get(o.id);
      if (k && k.key.length === o.key.length && k.key.every((v, i) => v === o.key[i])) continue;
      if (k) this.world.removeCollider(k.collider, false);
      this.kept.delete(o.id);
      const tris = o.triangles();
      if (!tris || tris.length < 9) continue;
      const index = Uint32Array.from({ length: tris.length / 3 }, (_, i) => i);
      try {
        const collider = this.world.createCollider(R.ColliderDesc.trimesh(tris, index, flags).setFriction(GRIP)); // prettier-ignore
        this.kept.set(o.id, { key: [...o.key], collider });
        this.built++;
      } catch {
        // (A shape Rapier can't take is left out.)
      }
    }
    for (const [id, k] of this.kept)
      if (!now.has(id)) {
        this.world.removeCollider(k.collider, false);
        this.kept.delete(id);
      }
  }

  /** Its obstacles' colliders. */
  colliders(): RAPIER.Collider[] {
    return [...this.kept.values()].map((k) => k.collider);
  }

  free(): void {
    this.world.free();
  }
}

export interface HangSetup {
  /** The held object's parts: each one's points in the room (x y z …). */
  parts: Float32Array[];
  /** Where it's held, in the room. */
  pivot: V3;
  /** Held by an edge: the edge's direction, about which alone it swings. */
  hinge: V3 | null;
}

export class Hang {
  private readonly world: RAPIER.World;
  private readonly body: RAPIER.RigidBody;
  /** What the spring pulls to: goes where the crosshair carries what's picked. */
  private readonly hand: RAPIER.RigidBody;
  /** Where on it the spring takes hold: as it was when taken (its placement then is the identity). */
  private readonly hold: V3;
  /** Where the crosshair would have it held, in the room. */
  private target: V3;
  private readonly matrix = new THREE.Matrix4();
  /** How many obstacles it was taken already into (it passes through them till it's out). */
  readonly overlapping: number;

  /** Its own colliders, a convex hull a part. */
  private readonly own: RAPIER.Collider[] = [];
  /** Obstacles it's still in, having been taken in them: solid again once it's out. */
  private through: RAPIER.Collider[] = [];

  constructor(
    private readonly scene: HangScene,
    { parts, pivot, hinge }: HangSetup,
  ) {
    const R = scene.R;
    const world = (this.world = scene.world);
    const fixed = scene.colliders();
    this.body = world.createRigidBody(
      R.RigidBodyDesc.dynamic().setCcdEnabled(true).setAngularDamping(SPIN_DAMPING),
    );
    const own = this.own;
    for (const part of parts.filter((p) => p.length >= 12)) {
      const make = (desc: RAPIER.ColliderDesc | null) =>
        desc && own.push(world.createCollider(desc.setDensity(1).setFriction(GRIP).setSolverGroups(HELD), this.body)); // prettier-ignore
      try {
        make(R.ColliderDesc.convexHull(sampled(part)) ?? slab(R, part));
      } catch {
        make(slab(R, part));
      }
    }
    // What it's already into as it's taken (two imports laid over each other, one mounted on
    // the other) it passes through: pushed out of it at once, it would leap. Once it's out of
    // it, it meets it again.
    const was = world.timestep;
    world.timestep = 1e-9;
    world.step();
    world.timestep = was;
    for (const f of fixed)
      if (this.into(f)) {
        f.setSolverGroups(PASSED);
        this.through.push(f);
      }
    this.overlapping = this.through.length;

    this.hold = [...pivot];
    this.target = [...pivot];
    this.hand = world.createRigidBody(
      R.RigidBodyDesc.kinematicPositionBased().setTranslation(pivot[0], pivot[1], pivot[2]),
    );
    // The spring: free to move but pulled back by motors on x, y and z; free to turn,
    // but held by an edge only about the edge (the joint's x).
    const axis = hinge ?? [1, 0, 0];
    const locked = hinge ? R.JointAxesMask.AngY | R.JointAxesMask.AngZ : 0;
    const joint = world.createImpulseJoint(
      R.JointData.generic({ x: 0, y: 0, z: 0 }, vec(pivot), vec(axis), locked),
      this.hand,
      this.body,
      true,
    );
    joint.setContactsEnabled(false);
    // (A generic joint's motors, which Rapier's JS leaves off its GenericImpulseJoint.)
    const raw = (joint as unknown as { rawSet: RawJoints }).rawSet;
    const m = this.body.mass();
    const w = 2 * Math.PI * SPRING_HZ;
    for (const a of [R.JointAxis.LinX, R.JointAxis.LinY, R.JointAxis.LinZ]) {
      raw.jointConfigureMotorModel(joint.handle, a, R.MotorModel.ForceBased);
      raw.jointConfigureMotorPosition(joint.handle, a, 0, m * w * w, 2 * m * w);
      raw.jointSetMotorMaxForce(joint.handle, a, MOST_PULL * m * GRAVITY);
    }
  }

  /** Where it's held now, in the room. */
  get heldAt(): V3 {
    return this.toRoom(this.hold);
  }

  /** Where the crosshair would have it held: where it's carried to, even where it can't go. */
  get anchor(): V3 {
    return [...this.target];
  }

  /** The crosshair carried what's picked by `d`: the spring pulls it there. */
  carry(d: V3): void {
    for (let k = 0; k < 3; k++) this.target[k]! += d[k]!;
  }

  /** On by `dt` seconds; where it has got to, room → room from where it was taken. */
  step(dt: number): Mat4 {
    dt = Math.min(Math.max(dt, 0), 1 / 20);
    if (dt === 0) return this.pose();
    const n = Math.max(1, Math.ceil(dt / LONGEST_STEP));
    this.world.timestep = dt / n;
    // The hand goes there over the steps (not at once: its speed is the spring's damping's).
    const from = this.hand.translation();
    for (let s = 1; s <= n; s++) {
      const f = s / n;
      this.hand.setNextKinematicTranslation({
        x: from.x + (this.target[0] - from.x) * f,
        y: from.y + (this.target[1] - from.y) * f,
        z: from.z + (this.target[2] - from.z) * f,
      });
      this.world.step();
    }
    // Out of what it was taken in: it meets it again.
    if (this.through.length)
      this.through = this.through.filter((f) => {
        if (this.into(f)) return true;
        f.setSolverGroups(ALL);
        return false;
      });
    return this.pose();
  }

  /** How many obstacles it's still passing through, having been taken in them. */
  get passing(): number {
    return this.through.length;
  }

  /** Is it into `f` deeper than touching (as of the last step's contacts)? */
  private into(f: RAPIER.Collider): boolean {
    let deep = false;
    for (const c of this.own)
      this.world.contactPair(c, f, (m) => {
        for (let i = 0; i < m.numContacts(); i++) if (m.contactDist(i) < -OVERLAP) deep = true;
      });
    return deep;
  }

  /** Where it is, room → room from where it was taken (row vectors, as the world's placements). */
  pose(): Mat4 {
    const t = this.body.translation();
    const q = this.body.rotation();
    this.matrix.compose(
      new THREE.Vector3(t.x, t.y, t.z),
      new THREE.Quaternion(q.x, q.y, q.z, q.w),
      new THREE.Vector3(1, 1, 1),
    );
    return Float64Array.from(this.matrix.elements);
  }

  /** How it's moving, to fall on with when let go. */
  motion(): Motion {
    const v = this.body.linvel();
    const w = this.body.angvel();
    return { velocity: [v.x, v.y, v.z], spin: [w.x, w.y, w.z] };
  }

  /** Done with: it goes from the scene, which is as it was for the next. */
  free(): void {
    this.world.removeRigidBody(this.hand);
    this.world.removeRigidBody(this.body);
    for (const f of this.through) f.setSolverGroups(ALL);
  }

  private toRoom(p: V3): V3 {
    const t = this.body.translation();
    const q = this.body.rotation();
    const v = new THREE.Vector3(p[0], p[1], p[2]).applyQuaternion(new THREE.Quaternion(q.x, q.y, q.z, q.w)); // prettier-ignore
    return [v.x + t.x, v.y + t.y, v.z + t.z];
  }
}

const vec = (v: readonly number[]) => ({ x: v[0]!, y: v[1]!, z: v[2]! });

/** The motor calls of Rapier's raw joint set, by joint and axis. */
interface RawJoints {
  jointConfigureMotorModel(handle: number, axis: number, model: number): void;
  jointConfigureMotorPosition(handle: number, axis: number, target: number, stiffness: number, damping: number): void; // prettier-ignore
  jointSetMotorMaxForce(handle: number, axis: number, most: number): void;
}
