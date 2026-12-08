import {hostFailure} from './errors.js';
import {imageSha256} from './factory.js';
import {flash, type FlashOptions, type FlashResult} from './esp-rom.js';
import {estimateFlashDuration, type FlashDurationEstimate} from './estimate.js';
import {buildPlan, withResolvedVariant, type Manifest, type ProgrammingBaud} from './plan.js';
import {espProfile, resolveBoardVariant, type TargetID} from './targets.js';

export interface FlashSegmentInput {
  /** 芯片绝对写入地址（须 4KiB 对齐） */
  address: number;
  /** 段数据；与 sha256+sizeBytes 二选一（有 data 时优先） */
  data?: Uint8Array;
  sha256?: string;
  sizeBytes?: number;
}

export interface FlashSegmentsRequest {
  target: TargetID;
  /**
   * 板型变体（如 Indicator 的 dx/gx）。可选：有 variants 的 target 缺省补 defaultBoardVariant（优先 gx）。
   * 写入每段 manifest，避免 Muse flashSegments prepare 因缺 variant 失败。
   */
  variant?: string;
  baud?: ProgrammingBaud;
  segments: FlashSegmentInput[];
  /** 整片擦除：本 API 不支持，传入 true 会拒绝（请走设备 full_flash 产品路径） */
  eraseChip?: boolean;
}

export interface FlashSegmentsResult {
  results: FlashResult[];
  totalBytes: number;
  estimate: FlashDurationEstimate;
}

/**
 * 同端口按顺序写入多段（Muse / E100x 全量等）。
 * 每段各自走一次 flash 会话（重连）；地址语义与单段非 0 一致。
 */
export async function flashSegments(
  port: SerialPort,
  request: FlashSegmentsRequest,
  opts: FlashOptions = {},
): Promise<FlashSegmentsResult> {
  if (request.eraseChip) {
    throw hostFailure(
      'manifest.invalid',
      'prepare',
      'flashSegments does not support eraseChip; use the product full_flash path',
    );
  }
  if (!Array.isArray(request.segments) || request.segments.length === 0) {
    throw hostFailure('manifest.invalid', 'prepare', 'flashSegments requires at least one segment');
  }
  const profile = espProfile(request.target);
  // 先解析 variant 再拼段：Indicator Muse 等必须写入每段 manifest，否则 WASM/buildPlan 仍会拒。
  const variant = resolveBoardVariant(profile, request.variant);
  const baud = (request.baud ?? profile.defaultBaud) as ProgrammingBaud;
  const prepared: {manifest: Manifest; data: Uint8Array}[] = [];
  let totalBytes = 0;
  for (const [i, seg] of request.segments.entries()) {
    if (!Number.isSafeInteger(seg.address) || seg.address < 0 || seg.address % 4096 !== 0) {
      throw hostFailure('manifest.invalid', 'prepare', `segment[${i}] address must be 4KiB-aligned`);
    }
    let data: Uint8Array;
    let sha256: string;
    if (seg.data) {
      data = seg.data;
      sha256 = seg.sha256 ?? (await imageSha256(data as Uint8Array<ArrayBuffer>));
      if (seg.sizeBytes !== undefined && seg.sizeBytes !== data.length) {
        throw hostFailure('image.size_mismatch', 'prepare', `segment[${i}] sizeBytes mismatch`);
      }
      if (seg.sha256 && seg.sha256 !== sha256) {
        throw hostFailure('image.sha256_mismatch', 'prepare', `segment[${i}] sha256 mismatch`);
      }
    } else {
      throw hostFailure(
        'manifest.invalid',
        'prepare',
        `segment[${i}] requires data bytes (sha256+sizeBytes-only planning is not executable)`,
      );
    }
    // Muse 多段不是厂测合并包：用 selected-ranges 写整段文件，避免 @0 boot 被当成 full-image
    // 去跑 hasFactoryLayout（否则 boot 单段必然 image.invalid）。
    // ranges 是 BIN 内偏移；整段即为 {offset:0,length:size}，address 才是芯片起始地址。
    const manifest = withResolvedVariant({
      version: 1,
      target: request.target,
      ...(variant ? {variant} : {}),
      format: profile.format,
      address: seg.address,
      sizeBytes: data.length,
      sha256,
      baud,
      writePolicy: 'selected-ranges',
      erasePolicy: 'touched-sectors',
      ranges: [{offset: 0, length: data.length}],
    });
    // 提前 buildPlan，非法地址/越界在连口前失败。
    buildPlan(manifest);
    prepared.push({manifest, data});
    totalBytes += data.length;
  }
  const estimate = estimateFlashDuration({totalBytes, baud});
  const results: FlashResult[] = [];
  for (const item of prepared) {
    results.push(await flash(port, item.manifest, item.data, opts));
  }
  return {results, totalBytes, estimate};
}
