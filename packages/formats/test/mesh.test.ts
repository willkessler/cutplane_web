import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Document, WebIO } from '@gltf-transform/core';
import validator from 'gltf-validator';
import {
  createCube,
  createCubeHole,
  createObject,
  mat4,
  preorder,
  validate,
  volume,
  type CutObject,
} from '@cutplane/kernel';
import {
  fitImport,
  fitToRoom,
  holesClosed,
  meshFaces,
  readCut,
  readDae,
  readGltf,
  readObj,
  readStl,
  roomBox,
  writeGlb,
  writeObj,
  writeStl,
} from '../src/index.ts';
import { REPO, read } from './files.ts';

const sample = (name: string) => readCut(read(join(REPO, 'assets/samples', name))).doc.roots;

/** Every vertex of a tree's faces in the room, sorted. */
function roomPoints(roots: readonly CutObject[]): number[][] {
  const out: number[][] = [];
  for (const o of preorder(roots)) {
    if (meshFaces(o).length === 0) continue; // a grouper's point
    for (const v of o.brep.vertices()) {
      const [x, y, z] = o.brep.vertexPos(v);
      out.push([...mat4.transformPoint(o.xform, x, y, z)]);
    }
  }
  return out.sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!);
}

/** Each point of `a` has one of `b` within `tol` (vertices read back go onto the 1/256 grid), and back. */
function samePoints(a: number[][], b: number[][], tol = 0.004): void {
  const near = (p: number[], qs: number[][]) =>
    qs.some(
      (q) =>
        Math.abs(p[0]! - q[0]!) <= tol &&
        Math.abs(p[1]! - q[1]!) <= tol &&
        Math.abs(p[2]! - q[2]!) <= tol,
    );
  expect(a.filter((p) => !near(p, b))).toEqual([]);
  expect(b.filter((p) => !near(p, a))).toEqual([]);
}

/** Volume in the room (objects may be scaled by their xforms), from their faces' triangles. */
const totalVolume = (roots: readonly CutObject[]) => {
  let v = 0;
  for (const o of preorder(roots))
    for (const f of meshFaces(o)) {
      const all = f.loops.flat();
      for (const [a, b, c] of f.triangles) {
        const [p, q, r] = [all[a]!, all[b]!, all[c]!];
        v += (p[0] * (q[1] * r[2] - q[2] * r[1]) - p[1] * (q[0] * r[2] - q[2] * r[0]) + p[2] * (q[0] * r[1] - q[1] * r[0])) / 6; // prettier-ignore
      }
    }
  return v;
};
const faces = (roots: readonly CutObject[]) =>
  [...preorder(roots)].reduce((s, o) => s + o.brep.numFaces, 0);
const errors = (roots: readonly CutObject[]) =>
  [...preorder(roots)].flatMap((o) => validate(o.brep).issues.filter((i) => i.severity === 'error').map((i) => i.code)); // prettier-ignore

const cube = () =>
  createObject(createCube(200, 100, 50), { name: 'brick', color: [200, 40, 40], xform: mat4.translation(-100, 0, 30) }); // prettier-ignore
const holed = () => createObject(createCubeHole(), { name: 'frame', color: [40, 120, 200] });

