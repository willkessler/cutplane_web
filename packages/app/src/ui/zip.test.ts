import { describe, expect, it } from 'vitest';
import { unzip, withZipsOpened } from './zip.ts';

const enc = new TextEncoder();

async function deflate(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const s = new Blob([data]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

/** A zip of the entries, each stored or deflated (CRCs left 0: the reader doesn't check them). */
async function zipOf(
  entries: [path: string, data: string | Uint8Array<ArrayBuffer>, deflated?: boolean][],
): Promise<Blob> {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [path, content, deflated] of entries) {
    const raw = typeof content === 'string' ? enc.encode(content) : content;
    const data = deflated ? await deflate(raw) : raw;
    const name = enc.encode(path);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(8, deflated ? 8 : 0, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, raw.length, true);
    local.setUint16(26, name.length, true);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(10, deflated ? 8 : 0, true);
    c.setUint32(20, data.length, true);
    c.setUint32(24, raw.length, true);
    c.setUint16(28, name.length, true);
    c.setUint32(42, offset, true);
    parts.push(new Uint8Array(local.buffer), name, data);
    central.push(new Uint8Array(c.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const size = central.reduce((n, p) => n + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)] as BlobPart[]);
}

describe('a zip dropped or opened (new)', () => {
  it('opens as its files, stored or deflated, by their own names; folders and macOS forks left out', async () => {
    const zip = await zipOf([
      ['Archive/', ''],
      ['Archive/T240.dae', '<COLLADA/>'.repeat(50), true],
      ['Archive/mount.dae', '<COLLADA>mount</COLLADA>'],
      ['__MACOSX/Archive/._T240.dae', 'fork'],
      ['Archive/.DS_Store', 'x'],
    ]);
    const files = await unzip(zip);
    expect(files.map((f) => f.name)).toEqual(['T240.dae', 'mount.dae']);
    expect(await files[0]!.text()).toBe('<COLLADA/>'.repeat(50));
    expect(await files[1]!.text()).toBe('<COLLADA>mount</COLLADA>');
  });

  it('opens a zip in a zip, and passes other files through', async () => {
    const inner = new Uint8Array(
      await (await zipOf([['model.obj', 'v 0 0 0', true]])).arrayBuffer(),
    );
    const outer = new File([await zipOf([['parts.zip', inner], ['model.mtl', 'newmtl a']])], 'drop.zip'); // prettier-ignore
    const files = await withZipsOpened([outer, new File(['x'], 'tetra.stl')]);
    expect(files.map((f) => f.name)).toEqual(['model.obj', 'model.mtl', 'tetra.stl']);
  });

  it("says a file that isn't a zip isn't", async () => {
    await expect(unzip(new Blob(['hello']), 'x.zip')).rejects.toThrow('x.zip: not a zip file');
  });
});
