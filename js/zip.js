// Kleines ZIP ohne Kompression (JPEGs sind schon komprimiert). Liest auch nur solche Dateien.
const CRC = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// files: [{ name, data: Blob }] → Blob
export async function writeZip(files) {
  const parts = [], directory = [];
  let offset = 0;
  for (const { name, data } of files) {
    const nameBytes = new TextEncoder().encode(name);
    const crc = crc32(new Uint8Array(await data.arrayBuffer()));
    const fields = (v) => { // gemeinsamer Teil von lokalem Kopf und Verzeichnis
      v.setUint16(0, 20, true); v.setUint16(2, 0x0800, true); v.setUint16(4, 0, true); v.setUint16(6, 0, true); v.setUint16(8, 0x21, true);
      v.setUint32(10, crc, true); v.setUint32(14, data.size, true); v.setUint32(18, data.size, true); v.setUint16(22, nameBytes.length, true);
    };
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true); fields(new DataView(local.buffer, 4));
    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014b50, true); entry.setUint16(4, 20, true); fields(new DataView(entry.buffer, 6)); entry.setUint32(42, offset, true);
    parts.push(local.buffer, nameBytes, data);
    directory.push(entry.buffer, nameBytes);
    offset += 30 + nameBytes.length + data.size;
  }
  const size = directory.reduce((n, p) => n + p.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, size, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...directory, end.buffer], { type: 'application/octet-stream' });
}

// Blob → Map Name → Uint8Array
export async function readZip(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer()), v = new DataView(bytes.buffer), out = new Map();
  let end = bytes.length - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('Das ist keine PhotoPairs-Datei.');
  let p = v.getUint32(end + 16, true);
  for (let n = v.getUint16(end + 10, true); n > 0; n--) {
    if (v.getUint32(p, true) !== 0x02014b50 || v.getUint16(p + 10, true) !== 0) throw new Error('Die Datei ist beschädigt oder wurde neu gepackt.');
    const crc = v.getUint32(p + 16, true), size = v.getUint32(p + 24, true), nameLen = v.getUint16(p + 28, true), local = v.getUint32(p + 42, true);
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + size);
    if (data.length !== size || crc32(data) !== crc) throw new Error('Die Datei ist beschädigt.');
    out.set(new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLen)), data);
    p += 46 + nameLen + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  return out;
}