describe('OBJ', () => {
  it('a cube goes out as six quads and comes back the same solid', () => {
    const text = writeObj([cube()]);
    expect(text.match(/^f /gm)).toHaveLength(6);
    expect(text).toMatch(/^o brick$/m);
    const [back] = readObj(text);
    expect(back!.name).toBe('brick');
    expect(back!.brep.numFaces).toBe(6);
    expect(back!.brep.numVertices).toBe(8);
    expect(back!.color).toEqual([200, 40, 40]);
    expect(volume(back!.brep)).toBeCloseTo(200 * 100 * 50);
    samePoints(roomPoints([back!]), roomPoints([cube()]));
    expect(errors([back!])).toEqual([]);
  });

  it('a face with a hole goes out as triangles and comes back one face with its hole', () => {
    const o = holed();
    const [back] = readObj(writeObj([o]));
    expect(back!.brep.numFaces).toBe(o.brep.numFaces);
    expect(back!.brep.numLoops).toBe(o.brep.numLoops);
    expect(volume(back!.brep)).toBeCloseTo(volume(o.brep));
    expect(errors([back!])).toEqual([]);
  });

  it.each(['discovery.cut', 'stapler.cut', 'chair.cut', 'eaten-sphere.cut', 'lamp.cut'])(
    '%s round-trips: same points, same volume, no more faces',
    (name) => {
      const roots = sample(name);
      const back = readObj(writeObj(roots));
      samePoints(roomPoints(back), roomPoints(roots));
      // Within what putting vertices on the 1/256 grid moves.
      expect(Math.abs(totalVolume(back) - totalVolume(roots))).toBeLessThan(
        Math.abs(totalVolume(roots)) * 1e-4,
      );
      // OBJ has no holes: a face with one goes as triangles, which join again unless it's bent.
      const split = [...preorder(roots)].flatMap(meshFaces).filter((f) => f.loops.length > 1);
      const most = faces(roots) + split.reduce((n, f) => n + f.triangles.length - 1, 0);
      expect(faces(back)).toBeLessThanOrEqual(most);
      expect(errors(back).length).toBeLessThanOrEqual(errors(roots).length);
    },
  );

  it('reads n-gons, negative indices, v/vt/vn references and colours from an .mtl', () => {
    const text = [
      'mtllib a.mtl',
      'o tri',
      'v 0 0 0',
      'v 10 0 0',
      'v 0 10 0',
      'v 0 0 10',
      'usemtl red',
      'f 1/1/1 3/2/1 2/3/1',
      'f -4 -3 -1',
      'f 1//1 4//1 3//1',
      'f 2 3 4',
    ].join('\n');
    const [o] = readObj(text, new Map([['red', [255, 0, 0]]]));
    expect(o!.brep.numFaces).toBe(4);
    expect(o!.color).toEqual([255, 0, 0]);
    expect(volume(o!.brep)).toBeCloseTo(1000 / 6);
  });
});

describe('STL', () => {
  it('binary: a cube goes out as twelve triangles and comes back six faces', () => {
    const bytes = writeStl([cube()]);
    expect(bytes.length).toBe(84 + 50 * 12);
    const [back] = readStl(bytes);
    expect(back!.brep.numFaces).toBe(6);
    expect(volume(back!.brep)).toBeCloseTo(200 * 100 * 50, 1);
    samePoints(roomPoints([back!]), roomPoints([cube()]));
  });

  it.each(['discovery.cut', 'staple.cut', 'chair.cut'])(
    '%s round-trips (float32 positions)',
    (name) => {
      const roots = sample(name);
      const back = readStl(writeStl(roots));
      expect(back).toHaveLength(1);
      expect(Math.abs(totalVolume(back) - totalVolume(roots))).toBeLessThan(
        Math.abs(totalVolume(roots)) * 1e-4,
      );
    },
  );

  it('reads ASCII STL, a solid per block', () => {
    const tri = (a: string, b: string, c: string) =>
      `facet normal 0 0 0\nouter loop\nvertex ${a}\nvertex ${b}\nvertex ${c}\nendloop\nendfacet`;
    const tet = (n: string, o: number) => {
      const p = (x: number, y: number, z: number) => `${x + o} ${y} ${z}`;
      return [
        `solid ${n}`,
        tri(p(0, 0, 0), p(0, 10, 0), p(10, 0, 0)),
        tri(p(0, 0, 0), p(10, 0, 0), p(0, 0, 10)),
        tri(p(0, 0, 0), p(0, 0, 10), p(0, 10, 0)),
        tri(p(10, 0, 0), p(0, 10, 0), p(0, 0, 10)),
        `endsolid ${n}`,
      ].join('\n');
    };
    const objs = readStl(new TextEncoder().encode(`${tet('a', 0)}\n${tet('b', 50)}\n`));
    expect(objs.map((o) => o.name)).toEqual(['a', 'b']);
    for (const o of objs) expect(volume(o.brep)).toBeCloseTo(1000 / 6);
    // An STL's up is Z, the room's Y: the corner at z 10 is 10 up.
    const top = Math.max(...roomPoints([objs[0]!]).map((p) => p[1]!));
    expect(top).toBeCloseTo(10);
  });

  it('writes Z up, so a printer stands it up', () => {
    const bytes = writeStl([cube()]);
    const dv = new DataView(bytes.buffer);
    const zs: number[] = [];
    for (let i = 0; i < 12; i++)
      for (let k = 0; k < 3; k++) zs.push(dv.getFloat32(84 + 50 * i + 12 + 12 * k + 8, true));
    const ys = roomPoints([cube()]).map((p) => p[1]!);
    expect(Math.max(...zs) - Math.min(...zs)).toBeCloseTo(Math.max(...ys) - Math.min(...ys), 3);
  });
});

