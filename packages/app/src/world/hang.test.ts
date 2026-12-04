import { describe, expect, it } from 'vitest';
import { mat4 } from '@cutplane/kernel';
import { loadRapier } from './gravity.ts';
import { Hang, HangScene } from './hang.ts';
import type RAPIER from '@dimforge/rapier3d-compat';

type V3 = [number, number, number];

/** A box's corners (x y z …). */
function corners(lo: V3, hi: V3): Float32Array {
  const out: number[] = [];
  for (const x of [lo[0], hi[0]]) for (const y of [lo[1], hi[1]]) for (const z of [lo[2], hi[2]]) out.push(x, y, z); // prettier-ignore
  return Float32Array.from(out);
}

/** A box's twelve triangles (x y z × 3 a triangle), wound outward. */
function triangles(lo: V3, hi: V3): Float32Array {
  const p = (i: number): V3 => [
    i & 1 ? hi[0] : lo[0],
    i & 2 ? hi[1] : lo[1],
    i & 4 ? hi[2] : lo[2],
  ];
  const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]]; // prettier-ignore
  const out: number[] = [];
  for (const [a, b, c, d] of quads)
    out.push(...p(a!), ...p(b!), ...p(c!), ...p(a!), ...p(c!), ...p(d!));
  return Float32Array.from(out);
}

/** Points moved by a pose (row vectors). */
const placed = (pts: Float32Array, pose: Mat4Like): V3[] => {
  const out: V3[] = [];
  for (let i = 0; i < pts.length; i += 3)
    out.push(mat4.transformPoint(pose as never, pts[i]!, pts[i + 1]!, pts[i + 2]!) as V3);
  return out;
};
type Mat4Like = ArrayLike<number>;

/** A scene of these obstacles. */
function scene(R: typeof RAPIER, obstacles: Float32Array[]): HangScene {
  const sc = new HangScene(R);
  sc.sync(obstacles.map((t, i) => ({ id: i, key: [t], triangles: () => t })));
  return sc;
}

/** Runs it for `seconds` at 60 frames a second, the anchor carried `by` (spread over the time). */
function run(h: Hang, seconds: number, by: V3 = [0, 0, 0]): Mat4Like {
  const frames = Math.round(seconds * 60);
  let pose: Mat4Like = h.pose();
  for (let i = 0; i < frames; i++) {
    h.carry([by[0] / frames, by[1] / frames, by[2] / frames]);
    pose = h.step(1 / 60);
  }
  return pose;
}

// A block to put things on (its top at y = 0), and a plate 300 long, 20 thick, held by its top end.
const BLOCK = triangles([-200, -400, -100], [200, 0, 100]);
const PLATE = corners([300, -250, -50], [320, 50, 50]);
const TOP: V3 = [310, 50, 0];

