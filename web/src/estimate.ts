/**
 * 按写入字节与波特率粗估烧录耗时，供前端展示「预计耗时：N 分钟」。
 * 有效吞吐按 UART 字节率（baud/10）再乘压缩/擦除/校验开销系数，偏保守以便少低估。
 */

export interface FlashDurationEstimate {
  /** 估算秒数（向上取整） */
  seconds: number;
  /** 中文展示文案，例如「预计耗时：3 分钟」 */
  labelZh: string;
}

/** 相对 UART 理论字节率的有效写入比例（含 deflate、擦除扇区、MD5、重连开销）。 */
const EFFECTIVE_THROUGHPUT = 0.35;

/**
 * @param totalBytes 计划写入的原始固件字节数（可多段求和）
 * @param baud 编程波特率
 */
export function estimateFlashDuration(input: {
  totalBytes: number;
  baud: number;
}): FlashDurationEstimate {
  const totalBytes = input.totalBytes;
  const baud = input.baud;
  if (!Number.isFinite(totalBytes) || totalBytes < 0 || !Number.isFinite(baud) || baud <= 0) {
    throw new RangeError('estimateFlashDuration requires non-negative totalBytes and positive baud');
  }
  if (totalBytes === 0) {
    return {seconds: 0, labelZh: '预计耗时：不到 1 分钟'};
  }
  const bytesPerSec = (baud / 10) * EFFECTIVE_THROUGHPUT;
  const seconds = Math.max(1, Math.ceil(totalBytes / bytesPerSec));
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return {
    seconds,
    labelZh: minutes === 1 ? '预计耗时：1 分钟' : `预计耗时：${minutes} 分钟`,
  };
}