describe('glTF', () => {
  it('a GLB is valid glTF 2.0 (the Khronos validator finds no errors)', async () => {
    const glb = await writeGlb(sample('discovery.cut'), 'Discovery');
    const report = await validator.validateBytes(glb);
    expect(report.issues.messages.filter((m: { severity: number }) => m.severity === 0)).toEqual(
      [],
    );
    expect(report.info.totalTriangleCount).toBeGreaterThan(0);
  });

  it('round-trips a group: names, nesting, colours (face colours too) and room positions', async () => {
    const parent = cube();
    const child = holed();
    child.xform = mat4.translation(0, 200, -100);
    child.invXform = mat4.invert(child.xform)!;
    child.parent = parent;
    parent.children.push(child);
    const f = child.brep.faces()[0]!;
    child.brep.faceColors.set(f, [10, 200, 10]);
    const back = await readGltf(await writeGlb([parent]));
    expect(back).toHaveLength(1);
    expect(back[0]!.name).toBe('brick');
    expect(back[0]!.children.map((c) => c.name)).toEqual(['frame']);
    expect(back[0]!.children[0]!.linked).toBe(false);
    expect(back[0]!.color).toEqual([200, 40, 40]);
    const kid = back[0]!.children[0]!;
    expect(kid.color).toEqual([40, 120, 200]);
    expect([...kid.brep.faceColors.values()]).toEqual([[10, 200, 10]]);
    expect(kid.brep.numFaces).toBe(child.brep.numFaces);
    samePoints(roomPoints(back), roomPoints([parent]));
    // Placed where they were: the objects keep their origins.
    expect([...back[0]!.xform.slice(12, 15)].map((v) => Math.round(v))).toEqual([-100, 0, 30]);
  });

  it.each(['discovery.cut', 'stapler.cut', 'floor-fan.cut'])('%s round-trips', async (name) => {
    const roots = sample(name);
    const back = await readGltf(await writeGlb(roots));
    // Every object comes back, groupers too (a lone one holding nothing is passed over).
    const kept = [...preorder(roots)].filter(
      (o) => meshFaces(o).length > 0 || o.children.length >= 2,
    );
    expect([...preorder(back)].length).toBe(kept.length);
    expect(back.length).toBe(roots.filter((o) => kept.includes(o)).length);
    expect(Math.abs(totalVolume(back) - totalVolume(roots))).toBeLessThan(
      Math.abs(totalVolume(roots)) * 1e-4,
    );
    // Face for face, bent ones too: each triangle says which face it's part of.
    const drawn = (rs: readonly CutObject[]) =>
      [...preorder(rs)].reduce((n, o) => n + meshFaces(o).length, 0);
    expect(drawn(back)).toBe(drawn(roots));
    samePoints(roomPoints(back), roomPoints(roots), 0.01);
  });

  it('reads nodes turned and scaled by other tools into the room (metres to millimetres)', async () => {
    const doc = new Document();
    const buf = doc.createBuffer();
    const pos = doc.createAccessor().setType('VEC3').setBuffer(buf).setArray(new Float32Array([0, 0, 0, 0.1, 0, 0, 0, 0.1, 0])); // prettier-ignore
    const mesh = doc
      .createMesh('m')
      .addPrimitive(doc.createPrimitive().setAttribute('POSITION', pos));
    const s = Math.SQRT1_2;
    const turned = doc.createNode('turned').setMesh(mesh).setRotation([0, 0, s, s]).setScale([2, 2, 2]).setTranslation([0.5, 0, 0]); // prettier-ignore
    const sheared = doc.createNode('stretched').setMesh(mesh).setScale([1, 3, 1]);
    doc.createScene().addChild(doc.createNode('empty').addChild(turned)).addChild(sheared);
    const glb = await new WebIO().writeBinary(doc);
    const [a, b] = await readGltf(glb);
    // The empty node has no mesh: its child comes up to the top.
    expect([a!.name, b!.name]).toEqual(['turned', 'stretched']);
    samePoints(roomPoints([a!]), [
      [300, 0, 0],
      [500, 0, 0],
      [500, 200, 0],
    ]);
    samePoints(roomPoints([b!]), [
      [0, 0, 0],
      [0, 300, 0],
      [100, 0, 0],
    ]);
  });
});

