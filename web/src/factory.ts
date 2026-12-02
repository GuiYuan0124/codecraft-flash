import {hostFailure} from './errors.js';
// ESP-IDF gen_esp32part.py, PartitionDefinition (32-byte little-endian entries).
// Walk sector starts because PARTITION_TABLE_OFFSET is a build setting.
export function hasFactoryLayout(bytes: Uint8Array, layoutBytes: number, chipId=9, bootOffset=0): boolean {
  const header = (offset: number) => offset+24 <= bytes.length && bytes[offset]===0xe9 &&
    (bytes[offset+12] | bytes[offset+13]<<8)===chipId;
  if (!header(bootOffset)) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let table=bootOffset+4096; table+32<=bytes.length; table+=4096) {
    let app=false;
    for (let entry=table; entry+32<=Math.min(bytes.length,table+0xc00); entry+=32) {
      if (view.getUint16(entry,true)!==0x50aa) break;

      const start=view.getUint32(entry+4,true), size=view.getUint32(entry+8,true);
      if (!size || start<table+4096 || start+size>layoutBytes) { app=false; break; }
      if (bytes[entry+2]===0 && size>=24 && header(start)) app=true;
    }
    if (app) return true;
  }
  return false;
}

export async function imageSha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  if (!globalThis.crypto?.subtle) throw hostFailure('core.unavailable','prepare','Web Crypto is unavailable');
  try {
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
    return Array.from(hash,b=>b.toString(16).padStart(2,'0')).join('');
  } catch (cause) {
    throw hostFailure('core.internal','prepare','Could not hash the firmware image',cause);
  }
}
