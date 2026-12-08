import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPlan,
  estimateFlashDuration,
  lookupDeviceFlashProfile,
  parseDeployment,
  parseFlashAddress,
} from '../dist/index.js';

test('estimateFlashDuration rounds up to Chinese minute label', () => {
  const tiny = estimateFlashDuration({totalBytes: 1024, baud: 921600});
  assert.equal(tiny.labelZh, '预计耗时：1 分钟');
  assert.ok(tiny.seconds >= 1);
  const big = estimateFlashDuration({totalBytes: 8 * 1024 * 1024, baud: 115200});
  assert.match(big.labelZh, /^预计耗时：\d+ 分钟$/);
  assert.ok(big.seconds > 60);
});

test('parseFlashAddress and non-zero buildPlan', () => {
  assert.equal(parseFlashAddress('0x90000'), 0x90000);
  assert.equal(parseFlashAddress('0x0'), 0);
  const plan = buildPlan({
    version: 1,
    target: 'esp-idf/reterminal-e1002',
    format: 'esp32s3-factory-bin',
    address: 0x90000,
    sizeBytes: 4096,
    sha256: 'a'.repeat(64),
    baud: 115200,
    writePolicy: 'full-image',
    erasePolicy: 'touched-sectors',
  });
  assert.equal(plan.address, 0x90000);
  assert.equal(plan.writeBytes, 4096);
  assert.throws(() => buildPlan({
    version: 1,
    target: 'esp-idf/reterminal-e1002',
    format: 'esp32s3-factory-bin',
    address: 100,
    sizeBytes: 4096,
    sha256: 'a'.repeat(64),
    baud: 115200,
    writePolicy: 'full-image',
    erasePolicy: 'touched-sectors',
  }));
});

test('Hub deployment accepts non-zero flash_address', () => {
  const m = parseDeployment({
    type: 'flash-firmware',
    config: {
      mcu_target: 'esp-idf/reterminal-e1002',
      flash_mode: 'bin',
      firmware_size: '4096',
      firmware_sha256: 'a'.repeat(64),
      flash_address: '0x90000',
      flash_baud_rate: 115200,
      write_policy: 'full_image',
    },
  });
  assert.equal(m.address, 0x90000);
});

test('deviceFlashProfiles lookup by SKU', () => {
  const e1002 = lookupDeviceFlashProfile('100017057');
  assert.equal(e1002?.defaultAddress, 0x90000);
  assert.equal(e1002?.museSegments?.at(-1)?.address, 0x20000);
  const watcher = lookupDeviceFlashProfile('113991315');
  assert.equal(watcher?.watcherStockSupported, true);
});