describe('dangling among the other objects (new)', () => {
  it('hangs straight down from where it is held, held by a point', async () => {
    const R = await loadRapier();
    // Held off to one side of its top: it swings round until its middle is under the hold.
    const h = new Hang(scene(R, []), { parts: [PLATE], pivot: [300, 50, 40], hinge: null });
    const end = placed(PLATE, run(h, 4));
    const middle = [0, 1, 2].map((k) => end.reduce((s, p) => s + p[k]!, 0) / end.length);
    expect(Math.abs(middle[0]! - 300)).toBeLessThan(3);
    expect(Math.abs(middle[2]! - 40)).toBeLessThan(3);
    expect(middle[1]!).toBeLessThan(-90); // hanging below the hold
    expect(Math.hypot(...h.heldAt.map((v, k) => v - h.anchor[k]!))).toBeLessThan(3); // the spring is firm
    h.free();
  });

  it('carried up over a block and let down onto it as it goes, tips and lies flat on top', async () => {
    const R = await loadRapier();
    const h = new Hang(scene(R, [BLOCK]), { parts: [PLATE], pivot: TOP, hinge: null });
    run(h, 0.5);
    run(h, 1, [0, 350, 0]); // up, clear of the block's top
    run(h, 1, [-300, 0, 0]); // over it
    run(h, 1.5, [-150, -390, 0]); // down onto it, sliding on
    const end = placed(PLATE, run(h, 2));
    // Lying flat (it went down forward, the way it was carried, its far end out past the
    // block's edge): its corners all within a plate's thickness, and none over the block into it.
    const ys = end.map((p) => p[1]);
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(40);
    for (const p of end) if (Math.abs(p[0]) < 200) expect(p[1]).toBeGreaterThan(-2);
    h.free();
  });

  it('pushed down into a block, stops on it while the crosshair goes on; brought back, follows', async () => {
    const R = await loadRapier();
    const h = new Hang(scene(R, [BLOCK]), { parts: [PLATE], pivot: TOP, hinge: null });
    run(h, 0.5, [-310, 400, 0]); // hanging over the block
    run(h, 2, [0, -700, 0]); // pushed far down into it
    const end = placed(PLATE, h.pose());
    expect(Math.min(...end.map((p) => p[1]))).toBeGreaterThan(-3); // not through it
    expect(h.anchor[1] - h.heldAt[1]).toBeLessThan(-200); // the crosshair went on
    run(h, 2, [0, 900, 0]); // back up
    expect(Math.hypot(...h.heldAt.map((v, k) => v - h.anchor[k]!))).toBeLessThan(5);
    h.free();
  });

  it("passes through what it's already into as it's taken (not leaping out); once out, meets it again", async () => {
    const R = await loadRapier();
    const into = triangles([280, -100, -100], [400, 0, 100]); // the plate's lower half inside it
    const h = new Hang(scene(R, [into]), { parts: [PLATE], pivot: TOP, hinge: null });
    expect(h.overlapping).toBe(1);
    const end = placed(PLATE, run(h, 0.5));
    const was = placed(PLATE, mat4.identity());
    end.forEach((p, i) => expect(Math.hypot(...p.map((v, k) => v - was[i]![k]!))).toBeLessThan(5));
    expect(h.passing).toBe(1);
    // Lifted out of it, it's solid again: let back down, it stands on its top.
    run(h, 1, [0, 400, 0]);
    expect(h.passing).toBe(0);
    run(h, 1.5, [0, -400, 0]);
    const back = placed(PLATE, h.pose());
    expect(Math.min(...back.map((p) => p[1]))).toBeGreaterThan(-3);
    h.free();
  });

  it('keeps what it meets from one hold to the next: only what changed is built again', async () => {
    const R = await loadRapier();
    const into = triangles([280, -100, -100], [400, 0, 100]);
    const sc = new HangScene(R);
    const obstacles = [BLOCK, into].map((t, i) => ({ id: i, key: [t], triangles: () => t }));
    sc.sync(obstacles);
    expect(sc.built).toBe(2);
    // Taken already into one: it's out of the way for this hold only.
    const a = new Hang(sc, { parts: [PLATE], pivot: TOP, hinge: null });
    expect(a.overlapping).toBe(1);
    a.free();
    sc.sync(obstacles);
    expect(sc.built).toBe(2); // nothing built again
    const moved = triangles([1000, -100, -100], [1100, 0, 100]);
    sc.sync([obstacles[0]!, { id: 1, key: [moved], triangles: () => moved }]);
    expect(sc.built).toBe(3); // just the one that moved
    const b = new Hang(sc, { parts: [PLATE], pivot: TOP, hinge: null });
    expect(b.overlapping).toBe(0);
    b.free();
    sc.free();
  });

  it('held by an edge, swings only about it', async () => {
    const R = await loadRapier();
    // Held by its top edge along x, at a slant about z: it may not turn about z to hang straight.
    const tilt = mat4.rotationAbout(TOP, [0, 0, 1], 0.6);
    const pts = Float32Array.from(placed(PLATE, tilt).flat());
    const h = new Hang(scene(R, []), { parts: [pts], pivot: TOP, hinge: [1, 0, 0] });
    const pose = run(h, 3, [0, 0, 150]);
    // The hinge's direction is where it was.
    const e = mat4.transformPoint(pose as never, 1, 0, 0);
    const o = mat4.transformPoint(pose as never, 0, 0, 0);
    const d = [e[0]! - o[0]!, e[1]! - o[1]!, e[2]! - o[2]!];
    expect(d[0]).toBeGreaterThan(0.99);
    h.free();
  });
});
