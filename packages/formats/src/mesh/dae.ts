import type { CutObject, Rgb } from '@cutplane/kernel';
import type { V3 } from './faces.ts';
import { UNITS_PER_METRE } from './gltf.ts';
import { part, type MeshOptions } from './options.ts';
import { soupObjects, type Soup } from './polygonize.ts';

/**
 * COLLADA (.dae), as SketchUp, FreeCAD, Blender and many CAD tools write it:
 * the scene's nodes, turned, moved and scaled as the file has them, their
 * geometries' triangles and polygons, coloured by their materials' diffuse
 * colour. Read in the file's own units (its <unit>) into millimetres, with its
 * up (<up_axis>, Y unless it says) the room's up.
 * Read without DOMParser, which a worker hasn't: a small XML scanner below.
 */

interface El {
  name: string;
  attrs: Record<string, string>;
  kids: El[];
  text: string;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescape = (s: string) =>
  s.includes('&') ? s.replace(/&(amp|lt|gt|quot|apos);/g, (_, e: string) => ENTITIES[e]!) : s;
/** A name without its namespace prefix. */
const local = (n: string) => n.slice(n.indexOf(':') + 1);

const TAG = /<([^\s/>!?]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/y;
const ATTR = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

/** The element tree of an XML document (comments, declarations and processing instructions skipped). */
export function parseXml(xml: string): El {
  const root: El = { name: '#document', attrs: {}, kids: [], text: '' };
  const stack = [root];
  let i = 0;
  for (;;) {
    const lt = xml.indexOf('<', i);
    const top = stack[stack.length - 1]!;
    if (lt > i) top.text += xml.slice(i, lt);
    if (lt < 0) break;
    if (xml.startsWith('<!--', lt)) {
      const e = xml.indexOf('-->', lt + 4);
      i = e < 0 ? xml.length : e + 3;
    } else if (xml.startsWith('<![CDATA[', lt)) {
      const e = xml.indexOf(']]>', lt + 9);
      top.text += xml.slice(lt + 9, e < 0 ? xml.length : e);
      i = e < 0 ? xml.length : e + 3;
    } else if (xml[lt + 1] === '?' || xml[lt + 1] === '!') {
      const e = xml.indexOf('>', lt);
      i = e < 0 ? xml.length : e + 1;
    } else if (xml[lt + 1] === '/') {
      const e = xml.indexOf('>', lt);
      if (stack.length > 1) stack.pop();
      i = e < 0 ? xml.length : e + 1;
    } else {
      TAG.lastIndex = lt;
      const m = TAG.exec(xml);
      if (!m) throw new Error(`not well-formed XML near character ${lt}`);
      const el: El = { name: local(m[1]!), attrs: {}, kids: [], text: '' };
      for (const a of m[2]!.matchAll(ATTR)) el.attrs[local(a[1]!)] = unescape(a[2] ?? a[3] ?? '');
      top.kids.push(el);
      if (!m[3]) stack.push(el);
      i = TAG.lastIndex;
    }
  }
  return root;
}

const kid = (e: El | undefined, name: string) => e?.kids.find((k) => k.name === name);
const kidsOf = (e: El | undefined, name: string) => e?.kids.filter((k) => k.name === name) ?? [];
const numbers = (s: string): number[] => {
  const t = s.trim();
  return t ? t.split(/\s+/).map(Number) : [];
};
/** The id a url (#id) points to. */
const ref = (url: string | undefined) => (url?.startsWith('#') ? url.slice(1) : (url ?? ''));

/** A 4×4 matrix, rows one after another, for column vectors (COLLADA's own order). */
type M4 = number[];
const IDENTITY: M4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function mul(a: M4, b: M4): M4 {
  const out = new Array<number>(16).fill(0);
  for (let r = 0; r < 4; r++)
    for (let c = 0; c < 4; c++)
      for (let k = 0; k < 4; k++) out[r * 4 + c]! += a[r * 4 + k]! * b[k * 4 + c]!;
  return out;
}
const apply = (m: M4, x: number, y: number, z: number): V3 => [
  m[0]! * x + m[1]! * y + m[2]! * z + m[3]!,
  m[4]! * x + m[5]! * y + m[6]! * z + m[7]!,
  m[8]! * x + m[9]! * y + m[10]! * z + m[11]!,
];
const det3 = (m: M4) =>
  m[0]! * (m[5]! * m[10]! - m[6]! * m[9]!) -
  m[1]! * (m[4]! * m[10]! - m[6]! * m[8]!) +
  m[2]! * (m[4]! * m[9]! - m[5]! * m[8]!);

/** A node's own transform: its <matrix>, <translate>, <rotate> and <scale> elements, in order. */
function nodeMatrix(node: El): M4 {
  let m = IDENTITY;
  for (const k of node.kids) {
    const v = numbers(k.text);
    let t: M4 | null = null;
    if (k.name === 'matrix' && v.length >= 16) t = v.slice(0, 16);
    else if (k.name === 'translate' && v.length >= 3)
      t = [1, 0, 0, v[0]!, 0, 1, 0, v[1]!, 0, 0, 1, v[2]!, 0, 0, 0, 1];
    else if (k.name === 'scale' && v.length >= 3)
      t = [v[0]!, 0, 0, 0, 0, v[1]!, 0, 0, 0, 0, v[2]!, 0, 0, 0, 0, 1];
    else if (k.name === 'rotate' && v.length >= 4) {
      const len = Math.hypot(v[0]!, v[1]!, v[2]!);
      if (len > 0) {
        const [x, y, z] = [v[0]! / len, v[1]! / len, v[2]! / len];
        const a = (v[3]! * Math.PI) / 180;
        const c = Math.cos(a);
        const s = Math.sin(a);
        const d = 1 - c;
        t = [
          c + x * x * d, x * y * d - z * s, x * z * d + y * s, 0,
          y * x * d + z * s, c + y * y * d, y * z * d - x * s, 0,
          z * x * d - y * s, z * y * d + x * s, c + z * z * d, 0,
          0, 0, 0, 1,
        ]; // prettier-ignore
      }
    }
    if (t) m = mul(m, t);
  }
  return m;
}

/** Reads a COLLADA file into objects: a node with geometry an object, one holding several a group. */
export function readDae(text: string, opts: MeshOptions = {}): CutObject[] {
  const doc = parseXml(text);
  const collada = doc.kids.find((k) => k.name === 'COLLADA');
  if (!collada) throw new Error('not a COLLADA file (no <COLLADA> element)');
  opts.progress?.(0.25);

  // Everything with an id, to follow the file's #references by.
  const byId = new Map<string, El>();
  const index = (e: El) => {
    if (e.attrs.id) byId.set(e.attrs.id, e);
    for (const k of e.kids) index(k);
  };
  index(collada);

  // Its units into millimetres, and its up into the room's (Y).
  const asset = kid(collada, 'asset');
  const metre = Number(kid(asset, 'unit')?.attrs.meter ?? 1);
  const scale = (Number.isFinite(metre) && metre > 0 ? metre : 1) * UNITS_PER_METRE;
  const up = kid(asset, 'up_axis')?.text.trim();
  // Z up: (x, y, z) → (x, z, −y), as an STL's; X up: (x, y, z) → (−y, x, z).
  const toRoom: M4 =
    up === 'Z_UP'
      ? [scale, 0, 0, 0, 0, 0, scale, 0, 0, -scale, 0, 0, 0, 0, 0, 1]
      : up === 'X_UP'
        ? [0, -scale, 0, 0, scale, 0, 0, 0, 0, 0, scale, 0, 0, 0, 0, 1]
        : [scale, 0, 0, 0, 0, scale, 0, 0, 0, 0, scale, 0, 0, 0, 0, 1];

  // A material's colour: its effect's diffuse colour (none when it's a texture).
  const colours = new Map<string, Rgb | null>();
  const colourOf = (materialId: string): Rgb | null => {
    if (colours.has(materialId)) return colours.get(materialId)!;
    const effect = byId.get(ref(kid(byId.get(materialId), 'instance_effect')?.attrs.url));
    const technique = kid(kid(effect, 'profile_COMMON'), 'technique');
    const shading = technique?.kids.find((k) => ['phong', 'lambert', 'blinn', 'constant'].includes(k.name)); // prettier-ignore
    const v = numbers(
      kid(kid(shading, 'diffuse') ?? kid(shading, 'emission'), 'color')?.text ?? '',
    );
    const c =
      v.length >= 3 && v.slice(0, 3).every(Number.isFinite)
        ? (v.slice(0, 3).map((x) => Math.round(Math.min(1, Math.max(0, x)) * 255)) as Rgb)
        : null;
    colours.set(materialId, c);
    return c;
  };

  // A source's values, read once however often they're used.
  const sources = new Map<El, { values: number[]; stride: number; offset: number }>();
  const sourceOf = (e: El | undefined) => {
    if (!e) return null;
    let s = sources.get(e);
    if (!s) {
      const accessor = kid(kid(e, 'technique_common'), 'accessor');
      s = {
        values: numbers(kid(e, 'float_array')?.text ?? ''),
        stride: Number(accessor?.attrs.stride ?? 3) || 3,
        offset: Number(accessor?.attrs.offset ?? 0) || 0,
      };
      sources.set(e, s);
    }
    return s;
  };

  /** A geometry instanced under world matrix `m`, its primitives added to `soup`. */
  const addGeometry = (soup: Soup, inst: El, m: M4) => {
    const mesh = kid(byId.get(ref(inst.attrs.url)), 'mesh');
    if (!mesh) return;
    // The file's material symbols, bound to its materials.
    const bound = new Map<string, string>();
    for (const im of kid(kid(inst, 'bind_material'), 'technique_common')?.kids ?? [])
      if (im.name === 'instance_material') bound.set(im.attrs.symbol ?? '', ref(im.attrs.target));
    const flip = det3(m) < 0;
    for (const prim of mesh.kids) {
      if (!['triangles', 'polylist', 'polygons', 'trifans', 'tristrips'].includes(prim.name))
        continue;
      const inputs = kidsOf(prim, 'input');
      const stride = Math.max(0, ...inputs.map((i) => Number(i.attrs.offset ?? 0))) + 1;
      const vertex = inputs.find((i) => i.attrs.semantic === 'VERTEX');
      if (!vertex) continue;
      const vertices = byId.get(ref(vertex.attrs.source));
      const posInput = kidsOf(vertices, 'input').find((i) => i.attrs.semantic === 'POSITION');
      const src = sourceOf(byId.get(ref(posInput?.attrs.source)));
      if (!src) continue;
      const vOffset = Number(vertex.attrs.offset ?? 0);
      const symbol = prim.attrs.material;
      const colour = symbol ? colourOf(bound.get(symbol) ?? symbol) : null;
      // Each of the source's points once in the soup, however many corners share it.
      const at = new Map<number, number>();
      const point = (p: number[], corner: number): number => {
        const k = p[corner * stride + vOffset]!;
        let n = at.get(k);
        if (n === undefined) {
          const b = src.offset + k * src.stride;
          const v = src.values;
          n = soup.positions.push(apply(m, v[b]!, v[b + 1]!, v[b + 2]!)) - 1;
          at.set(k, n);
        }
        return n;
      };
      const polygon = (ring: number[]) => {
        if (new Set(ring).size < 3) return;
        soup.polygons.push(flip ? ring.reverse() : ring);
        soup.colors!.push(colour);
      };
      const corners = (p: number[]) => Math.floor(p.length / stride);
      if (prim.name === 'triangles') {
        const p = numbers(kid(prim, 'p')?.text ?? '');
        for (let c = 0; c + 2 < corners(p); c += 3)
          polygon([point(p, c), point(p, c + 1), point(p, c + 2)]);
      } else if (prim.name === 'polylist') {
        const p = numbers(kid(prim, 'p')?.text ?? '');
        let c = 0;
        for (const n of numbers(kid(prim, 'vcount')?.text ?? '')) {
          if (c + n > corners(p)) break;
          polygon(Array.from({ length: n }, (_, i) => point(p, c + i)));
          c += n;
        }
      } else {
        // One <p> a polygon, fan or strip (a <ph>'s outline its <p>; its holes left out).
        const ps = [...kidsOf(prim, 'p'), ...kidsOf(prim, 'ph').flatMap((ph) => kidsOf(ph, 'p'))];
        for (const pe of ps) {
          const p = numbers(pe.text);
          const n = corners(p);
          const idx = Array.from({ length: n }, (_, i) => point(p, i));
          if (prim.name === 'polygons') polygon(idx);
          else if (prim.name === 'trifans')
            for (let i = 1; i + 1 < n; i++) polygon([idx[0]!, idx[i]!, idx[i + 1]!]);
          else
            for (let i = 0; i + 2 < n; i++)
              polygon(i % 2 ? [idx[i + 1]!, idx[i]!, idx[i + 2]!] : [idx[i]!, idx[i + 1]!, idx[i + 2]!]); // prettier-ignore
        }
      }
    }
  };

  /** A node and what it holds, as soups: its geometry one, holding its child nodes' (as glTF's). */
  const walk = (node: El, parent: M4, depth: number): Soup[] => {
    if (depth > 64) return []; // a node that holds itself
    const m = mul(parent, nodeMatrix(node));
    const kids: Soup[] = [];
    for (const k of node.kids) {
      if (k.name === 'node') kids.push(...walk(k, m, depth + 1));
      else if (k.name === 'instance_node') {
        const n = byId.get(ref(k.attrs.url));
        if (n) kids.push(...walk(n, m, depth + 1));
      }
    }
    const name = node.attrs.name || node.attrs.id || null;
    const soup: Soup = { name, positions: [], polygons: [], colors: [] };
    for (const g of kidsOf(node, 'instance_geometry')) addGeometry(soup, g, mul(toRoom, m));
    if (soup.polygons.length === 0) {
      // A node with no geometry that holds several is a group: it comes back with a grouper.
      if (kids.length < 2) return kids;
      return [{ name, positions: [], polygons: [], children: kids }];
    }
    soup.children = kids;
    return [soup];
  };

  const sceneUrl = kid(kid(collada, 'scene'), 'instance_visual_scene')?.attrs.url;
  const scene =
    byId.get(ref(sceneUrl)) ?? kid(kid(collada, 'library_visual_scenes'), 'visual_scene');
  const soups = kidsOf(scene, 'node').flatMap((n) => walk(n, IDENTITY, 0));
  opts.progress?.(0.4);
  return soupObjects(soups, { ...opts, progress: part(opts.progress, 0.4, 1) });
}