describe('meshes that are not solids', () => {
  const V = [
    'v 0 0 0',
    'v 1 0 0',
    'v 1 1 0',
    'v 0 1 0',
    'v 0 0 1',
    'v 1 0 1',
    'v 1 1 1',
    'v 0 1 1',
  ];
  const SIDES = ['f 1 2 6 5', 'f 1 4 3 2', 'f 5 6 7 8', 'f 1 5 8 4', 'f 2 3 7 6'];

  it('a box with no lid has its hole closed: a solid again', () => {
    const [o] = readObj([...V, ...SIDES].join('\n'));
    expect(holesClosed.get(o!)).toBe(1);
    const r = validate(o!.brep);
    expect(r.closedManifold).toBe(true);
    expect(o!.brep.numFaces).toBe(6);
    expect(volume(o!.brep)).toBeCloseTo(1);
  });

  it('a lid in two halves whose middle corners sit on the sides (T-junctions) is stitched shut', () => {
    const lid = ['v 0.5 1 0', 'v 0.5 1 1', 'f 4 8 10 9', 'f 9 10 7 3'];
    const [o] = readObj([...V, ...SIDES, ...lid].join('\n'));
    expect(holesClosed.get(o!)).toBeUndefined();
    expect(validate(o!.brep).closedManifold).toBe(true);
    expect(volume(o!.brep)).toBeCloseTo(1);
  });

  it('a single sheet becomes a thin solid; a bent one is closed with triangles', () => {
    const [flat] = readObj(
      ['v 0 0 0', 'v 10 0 0', 'v 10 10 0', 'v 0 10 0', 'f 1 2 3 4'].join('\n'),
    );
    expect(validate(flat!.brep).closedManifold).toBe(true);
    expect(flat!.brep.numFaces).toBe(2);
    // A strip folded along its middle: its outline isn't flat.
    const bent = [
      'v 0 0 0',
      'v 10 0 0',
      'v 10 10 5',
      'v 0 10 5',
      'v 10 20 0',
      'v 0 20 0',
      'f 1 2 3 4',
      'f 4 3 5 6',
    ];
    const [o] = readObj(bent.join('\n'));
    expect(validate(o!.brep).closedManifold).toBe(true);
    expect(o!.brep.numFaces).toBeGreaterThan(2);
  });
});

