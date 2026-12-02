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

## Verify, log and configure

```sh
./dist/codecraft-flash flash --port "$PORT" --readback --log manifest.json firmware.bin 2>flash.jsonl
./dist/codecraft-flash verify --port "$PORT" --readback manifest.json firmware.bin
./dist/codecraft-flash config --port "$PORT" --verify-reboot manifest.json values.json
```

The first command rewrites the image and compares every selected byte before boot. The second performs a read-only check. If the application updates NVS on boot, use immutable ranges when verifying later. The third requires application support for `serial-json-v1` and matching declarations in the manifest. The browser renders `precheck_fields` and accepts a local values JSON file. Keep credentials outside the manifest. A firmware flash can succeed even if the subsequent configuration handshake fails.

`onProgress` / `OnProgress` report stage bytes, totals, retries and an overall percentage. Successful reset brings firmware progress to 100%. `onLog` / `OnLog` emit ordered events with timestamp, operation, severity, stage, code and message. Flash interval retries include their address and cause. The page supports copying or exporting the log. The CLI sends diagnostic JSON Lines to stderr and the final receipt to stdout. Use `--log` alone when parsing stderr as JSON Lines.

## Integrate TypeScript

Install the TypeScript package from the GitHub Release. Call the port picker from a user click. Serve `core-worker.js` and `core.wasm` together and pass `workerURL` if the worker is served from a custom URL.

```sh
npm install https://github.com/Seeed-Solution/codecraft-flash/releases/download/v0.1.0/seeed-studio-codecraft-flash-0.1.0.tgz
```

```ts
import { flash, parseDeployment, requestPort } from '@seeed-studio/codecraft-flash';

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

Use `@main` for the module under `Seeed-Solution`. Go records the resolved version in your application’s `go.mod`. The historical v0.1.0 tag declares the original module path. It includes native archives for macOS and Linux on arm64 and amd64. Enable cgo and install a C compiler. On Debian or Ubuntu, install `libudev-dev`.

```sh
go get github.com/Seeed-Solution/codecraft-flash/go@main
go install github.com/Seeed-Solution/codecraft-flash/go/cmd/codecraft-flash@main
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
