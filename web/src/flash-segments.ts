import {hostFailure} from './errors.js';
import {imageSha256} from './factory.js';
import {flash, type FlashOptions, type FlashResult} from './esp-rom.js';
import {estimateFlashDuration, type FlashDurationEstimate} from './estimate.js';
import {buildPlan, type Manifest, type ProgrammingBaud} from './plan.js';
import {espProfile, type TargetID} from './targets.js';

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
        throw hostFailure('image.invalid', 'prepare', `segment[${i}] sizeBytes mismatch`);
      }
      if (seg.sha256 && seg.sha256 !== sha256) {
        throw hostFailure('image.invalid', 'prepare', `segment[${i}] sha256 mismatch`);
      }
    } else {
      throw hostFailure(
        'manifest.invalid',
        'prepare',
        `segment[${i}] requires data bytes (sha256+sizeBytes-only planning is not executable)`,
      );
    }
    const manifest: Manifest = {
      version: 1,
      target: request.target,
      format: profile.format,
      address: seg.address,
      sizeBytes: data.length,
      sha256,
      baud,
      writePolicy: 'full-image',
      erasePolicy: 'touched-sectors',
    };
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
