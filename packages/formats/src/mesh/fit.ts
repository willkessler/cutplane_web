import { ROOM, preorder, snap, mat4, type CutObject } from '@cutplane/kernel';

/** The room box of objects and their descendants, or null if they have no vertices. */
export function roomBox(roots: readonly CutObject[]): { lo: number[]; hi: number[] } | null {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const o of preorder(roots))
    for (const v of o.brep.vertices()) {
      const [x, y, z] = o.brep.vertexPos(v);
      const p = mat4.transformPoint(o.xform, x, y, z);
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k]!, p[k]!);
        hi[k] = Math.max(hi[k]!, p[k]!);
      }
    }
  return lo[0]! <= hi[0]! ? { lo, hi } : null;
}

/** Imports smaller than this much of the room (a fish 160 units long) are scaled up to work on. */
const SMALL = 0.25;
/** Of the room, how much a model scaled to fit takes up. */
const FILL = 0.6;

/** How an import was put in the room: each point p of the files went to p * scale + offset. */
export interface Fit {
  scale: number;
  offset: [number, number, number];
  /** Whether it was the fit asked to be kept (the room's earlier import's), not one of its own. */
  kept?: boolean;
}

/**
 * Makes imported objects fit the room: left as they are when they fit and
 * aren't small, else scaled (uniformly) to take up most of it, or moved into
 * its middle.
 * Vertices then go onto the grid, as every committed vertex does. Returns the scale used.
 */
export function fitToRoom(roots: readonly CutObject[]): number {
  return fitImport(roots).scale;
}

/**
 * As fitToRoom, but given `keep` (the fit an earlier import into the room was
 * given) it is put in the same way when it can be, so parts drawn in the same
 * units, a mount and what it mounts, come in at the same size and, drawn about
 * the same origin, where they sit on one another: as they are when that fit
 * leaves them in the room, else at its scale in the room's middle. Only one too
 * big for the room at that scale is fitted on its own.
 */
export function fitImport(roots: readonly CutObject[], keep?: Fit | null): Fit {
  const box = roomBox(roots);
  if (!box) return { scale: 1, offset: [0, 0, 0] };
  const size = [0, 1, 2].map((k) => box.hi[k]! - box.lo[k]!);
  const room = [0, 1, 2].map((k) => ROOM.max[k]! - ROOM.min[k]!);
  const centre = [0, 1, 2].map((k) => (box.lo[k]! + box.hi[k]!) / 2);
  const middle = [0, 1, 2].map((k) => (ROOM.min[k]! + ROOM.max[k]!) / 2);
  const into = (s: number) => centre.map((c, k) => middle[k]! - c * s) as Fit['offset'];
  let fit: Fit;
  if (keep && size.every((d, k) => d * keep.scale <= room[k]! * 0.95)) {
    const inside = [0, 1, 2].every(
      (k) =>
        box.lo[k]! * keep.scale + keep.offset[k]! >= ROOM.min[k]! &&
        box.hi[k]! * keep.scale + keep.offset[k]! <= ROOM.max[k]!,
    );
    fit = { scale: keep.scale, offset: inside ? [...keep.offset] : into(keep.scale), kept: true };
  } else {
    const biggest = Math.max(...size);
    const inside = [0, 1, 2].every((k) => box.lo[k]! >= ROOM.min[k]! && box.hi[k]! <= ROOM.max[k]!);
    const small = biggest < SMALL * Math.min(...room);
    const fits = size.every((d, k) => d <= room[k]! * 0.95);
    const s = small || !fits ? Math.min(...size.map((d, k) => (d > 0 ? (room[k]! * FILL) / d : Infinity))) : 1; // prettier-ignore
    // Moved (and scaled) about its centre into the middle of the room, unless it was in already.
    fit = { scale: s, offset: inside && s === 1 ? [0, 0, 0] : into(s) };
  }
  const { scale: s, offset: t } = fit;
  for (const o of preorder(roots)) {
    const b = o.brep;
    for (const v of b.vertices()) {
      const [x, y, z] = b.vertexPos(v);
      b.setVertexPos(v, snap(x * s), snap(y * s), snap(z * s));
    }
    const m = o.xform.slice();
    for (let k = 0; k < 3; k++) m[12 + k] = snap(m[12 + k]! * s + t[k]!);
    o.xform = m;
    o.invXform = mat4.invert(m) ?? o.invXform;
  }
  return fit;
}
