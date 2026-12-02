/**
 * New here: a .zip (or a .kmz, SketchUp's and Google Earth's zip of a COLLADA
 * model) dropped or opened opens as its files would, as a folder does: a model
 * and its .mtl, .bin and textures sent as one zip come in together.
 * Read here, with the browser's own inflate (DecompressionStream's
 * deflate-raw): the zip's central directory names its files, each stored or
 * deflated.
 */

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

/** Whether a file is a zip to open, by its name. */
export const isZip = (name: string) => /\.(zip|kmz)$/i.test(name);

/** Folders zips carry that aren't the model's: macOS's resource forks, hidden files. */
const skipped = (path: string) =>
  path.endsWith('/') || path.startsWith('__MACOSX/') || path.split('/').pop()!.startsWith('.');

async function inflate(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const out = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(out).arrayBuffer());
}

/** The files in a zip, each by its own name (its folders dropped, as a dropped folder's are). */
export async function unzip(zip: Blob, zipName = 'the zip'): Promise<File[]> {
  const b = new Uint8Array(await zip.arrayBuffer());
  const dv = new DataView(b.buffer);
  // The end record, at the end but for a comment of up to 64K.
  let end = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 0xffff); i--)
    if (dv.getUint32(i, true) === EOCD) {
      end = i;
      break;
    }
  if (end < 0) throw new Error(`${zipName}: not a zip file`);
  const count = dv.getUint16(end + 10, true);
  let at = dv.getUint32(end + 16, true);
  if (at === 0xffffffff || count === 0xffff)
    throw new Error(`${zipName}: a ZIP64 archive (over 4 GB or 65,535 files) can't be read`);
  const names = new TextDecoder();
  const out: File[] = [];
  for (let n = 0; n < count; n++) {
    if (at + 46 > b.length || dv.getUint32(at, true) !== CENTRAL)
      throw new Error(`${zipName}: its list of files is damaged`);
    const flags = dv.getUint16(at + 8, true);
    const method = dv.getUint16(at + 10, true);
    const size = dv.getUint32(at + 20, true);
    const nameLen = dv.getUint16(at + 28, true);
    const extraLen = dv.getUint16(at + 30, true);
    const commentLen = dv.getUint16(at + 32, true);
    const local = dv.getUint32(at + 42, true);
    const path = names.decode(b.subarray(at + 46, at + 46 + nameLen));
    at += 46 + nameLen + extraLen + commentLen;
    if (skipped(path)) continue;
    if (flags & 1) throw new Error(`${zipName}: ${path} is encrypted`);
    if (dv.getUint32(local, true) !== LOCAL) throw new Error(`${zipName}: ${path} is damaged`);
    const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
    const raw = b.slice(start, start + size);
    let data: Uint8Array<ArrayBuffer>;
    if (method === 0) data = raw;
    else if (method === 8) data = await inflate(raw);
    else throw new Error(`${zipName}: ${path} is compressed a way that can't be read (method ${method})`); // prettier-ignore
    out.push(new File([data], path.split('/').pop()!));
  }
  return out;
}

/** The files, any zips among them opened into theirs (a zip in a zip too). */
export async function withZipsOpened(files: readonly File[]): Promise<File[]> {
  const out: File[] = [];
  for (const f of files)
    if (isZip(f.name)) out.push(...(await withZipsOpened(await unzip(f, f.name))));
    else out.push(f);
  return out;
}
