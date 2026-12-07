// The packed SDK runs in desktop Chrome. Only the physical serial endpoints are simulated.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { installArduinoLoader } from './fixtures/arduino-loader.mjs';
const { chromium } = createRequire(import.meta.url)('playwright-core');
const dir = new URL('../dist/site/', import.meta.url);
const server = createServer(async (req, res) => {
  const file = req.url.slice(1);
  if (
    !['arduino.html', 'arduino.js', 'core-worker.js', 'core.wasm'].includes(
      file
    )
  ) {
    res.writeHead(404).end();
    return;
  }
  try {
    res.setHeader(
      'Content-Type',
      file.endsWith('.html')
        ? 'text/html;charset=utf-8'
        : file.endsWith('.wasm')
          ? 'application/wasm'
          : 'text/javascript'
    );
    res.end(await readFile(new URL(file, dir)));
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
function hex(addr, bytes, type = 0) {
  const body = [bytes.length, addr >> 8, addr & 255, type, ...bytes];
  body.push(-body.reduce((a, b) => a + b, 0) & 255);
  return ':' + Buffer.from(body).toString('hex').toUpperCase() + '\n';
}
const bin = Buffer.alloc(10245, 0x6b);
bin.writeUInt32LE(0x2002fff8, 0);
bin.writeUInt32LE(0x4101, 4);
const avr = Buffer.from(
  hex(0, [0x0c, 0x94, 0x34, 0]) + hex(0x80, [0xfa, 0x01]) + hex(0, [], 1)
);
const sampleWio = process.argv[2] ? await readFile(process.argv[2]) : bin;
const sampleGrove = process.argv[3] ? await readFile(process.argv[3]) : avr;
const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const [board, buffer, fault, application, valid] of [
    ['arduino/wio-terminal', sampleWio, '', true, true],
    ['arduino/grove-beginner-kit', sampleGrove, '', false, true],
    ['arduino/wio-terminal', bin, 'cancel', true, true],
    ['arduino/grove-beginner-kit', avr, '', false, true],
    ['arduino/wio-terminal', bin, 'verify', false, true],
    ['arduino/grove-beginner-kit', avr, 'verify', false, true],
    ['arduino/wio-terminal', bin, 'chip', false, true],
    ['arduino/grove-beginner-kit', avr, 'chip', false, true],
    ['arduino/wio-terminal', Buffer.alloc(8), '', false, false],
    [
      'arduino/grove-beginner-kit',
      Buffer.from(hex(0, [1, 2]) + hex(32256, [7]) + hex(0, [], 1)),
      '',
      false,
      false
    ]
  ]) {
    const wio = board.endsWith('terminal'),
      page = await browser.newPage();
    await page.addInitScript(installArduinoLoader, {
      board,
      fault,
      application
    });
    await page.goto(
      'http://127.0.0.1:' + server.address().port + '/arduino.html'
    );
    await page.locator('#board').selectOption(board);
    await page
      .locator('#file')
      .setInputFiles({
        name: wio ? 'demo.bin' : 'demo.hex',
        mimeType: 'application/octet-stream',
        buffer
      });
    await page.locator('#inspect').click();
    await page.waitForFunction(
      () => document.querySelector('#cancel').disabled
    );
    if (valid) {
      assert.ok(
        !(await page.locator('#flash').isDisabled()),
        await page.locator('#status').innerText()
      );
      await page.locator('#flash').click();
      if (application) {
        await page.locator('#reselect').waitFor({ state: 'visible' });
        await page
          .locator(fault === 'cancel' ? '#cancel' : '#reselect')
          .click();
      }
      await page.waitForFunction(
        () => document.querySelector('#cancel').disabled,
        null,
        { timeout: 90000 }
      );
    }
    const state = await page.evaluate(() => window.deviceState),
      status = await page.locator('#status').innerText();
    if (!valid) {
      assert.match(status, /arduino.image_invalid/);
      assert.equal(state.opens.length, 0);
    } else if (fault === 'cancel') {
      assert.match(status, /operation.cancelled/);
      assert.deepEqual(state.opens, [1200]);
      assert.equal(state.erases, 0);
      assert.equal(state.programs, 0);
    } else if (fault === 'chip') {
      assert.match(status, /identity_mismatch/);
      assert.equal(state.programs, 0);
      assert.equal(state.erases, 0);
    } else if (fault === 'verify') {
      assert.match(status, /byte_mismatch/);
      assert.equal(state.resets, 0);
    } else {
      assert.match(status, /读回校验通过/);
      assert.equal(state.resets, 1);
      if (application) assert.deepEqual(state.opens, [1200, 115200]);
      const base = wio ? 0x4000 : 0;
      if (wio) {
        const got = await page.evaluate(
          ([start, n]) => window.flashSnapshot(start, start + n + 4),
          [base, buffer.length]
        );
        assert.deepEqual(Buffer.from(got.slice(0, -4)), buffer);
        assert.deepEqual(got.slice(-4), [166, 166, 166, 166]);
        assert.equal(state.drains, state.programs);
      } else if (buffer === avr) {
        assert.deepEqual(
          await page.evaluate(() => window.flashSnapshot(2, 7)),
          [0x34, 0, 166, 166, 166]
        );
        assert.deepEqual(
          await page.evaluate(() => window.flashSnapshot(128, 132)),
          [250, 1, 166, 166]
        );
      }
    }
    console.log(
      board,
      valid ? fault || 'full write + readback' : 'image rejected',
      state.programs + ' blocks',
      status
    );
    await page.close();
  }
} finally {
  await browser.close();
  await new Promise((r) => server.close(r));
}
