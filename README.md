# CodeCraft Flash

[简体中文](README.zh_CN.md) · [Usage guide](docs/usage/README.md) · [Benchmarks](docs/benchmarks/README.md)

Flash an ESP32-S3 factory image from a Go CLI or a Chrome page. Both clients run the same Rust engine, check the image against its manifest and verify the device's MD5 before resetting the board.

## Measured performance

On a Wio Tracker L2, CodeCraft Flash wrote and verified an **813,792-byte image in 6.72 s**, compared with **6.91 s using Espressif esptool 5.7.0**. These are median process wall times from three runs per tool on the same board at 115200 baud. The **2.7% reduction** applies to this full-image workload.

On SenseCAP Watcher, the native Rust engine wrote and verified **12,482,033 bytes in 81.53 s** at 3 Mbaud with 16 KiB write blocks. Its 4 KiB baseline took 91.39 s, a **10.8% reduction in median elapsed time**. A fresh rc.8 run finished in **79.09 s**. Stock esptool stopped during RAM stub upload on the tested Watcher, so the Watcher percentage compares two CodeCraft configurations. [Measurements, run counts and reproduction commands](docs/benchmarks/README.md)

## What you can do

- Program a complete merged factory BIN, or select sector-aligned ranges for a partial update.
- Verify selected ranges without writing. Enable full byte readback when you need evidence beyond device MD5.
- Stream progress and structured diagnostics to a CLI or browser. Retry events identify the affected Flash interval and the protocol error.
- Generate a manifest from a local BIN or paste a deployment JSON. Firmware that implements `serial-json-v1` can accept typed settings after flashing and prove that they survived reboot.

## Quick start

From a checkout on macOS arm64 with Rust, Go and a C linker:

```sh
bash scripts/build-native.sh
./dist/codecraft-flash targets
./dist/codecraft-flash describe --target esp-idf/wio-tracker-l2 firmware.bin > manifest.json
./dist/codecraft-flash plan manifest.json
```

After confirming the board and its serial port, set `PORT` and run:

```sh
./dist/codecraft-flash flash --port "$PORT" --progress manifest.json firmware.bin
```

The [usage guide](docs/usage/README.md) covers the browser test page, local installation of **`@seeed-studio/codecraft-flash`**, the Go SDK, logging, readback and application configuration.

## Device coverage

The [catalog](go/targets.json) contains eight ESP32-S3 board profiles. Wio Tracker L2 and SenseCAP Watcher were tested on physical hardware. All eight profiles passed simulated ROM write and verify tests. Watcher uses the bottom USB-C ESP interface. SenseCAP Indicator requires an explicit `dx` or `gx` variant. The SDK accepts unsigned, unencrypted merged factory images. Application configuration depends on the firmware's own protocol support.

[Manifest schema](contracts/manifest-v1.schema.json) · [Example deployment](examples/typed-form-deployment.json) · [Rust CLI](rust/README.md) · [Espressif stub attribution](go/assets/PROVENANCE.md)
