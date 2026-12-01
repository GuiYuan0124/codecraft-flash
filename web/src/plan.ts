import {hasFactoryLayout} from './factory.js';
import {espProfile, type TargetID} from './targets.js';
export type ProgrammingBaud = 115200 | 460800 | 921600 | 2_000_000 | 3_000_000;
export interface Region { offset: number; length: number }
export interface Field { key: string; name: string; type: 'string' | 'integer'; required?: boolean; secret?: boolean; default?: string | number }
export interface Provision { protocol: 'serial-json-v1'; app_id: string; schema_version: number; baud_rate: number }
export interface Manifest {
  version: 1; target: TargetID; variant?: string; format: 'esp32s3-factory-bin';
  address: number; sizeBytes: number; sha256: string; baud: ProgrammingBaud;
  writePolicy: 'full-image' | 'selected-ranges'; erasePolicy: 'touched-sectors';
  ranges?: Region[]; rangeBytes?: number; blockBytes?: number; maxRetries?: number;
  post_flash_config?: Provision; precheck_fields?: Field[];
}
/** Legacy Watcher limit. New consumers should read the selected target profile. */
export const capacity = espProfile('esp-idf/sensecap-watcher').layoutBytes;
const sector = 4096;
const allowed = ['version','target','variant','format','address','sizeBytes','sha256','baud','writePolicy','erasePolicy','ranges','rangeBytes','blockBytes','maxRetries','post_flash_config','precheck_fields'];
function object(v: unknown, keys: readonly string[]) {
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some(k => !keys.includes(k))) throw Error('Unknown or invalid field');
}
function integer(v: unknown, min: number, max: number): v is number {
  return Number.isSafeInteger(v) && Number(v) >= min && Number(v) <= max;
}
function checkProvision(p: Provision | undefined, fields: Field[] | undefined) {
  if (p === undefined && fields === undefined) return;
  object(p,['protocol','app_id','schema_version','baud_rate']);
  if (!p || p.protocol !== 'serial-json-v1' || typeof p.app_id !== 'string' || !/^[\w.-]{1,96}$/.test(p.app_id) ||
      !integer(p.schema_version,1,65535) || !integer(p.baud_rate,9600,921600) || !Array.isArray(fields) || !fields.length || fields.length>64)
    throw Error('Invalid application configuration declaration');
  const seen = new Set<string>();
  for (const f of fields) {
    object(f,['key','name','type','required','secret','default']);
    if (typeof f.key !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(f.key) || ['constructor','prototype','__proto__'].includes(f.key) || seen.has(f.key) ||
        typeof f.name !== 'string' || !f.name.trim() || !['string','integer'].includes(f.type) ||
        [f.required,f.secret].some(v => v !== undefined && typeof v !== 'boolean') ||
        (f.default !== undefined && (f.secret || (f.type === 'integer' ? !Number.isSafeInteger(f.default) : typeof f.default !== 'string'))))
      throw Error('Invalid or duplicate application field');
    seen.add(f.key);
  }
}
export function buildPlan(input: unknown) {
  object(input,allowed);
  const m = input as Manifest;
  const profile = espProfile(m.target);
  if (profile.variants.length ? !(profile.variants as readonly string[]).includes(m.variant ?? '') : m.variant !== undefined)
    throw Error('Unknown or missing board variant');
  if (m.version !== 1 || m.format !== profile.format) throw Error('Unsupported target or image format');
  if (m.address !== 0 || m.erasePolicy !== 'touched-sectors') throw Error('Unsupported factory address or erase policy');
  if (!(profile.bauds as readonly number[]).includes(m.baud)) throw Error('Unsupported baud rate');
  if (!integer(m.sizeBytes,24,profile.layoutBytes) || typeof m.sha256 !== 'string' || m.sha256.length !== 64 || !/^[a-f0-9]{64}$/.test(m.sha256)) throw Error('Invalid image size or SHA-256');
  checkProvision(m.post_flash_config,m.precheck_fields);
  const rangeBytes = m.rangeBytes === undefined ? 262144 : m.rangeBytes;
  const blockBytes = m.blockBytes === undefined ? 4096 : m.blockBytes;
  const maxRetries = m.maxRetries === undefined ? 2 : m.maxRetries;
  if (![65536,131072,262144,524288].includes(rangeBytes) || ![1024,2048,4096].includes(blockBytes) || !integer(maxRetries,0,3)) throw Error('Unsupported transport settings');
  let regions: Region[];
  if (m.writePolicy === 'full-image' && m.ranges === undefined) regions=[{offset:0,length:m.sizeBytes}];
  else if (m.writePolicy === 'selected-ranges' && Array.isArray(m.ranges) && m.ranges.length && m.ranges.length<=256) regions=m.ranges;
  else throw Error('Write policy and regions disagree');
  let previousEnd = 0;
  const ranges = regions.map(r => {
    object(r,['offset','length']);
    const end = r.offset + r.length;
    if (!integer(r.offset,0,m.sizeBytes-1) || !integer(r.length,1,m.sizeBytes) || r.offset % sector ||
        r.offset < previousEnd || end > m.sizeBytes || (end !== m.sizeBytes && end % sector))
      throw Error('Ranges must be ordered, disjoint, sector aligned and inside the BIN');
    previousEnd = end;
    return { offset:r.offset, length:r.length, eraseEnd:Math.ceil(end/sector)*sector };
  });
  return {target:m.target, ...(m.variant ? {variant:m.variant} : {}), address:m.address, sizeBytes:m.sizeBytes, baud:m.baud, sha256:m.sha256, writePolicy:m.writePolicy,
    writeBytes:ranges.reduce((n,r)=>n+r.length,0),rangeBytes,blockBytes,maxRetries,ranges};
}
export async function verifyArtifact(plan: ReturnType<typeof buildPlan>, bytes: Uint8Array<ArrayBuffer>) {
  if (bytes.length !== plan.sizeBytes || bytes[0] !== 0xe9 || bytes[12] !== 9 || bytes[13] !== 0)
    throw Error('Size or ESP32-S3 image header mismatch');
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  if (Array.from(hash,b=>b.toString(16).padStart(2,'0')).join('') !== plan.sha256) throw Error('Firmware SHA-256 mismatch');
  if (!hasFactoryLayout(bytes,espProfile(plan.target).layoutBytes)) throw Error('Expected a merged factory BIN containing a partition table and application');
}
