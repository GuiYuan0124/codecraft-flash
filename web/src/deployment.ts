import {invalidManifest} from './errors.js';
import {resolveDeploymentTarget, espProfile} from './targets.js';
import {buildPlan, type Manifest} from './plan.js';

// Accept either the SDK manifest or the MCU deployment block produced by the publisher.
// Hub flash-firmware.config 可含 sensecraft_capabilities（string[]）：广场/CLI 透传元数据。
// 本函数只投影烧录所需键到 Manifest，不因该键拒绝文档，也不把它写入 Manifest。
export function parseDeployment(input: unknown): Manifest {
  if (!input || typeof input !== 'object') throw invalidManifest('Expected a JSON object');
  const value = input as Record<string, any>;
  if (value.kind === 'firmware-release') {
    const profile = espProfile(value.target);
    const layout = value.layout;
    if (!layout || !value.image || typeof value.image !== 'object' || ![1,2].includes(value.schema_version) || value.purpose !== 'factory' || value.format !== 'bin' ||
        layout?.chip !== profile.format.replace('-factory-bin','') || layout.format !== 'bin' || layout.purpose !== 'factory' ||
        layout.address_space !== 'flash' || layout.base_address !== 0 || (profile.id.startsWith("esp/") ? !Number.isSafeInteger(layout.flash_capacity) || layout.flash_capacity < value.image?.size || layout.flash_capacity > profile.layoutBytes : layout.flash_capacity !== profile.layoutBytes) ||
        layout.write_range?.start !== 0 || layout.write_range.end !== value.image?.size)
      throw invalidManifest('Release layout conflicts with the MCU profile');
    const m: Manifest = {version:1,target:profile.id,format:profile.format,
      ...(value.variant != null ? {variant:value.variant} : {}),
      address:layout.base_address,sizeBytes:value.image.size,sha256:value.image.sha256,
      baud:profile.defaultBaud,writePolicy:'full-image',erasePolicy:'touched-sectors'};
    buildPlan(m); return m;
  }
  if ('version' in value && 'target' in value) { buildPlan(value); return value as Manifest; }
  const blocks = value.deployment?.blocks ?? (value.type === 'flash-firmware' ? [value] : []);
  if (!Array.isArray(blocks)) throw invalidManifest('Expected deployment.blocks');
  const candidates = blocks.filter(b => b?.type === 'flash-firmware');
  if (candidates.length !== 1) throw invalidManifest('Exactly one flash-firmware block is required');
  const c = candidates[0].config;
  // 单段非 0 / 厂测 @0 均走 bin；多段 Muse/full_flash 由 flashSegments 编排，不经此投影。
  if (!c || c.flash_mode !== 'bin' ||
      (c.muse_gadget !== undefined && c.muse_gadget !== false) || (c.full_flash !== undefined && c.full_flash !== false) ||
      typeof c.firmware_size !== 'string' || !/^[1-9]\d*$/.test(c.firmware_size))
    throw invalidManifest('Expected an ESP BIN deployment with touched-sector erase');
  if (!['full_image','selected_ranges','quick_upgrade'].includes(c.write_policy) || c.erase_policy !== undefined && c.erase_policy !== 'touched_sectors') throw invalidManifest('Unsupported deployment policy');
  const address = parseFlashAddress(c.flash_address ?? '0x0');
  const profile = resolveDeploymentTarget(c.mcu_target,c.device_id);
  const m: Manifest = {version:1,target:profile.id,format:profile.format, ...(c.mcu_variant !== undefined ? {variant:c.mcu_variant} : {}),address,
    sizeBytes:Number(c.firmware_size),sha256:c.firmware_sha256,baud:c.flash_baud_rate,erasePolicy:'touched-sectors',
    writePolicy:c.write_policy === 'full_image' ? 'full-image' : c.write_policy === 'quick_upgrade' ? 'quick-upgrade' : 'selected-ranges'};
  for (const [external,internal] of Object.entries({flash_ranges:'ranges',flash_upgrade_ranges:'upgradeRanges',flash_range_bytes:'rangeBytes',flash_block_bytes:'blockBytes',flash_max_retries:'maxRetries',precheck_fields:'precheck_fields',post_flash_config:'post_flash_config'})) {
    if (c[external] !== undefined) Object.assign(m,{[internal]:c[external]});
  }
  buildPlan(m); return m;
}

/** 解析 Hub `flash_address`（如 `0x0` / `0x90000`）为芯片绝对字节地址。 */
export function parseFlashAddress(raw: unknown): number {
  if (typeof raw !== 'string' || !raw.trim()) throw invalidManifest('Invalid flash_address');
  const s = raw.trim();
  const n = /^0x/i.test(s) ? Number.parseInt(s.slice(2), 16) : Number.parseInt(s, 10);
  if (!Number.isSafeInteger(n) || n < 0) throw invalidManifest('Invalid flash_address');
  return n;
}