describe('glTF colours from textures', () => {
  it('each triangle takes the texel under its middle, times the material colour', async () => {
    const doc = new Document();
    const buf = doc.createBuffer();
    // Two triangles side by side, the left one on the texture's left half, the right on its right.
    const pos = [0, 0, 0, 0.1, 0, 0, 0, 0.1, 0, 0.1, 0, 0, 0.2, 0, 0, 0.1, 0.1, 0];
    const uv = [0.1, 0.5, 0.2, 0.5, 0.1, 0.4, 0.8, 0.5, 0.9, 0.5, 0.8, 0.4];
    const acc = (type: 'VEC2' | 'VEC3', a: number[]) => doc.createAccessor().setType(type).setBuffer(buf).setArray(new Float32Array(a)); // prettier-ignore
    const tex = doc
      .createTexture('palette')
      .setImage(new Uint8Array([1, 2, 3]))
      .setMimeType('image/png');
    const mat = doc.createMaterial('m').setBaseColorTexture(tex).setBaseColorFactor([1, 1, 1, 1]);
    const prim = doc.createPrimitive().setAttribute('POSITION', acc('VEC3', pos)).setAttribute('TEXCOORD_0', acc('VEC2', uv)).setMaterial(mat); // prettier-ignore
    doc.createScene().addChild(doc.createNode('two').setMesh(doc.createMesh().addPrimitive(prim)));
    const glb = await new WebIO().writeBinary(doc);
    // A 2 × 1 image: red, then blue (the decoder is the browser's; here, a stand-in).
    const decode = async () => ({ width: 2, height: 1, data: [255, 0, 0, 255, 0, 0, 255, 255] });
    const [o] = await readGltf(glb, {}, decode);
    const colors = o!.brep.faces().map((f) => o!.brep.faceColors.get(f) ?? o!.color);
    // (Each triangle is a sheet, closed into a thin solid: two faces each.)
    expect([...new Set(colors.map((c) => c.join(',')))].sort()).toEqual(['0,0,255', '255,0,0']);
    // Without a decoder, the material's own colour.
    const [plain] = await readGltf(glb);
    expect(plain!.color).toEqual([255, 255, 255]);
  });
});

describe('COLLADA', () => {
  // A unit cube as six quads (wound outward), in inches with Z up, red, placed by a node
  // that moves it 10 along x and doubles it; and a library node instanced twice, as a group.
  const cube = `<?xml version="1.0" encoding="utf-8"?>
<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1">
  <asset><unit name="inch" meter="0.0254"/><up_axis>Z_UP</up_axis></asset>
  <!-- a comment, <with> markup in it -->
  <library_effects><effect id="red-fx"><profile_COMMON><technique sid="common">
    <lambert><diffuse><color>1 0 0 1</color></diffuse></lambert>
  </technique></profile_COMMON></effect></library_effects>
  <library_materials><material id="red" name="Red &amp; shiny"><instance_effect url="#red-fx"/></material></library_materials>
  <library_geometries><geometry id="g" name="cube"><mesh>
    <source id="g-pos"><float_array id="g-arr" count="24">0 0 0 1 0 0 1 1 0 0 1 0 0 0 1 1 0 1 1 1 1 0 1 1</float_array>
      <technique_common><accessor source="#g-arr" count="8" stride="3"/></technique_common></source>
    <vertices id="g-v"><input semantic="POSITION" source="#g-pos"/></vertices>
    <polylist count="6" material="m">
      <input semantic="VERTEX" source="#g-v" offset="0"/>
      <vcount>4 4 4 4 4 4</vcount>
      <p>0 3 2 1 4 5 6 7 0 1 5 4 2 3 7 6 0 4 7 3 1 2 6 5</p>
    </polylist>
  </mesh></geometry></library_geometries>
  <library_nodes><node id="part" name="part"><instance_geometry url="#g"/></node></library_nodes>
  <library_visual_scenes><visual_scene id="s">
    <node id="n" name="block">
      <translate>10 0 0</translate><scale>2 2 2</scale>
      <instance_geometry url="#g"><bind_material><technique_common>
        <instance_material symbol="m" target="#red"/>
      </technique_common></bind_material></instance_geometry>
    </node>
    <node name="pair">
      <node><translate>-20 0 0</translate><instance_node url="#part"/></node>
      <node><matrix>1 0 0 -30  0 1 0 0  0 0 1 0  0 0 0 1</matrix><instance_node url="#part"/></node>
    </node>
  </visual_scene></library_visual_scenes>
  <scene><instance_visual_scene url="#s"/></scene>
</COLLADA>`;

  it("reads nodes placed, scaled and instanced, in its units (inches) into millimetres, Z up as the room's Y", () => {
    const [block, pair] = readDae(cube);
    expect(block!.name).toBe('block');
    expect(block!.brep.numFaces).toBe(6);
    expect(block!.color).toEqual([255, 0, 0]);
    expect(volume(block!.brep) / (2 * 25.4) ** 3).toBeCloseTo(1, 3); // (on the grid)
    const b = roomBox([block!])!;
    expect(b.lo).toEqual([254, 0, -50.8].map((v) => expect.closeTo(v, 1)));
    expect(b.hi).toEqual([304.8, 50.8, 0].map((v) => expect.closeTo(v, 1)));
    // The node holding two instances of a library node comes in as their group.
    expect(pair!.children).toHaveLength(2);
    const p = roomBox(pair!.children)!;
    expect(p.lo[0]).toBeCloseTo(-30 * 25.4, 0);
    expect(p.hi[0]).toBeCloseTo(-19 * 25.4, 0);
  });

  it('reads triangles, and turns the winding of a mirrored node so the solid stays outward', () => {
    const dae = cube
      .replace('<scale>2 2 2</scale>', '<scale>-1 1 1</scale><rotate>0 0 1 90</rotate>')
      .replace(/<node name="pair">[\s\S]*?<\/node>\s*<\/node>/, '');
    const [o] = readDae(dae);
    expect(volume(o!.brep) / 25.4 ** 3).toBeCloseTo(1, 3);
  });

  it("says what is wrong with a file that isn't COLLADA", () => {
    expect(() => readDae('<svg></svg>')).toThrow(/not a COLLADA file/);
  });
});

