// ESP-IDF gen_esp32part.py, PartitionDefinition (32-byte little-endian entries).
// Walk sector starts because PARTITION_TABLE_OFFSET is a build setting.
export function hasFactoryLayout(bytes: Uint8Array, layoutBytes: number): boolean {
  const header = (offset: number) => offset+24 <= bytes.length && bytes[offset]===0xe9 &&
    bytes[offset+12]===9 && bytes[offset+13]===0;
  if (!header(0)) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let table=4096; table+32<=bytes.length; table+=4096) {
    for (let entry=table; entry+32<=Math.min(bytes.length,table+0xc00); entry+=32) {
      if (view.getUint16(entry,true)!==0x50aa) break;
      if (bytes[entry+2]!==0) continue;
      const start=view.getUint32(entry+4,true), size=view.getUint32(entry+8,true);
      if (start>=table+4096 && size>=24 && start+size<=layoutBytes && header(start)) return true;
    }
  }
  return false;
}
