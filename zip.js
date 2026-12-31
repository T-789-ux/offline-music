'use strict';
// Plain, uncompressed zip files: music does not shrink, and any computer can open the result.
const Zip = {
  table: Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; }),
  crc(bytes) { let c = 0xFFFFFFFF; for (let i = 0; i < bytes.length; i++) c = Zip.table[(c ^ bytes[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; },
  // entries: [{ name, blob }]. Reads one file at a time, so a big library does not fill the memory.
  async pack(entries, step = () => {}) {
    const parts = [], index = []; let at = 0, indexSize = 0;
    for (const [i, { name, blob }] of entries.entries()) {
      step(i, entries.length);
      const n = new TextEncoder().encode(name), crc = Zip.crc(new Uint8Array(await blob.arrayBuffer()));
      const both = v => { v.setUint16(2, 0x0800, true); v.setUint16(6, 0, true); v.setUint16(8, 0x21, true); v.setUint32(10, crc, true); v.setUint32(14, blob.size, true); v.setUint32(18, blob.size, true); v.setUint16(22, n.length, true); };
      const h = new DataView(new ArrayBuffer(30)); h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); both(new DataView(h.buffer, 4));
      const c = new DataView(new ArrayBuffer(46)); c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); both(new DataView(c.buffer, 6)); c.setUint32(42, at, true);
      parts.push(h.buffer, n, blob); index.push(c.buffer, n); at += 30 + n.length + blob.size; indexSize += 46 + n.length;
    }
    const e = new DataView(new ArrayBuffer(22)); e.setUint32(0, 0x06054b50, true); e.setUint16(8, entries.length, true); e.setUint16(10, entries.length, true); e.setUint32(12, indexSize, true); e.setUint32(16, at, true);
    return new Blob([...parts, ...index, e.buffer], { type: 'application/zip' });
  },
  // Returns a map of name to a function that reads that file.
  async open(blob) {
    const view = async (a, b) => new DataView(await blob.slice(a, b).arrayBuffer()), from = Math.max(0, blob.size - 65557), tail = await view(from, blob.size);
    let p = tail.byteLength - 22; while (p >= 0 && tail.getUint32(p, true) !== 0x06054b50) p--;
    if (p < 0) throw new Error('not a zip');
    const count = tail.getUint16(p + 10, true), start = tail.getUint32(p + 16, true), dir = await view(start, start + tail.getUint32(p + 12, true)), files = new Map();
    for (let i = 0, q = 0; i < count; i++) {
      if (dir.getUint32(q, true) !== 0x02014b50) throw new Error('damaged zip');
      const crc = dir.getUint32(q + 16, true), size = dir.getUint32(q + 20, true), nl = dir.getUint16(q + 28, true), at = dir.getUint32(q + 42, true);
      const name = new TextDecoder().decode(new Uint8Array(dir.buffer, q + 46, nl)), plain = dir.getUint16(q + 10, true) === 0;
      files.set(name, async () => {
        const h = await view(at, at + 30), body = at + 30 + h.getUint16(26, true) + h.getUint16(28, true), buf = await blob.slice(body, body + size).arrayBuffer();
        if (!plain || buf.byteLength !== size || Zip.crc(new Uint8Array(buf)) !== crc) throw new Error('damaged file');
        return buf;
      });
      q += 46 + nl + dir.getUint16(q + 30, true) + dir.getUint16(q + 32, true);
    }
    return files;
  }
};
if (typeof module !== 'undefined') module.exports = Zip;