describe('fitting imports into the room', () => {
  const box = (w: number, x = 0) =>
    createObject(createCube(w, w, w), { xform: mat4.translation(x, 0, 0) });

  it('leaves what fits where it is', () => {
    const o = box(300, 50);
    expect(fitToRoom([o])).toBe(1);
    expect(o.xform[12]).toBe(50);
  });

  it('scales a model in metres or a small one up, and one too big for the room down, into the middle', () => {
    for (const o of [box(1), box(150), box(5000, 9000)]) {
      const s = fitToRoom([o]);
      expect(s).not.toBe(1);
      const r = roomBox([o])!;
      const size = r.hi[1]! - r.lo[1]!;
      expect(size).toBeCloseTo(765 * 0.6, 0);
      expect((r.lo[0]! + r.hi[0]!) / 2).toBeCloseTo(-0.5, 0);
    }
  });

  it('moves one that fits in size but lies outside the room into its middle, unscaled', () => {
    const o = box(300, 2000);
    expect(fitToRoom([o])).toBe(1);
    const r = roomBox([o])!;
    expect(r.hi[0]! - r.lo[0]!).toBeCloseTo(300);
    expect((r.lo[0]! + r.hi[0]!) / 2).toBeCloseTo(-0.5);
  });

  it('puts a later import in as the first was: the same size and place, not fitted on its own', () => {
    // A 111 mm tall part and a 70 mm wide mount, in the same millimetres about the
    // same origin, read one after the other: on its own the mount came in twice as big.
    const part = createObject(createCube(50, 111, 76), { xform: mat4.translation(-17, 11, -2) });
    const mount = createObject(createCube(70, 32, 10), { xform: mat4.translation(35, 16, 5) });
    const before = roomBox([mount])!;
    const first = fitImport([part]);
    expect(first.scale).toBeGreaterThan(4);
    const second = fitImport([mount], first);
    expect(second).toMatchObject({ scale: first.scale, offset: first.offset, kept: true });
    const w = roomBox([mount])!;
    expect(w.hi[0]! - w.lo[0]!).toBeCloseTo(70 * first.scale, 0);
    for (let k = 0; k < 3; k++)
      expect(w.lo[k]!).toBeCloseTo(before.lo[k]! * first.scale + first.offset[k]!, 0);
  });

  it('puts one the kept fit would leave outside the room in its middle at that scale, and fits one too big for it afresh', () => {
    const keep = { scale: 4, offset: [0, 0, 0] as [number, number, number] };
    const far = box(50, 1000);
    expect(fitImport([far], keep)).toMatchObject({ scale: 4, kept: true });
    const r = roomBox([far])!;
    expect(r.hi[0]! - r.lo[0]!).toBeCloseTo(200, 0);
    expect((r.lo[0]! + r.hi[0]!) / 2).toBeCloseTo(-0.5, 0);
    const big = box(400);
    const fit = fitImport([big], keep);
    expect(fit.kept).toBeUndefined();
    expect(fit.scale).toBe(1);
  });
});
