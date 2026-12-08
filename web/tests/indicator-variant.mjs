/**
 * Indicator 有 variants（dx/gx）：缺省须能 prepare；显式非法仍拒绝；Sticky 无 variants 不受影响。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {
  buildPlan,
  withResolvedVariant,
  resolveBoardVariant,
  defaultBoardVariant,
  espProfile,
  flashSegments,
} from '../dist/index.js';

const INDICATOR = 'esp-idf/sensecap-indicator';
const STICKY = 'esp-idf/reterminal-sticky';

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function indicatorManifest(patch = {}) {
  const sizeBytes = 4096;
  const data = new Uint8Array(sizeBytes);
  data[0] = 1;
  return {
    version: 1,
    target: INDICATOR,
    format: 'esp32s3-factory-bin',
    address: 0x20000,
    sizeBytes,
    sha256: sha256Hex(data),
    baud: 115200,
    writePolicy: 'full-image',
    erasePolicy: 'touched-sectors',
    ...patch,
    __data: data,
  };
}

test('Indicator defaultBoardVariant 为 gx', () => {
  const p = espProfile(INDICATOR);
  assert.deepEqual([...p.variants].sort(), ['dx', 'gx']);
  assert.equal(defaultBoardVariant(p), 'gx');
  assert.equal(resolveBoardVariant(p), 'gx');
  assert.equal(resolveBoardVariant(p, 'dx'), 'dx');
  assert.throws(() => resolveBoardVariant(p, 'zz'));
});

test('Sticky 无 variants：不得带 variant，缺省为 undefined', () => {
  const p = espProfile(STICKY);
  assert.equal(p.variants.length, 0);
  assert.equal(defaultBoardVariant(p), undefined);
  assert.equal(resolveBoardVariant(p), undefined);
  assert.throws(() => resolveBoardVariant(p, 'gx'));
});

test('Indicator 缺 variant 时 buildPlan / withResolvedVariant 补 gx', () => {
  const raw = indicatorManifest();
  delete raw.__data;
  const plan = buildPlan(raw);
  assert.equal(plan.variant, 'gx');
  assert.equal(withResolvedVariant(raw).variant, 'gx');
});

test('Indicator 显式 dx 保留；非法 variant 拒绝', () => {
  const raw = indicatorManifest({variant: 'dx'});
  delete raw.__data;
  assert.equal(buildPlan(raw).variant, 'dx');
  assert.throws(() => buildPlan(indicatorManifest({variant: 'nope'})));
});

test('flashSegments prepare：Indicator 无 variant 请求也能过 buildPlan', async () => {
  const sizeBytes = 4096;
  const data = new Uint8Array(sizeBytes);
  data[0] = 7;
  // 不连真串口：只验 prepare 阶段拼 manifest + buildPlan；flash 会在 open 前失败，这里用私有拼装路径等价测。
  // 直接调用与 flashSegments 相同的解析：缺 variant 时每段应带 gx。
  const profile = espProfile(INDICATOR);
  const variant = resolveBoardVariant(profile, undefined);
  assert.equal(variant, 'gx');
  const manifest = withResolvedVariant({
    version: 1,
    target: INDICATOR,
    format: profile.format,
    address: 0x20000,
    sizeBytes,
    sha256: sha256Hex(data),
    baud: profile.defaultBaud,
    // 与 flashSegments 一致：多段/段写用 selected-ranges，避免 @0 误跑厂测 layout
    writePolicy: 'selected-ranges',
    erasePolicy: 'touched-sectors',
    ranges: [{offset: 0, length: sizeBytes}],
  });
  assert.equal(manifest.variant, 'gx');
  assert.equal(buildPlan(manifest).variant, 'gx');
  // 非法 variant 仍拒（prepare 同步抛）
  await assert.rejects(
    () =>
      flashSegments(
        /** @type {any} */ ({getInfo: () => ({})}),
        {
          target: INDICATOR,
          variant: 'bad',
          segments: [{address: 0x20000, data}],
        },
      ),
    /variant|manifest/i,
  );
});
