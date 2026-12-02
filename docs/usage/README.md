# Using CodeCraft Flash

[简体中文](README.zh_CN.md) · [Project overview](../../README.md)

## Build the CLI and browser page

Run these commands from a fresh checkout. The tested native host is macOS arm64 with Go 1.24, Rust 1.89 and a C linker. The Web SDK uses Node 24 with npm. The browser must support Web Serial and WebAssembly JSPI. Chrome 158 on macOS was used for physical acceptance.

```sh
git clone https://github.com/Seeed-Solution/codecraft-flash.git
cd codecraft-flash
bash scripts/build-native.sh
./dist/codecraft-flash targets

rustup target add wasm32-wasip1
(cd web && npm ci && npm run build && mkdir -p ../dist && npm pack --pack-destination ../dist)
node scripts/build-demo.mjs
node scripts/serve-demo.mjs
```

Open [the local flash page](http://127.0.0.1:18765/). For a hosted page, serve `dist/site` over HTTPS. The worker and `core.wasm` must remain beside the bundled JavaScript.

## Flash a complete image

Choose the factory BIN built for the actual board. Set `PORT` to its confirmed serial port. On Watcher, use the bottom USB-C and select the ESP32-S3 interface. The Himax interface uses the same bridge vendor and product IDs.

```sh
export PORT=/dev/cu.YOUR_CONFIRMED_PORT
./dist/codecraft-flash describe --target esp-idf/wio-tracker-l2 firmware.bin > manifest.json
./dist/codecraft-flash plan manifest.json
./dist/codecraft-flash flash --port "$PORT" --progress manifest.json firmware.bin
```

The manifest binds the board, variant where required, file size, SHA-256, address and baud. Full mode programs the entire input, including padding, from address zero. Erase covers the touched sectors. Data in those sectors can be overwritten. The input must be a merged factory image containing the partition table and application.

In Chrome, paste a complete deployment JSON or SDK manifest, select the matching BIN and click the flash button. With only a factory BIN, select the target and generate a manifest on the page. Under advanced options, change baud, block size, retry limit or select explicit Flash ranges. Range offsets refer to positions in the original BIN. Start each range on a 4 KiB boundary. An end before the end of the file must be aligned too. See the [manifest schema](../../contracts/manifest-v1.schema.json).

The programming menu offers 115200, 230400, 460800 and 921600 baud for every supported ESP target. Watcher also offers 2000000 and 3000000 on its bottom ESP port. Loading a manifest selects its programming rate. With a local BIN, selecting the board shows its default rate and the available alternatives. [Espressif programming menu](https://espressif.github.io/esptool-js/)

## Verify, log and configure

```sh
./dist/codecraft-flash flash --port "$PORT" --readback --log manifest.json firmware.bin 2>flash.jsonl
./dist/codecraft-flash verify --port "$PORT" --readback manifest.json firmware.bin
./dist/codecraft-flash config --port "$PORT" --verify-reboot manifest.json values.json
```

The first command rewrites the image and compares every selected byte before boot. The second performs a read-only check. If the application updates NVS on boot, use immutable ranges when verifying later. The third requires application support for `serial-json-v1` and matching declarations in the manifest. The browser renders `precheck_fields` and accepts a local values JSON file. Keep credentials outside the manifest. A firmware flash can succeed even if the subsequent configuration handshake fails.

`onProgress` / `OnProgress` report stage bytes, totals, retries and an overall percentage. Successful reset brings firmware progress to 100%. `onLog` / `OnLog` emit ordered events with timestamp, operation, severity, stage, code and message. Flash interval retries include their address and cause. The page supports copying or exporting the log. The CLI sends diagnostic JSON Lines to stderr and the final receipt to stdout. Use `--log` alone when parsing stderr as JSON Lines.

The percentage estimates overall work using six units per byte for writing or optional readback and one unit per byte for MD5 verification. Within a write interval, an acknowledged compressed frame can advance the estimate by a whole percentage point. The byte counters advance when the interval finishes. Retries keep the highest percentage reached. A full image produces a single device MD5 result, and a successful reset completes the final percentage point.

## Integrate TypeScript

Install the TypeScript package from the public npm registry. Call the port picker from a user click. Serve `core-worker.js` and `core.wasm` together and pass `workerURL` if the worker is served from a custom URL.

```sh
npm install @sensecraft/codecraft-flash
```

```ts
import { flash, parseDeployment, requestPort } from '@sensecraft/codecraft-flash';

async function program(deployment: unknown, file: File) {
  const manifest = parseDeployment(deployment);
  const port = await requestPort(manifest.target);
  const bytes = new Uint8Array(await file.arrayBuffer());
  return flash(port, manifest, bytes, {
    readback: true,
    onProgress: e => console.log(e.stage, e.percent),
    onLog: e => console.log(e.code, e.message),
  });
}
```

## Integrate Go

Install v0.2.1 from the `Seeed-Solution` module. It includes native archives for macOS and Linux on arm64 and amd64. Enable cgo and install a C compiler. On Debian or Ubuntu, install `libudev-dev`.

```sh
go get github.com/Seeed-Solution/codecraft-flash/go@v0.2.1
go install github.com/Seeed-Solution/codecraft-flash/go/cmd/codecraft-flash@v0.2.1
```

```go
import (
    "context"
    "io"
    "log"

    flash "github.com/Seeed-Solution/codecraft-flash/go"
)

func program(ctx context.Context, port string, deployment []byte, image io.Reader) (flash.NativeResult, error) {
    manifest, err := flash.ReadDeployment(deployment)
    if err != nil {
        return flash.NativeResult{}, err
    }
    return flash.FlashNative(ctx, manifest, image, flash.NativeOptions{
        Port: port, Readback: true,
        OnProgress: func(e flash.Progress) { log.Printf("%s %d%%", e.Stage, e.Percent) },
        OnLog: func(e flash.LogEvent) { log.Printf("%s %s", e.Code, e.Message) },
    })
}
```

The Go hardware path requires cgo. [Supported profiles](../../go/targets.json) · [Example deployment with typed settings](../../examples/typed-form-deployment.json) · [Reproduce performance measurements](../benchmarks/README.md)

### Quick upgrade

Keep `writePolicy: "full-image"` for installation. Publishers may additionally declare `upgradeRanges`, an ordered list of sector-aligned `{offset,length}` pairs covering complete application or immutable asset partitions. In Hub blocks the field is `flash_upgrade_ranges`. Leave NVS, user files and any runtime-managed storage outside this list. The BIN's SHA-256 binds the contents of every range.

Select **Advanced → Quick upgrade** in the demo, or set `writePolicy` to `quick-upgrade` for Go FlashNative or Web flash. The Rust core checks the installed partition table against the image before writing, compares each declared partition by device MD5, writes changed partitions and verifies them before reset. The receipt reports `programmedBytes`, `skippedBytes` (matching partitions), `preservedBytes` (outside the list within the image), `skippedRanges` and `compareMs`. Changing the partition layout requires a separately selected installation. Quick upgrade performs in-place partition writes.

### Generic ESP boards

Choose a board profile or one of the 13 generic chip targets. For example, describe a merged C3 image using `codecraft-flash describe --target esp/esp32c3 firmware.bin`. Use its returned target, format, size and SHA-256 in the deployment. For classic ESP32 use `esp/esp32`. Generic profiles accept merged images up to 32 MiB at base address zero. The bootloader inside the file starts at the chip-specific offset; the core checks physical JEDEC capacity before writing. Generic targets use the Rust-backed Go FlashNative and Web flash entry points. Board-specific wiring and on-device support are listed in the [support matrix](../../README.md).

## Handling operation failures

Go's Rust-backed flash, verify, probe and configure calls return a `*flash.FlashError`. Browser `flash`, `verify` and `configure` reject with the exported `FlashError`. Branch on `code` and `stage`. The optional `address` is a byte offset, including zero. If reset also fails after an unsuccessful comparison, `cleanup` describes the secondary failure.

| Code | What the caller can do |
| --- | --- |
| `chip.mismatch` | Select the target matching the connected chip. |
| `image.invalid` | Check the firmware file against its deployment manifest. |
| `transport.io`, `transport.timeout` | Check the serial connection and use the reported stage and offset to diagnose the transfer. |
| `verify.md5_mismatch` | Treat the indicated flash range as unverified. |
| `config.persistence_failed`, `config.readback_mismatch` | Report configuration failure separately from completed firmware programming. |
| `operation.cancelled` | Handle cancellation. Go retains `errors.Is(err, context.Canceled)`; Web exposes the signal reason through `cause`. |

```go
var failure *flash.FlashError
if errors.As(err, &failure) && failure.Code == "verify.md5_mismatch" {
    log.Printf("Verification failed during %s: %s", failure.Stage, failure.Message)
}
```

```ts
import { flash, FlashError } from '@sensecraft/codecraft-flash';

try {
  await flash(port, manifest, bytes);
} catch (error) {
  if (error instanceof FlashError && error.code === 'chip.mismatch') {
    showTargetPicker();
  } else {
    throw error;
  }
}
```

Terminal diagnostics keep `operation.failed` or `operation.cancelled` in `code` and expose the specific `failureCode`. Offline planning uses the same error type. Invalid manifests return `manifest.invalid` in the `prepare` stage, and invalid firmware bytes return `image.invalid`. The native and WASM ABI return exactly one member, `result` on success or `failure` on error.
