# Full-image flashing benchmarks

[简体中文](README.zh_CN.md) · [Machine-readable runs](runs.json) · [Usage guide](../usage/README.md)

## Wio Tracker L2 versus stock esptool

Wio Tracker L2, native USB, 115200 configured baud, macOS 26.5.2 arm64, 813,792-byte `wifi_scan` factory BIN. Both tools used compression, wrote the entire image at address zero, verified device MD5 and reset the board. The timer spans process launch to exit and includes host preparation, serial connection, write, verification and reset. Optional byte-by-byte readback was disabled. The configured line rate on a native USB port does not imply a physical 115200-bit/s UART transfer.

| CLI | Run 1 | Run 2 | Run 3 | Median |
| --- | ---: | ---: | ---: | ---: |
| Espressif esptool 5.7.0 | 6.907 s | 6.856 s | 7.128 s | 6.907 s |
| CodeCraft Flash rc.8, native Go/Rust, 16 KiB | 6.703 s | 6.721 s | 6.785 s | 6.721 s |

We matched all 52 esptool Python and JSON files in the installed CLI against Espressif’s 5.7.0 PyPI distribution, including the bundled RAM stubs.

The order was esptool → CodeCraft, CodeCraft → esptool, then esptool → CodeCraft. Median elapsed time decreased by **0.186 s (2.7%)** in this sample. An earlier single pair with 4 KiB CodeCraft blocks measured 7.07 s for stock esptool and 7.15 s for CodeCraft's native Rust CLI. Board, transport, block size and workload matter. These measurements cover complete writes of one L2 image.

## Watcher desktop clock

On December 1, 2026, we downloaded `merged-binary.bin` from the deployment record for CodeCraft Hub application 128748. The image is **385,008 bytes** with a flash address of `0x0`. The Hub record declares `full_flash=false`. This benchmark forced a complete rewrite of the BIN and erased the sectors it covers. Both clients used the same Watcher's bottom USB-C ESP interface, 3 Mbaud, compression and 16 KiB write blocks. SDK operation times include device MD5 verification.

| CodeCraft Flash rc.8 | Run 1 | Run 2 | Run 3 | Median |
| --- | ---: | ---: | ---: | ---: |
| Native CLI, Go / Rust | 5.58 s | 5.67 s | 6.57 s | **5.67 s** |
| Google Chrome, TypeScript / Rust WASM | 5.52 s | 5.56 s | 5.57 s | **5.56 s** |

At 921600, 460800, 230400 and 115200 baud, Espressif’s hosted Web Serial flasher returned status `1,7` while uploading the RAM stub, before any firmware write. Stock Python esptool 5.7.0 returned RAM checksum error `0107` at 3 Mbaud, 921600 and 115200. Four additional compressed `--no-stub` attempts also failed to complete. Neither stock baseline produced a full-flash duration for computing a relative speedup. [Espressif’s official web flasher](https://espressif.github.io/esptool-js/)

At a matched 115200 baud, one CodeCraft Chrome run completed in **26.71 s**, while the native CLI failed during writing. At 921600 both CodeCraft clients failed while reading JEDEC capacity. The first independent verification after Chrome run 3 returned a whole-image MD5 mismatch. Its cause remains undetermined. Supplemental native and Chrome flashes each matched all 385,008 bytes before reset. After the supplemental Chrome flash and reboot, an independent native readback also matched every byte. The final boot log showed the application loading and starting. The boot observation did not test the display or clock synchronization. [Per-run data, image hashes and readback results](watcher-desktop-clock.json)

## SenseCAP Watcher full-image flash

On December 1, 2026, both clients used the same Watcher's bottom USB-C ESP interface and the same 12,482,033-byte offline-assistant factory BIN at address `0x0`. CodeCraft rewrote the full image, erased the affected sectors, used compression and 16 KiB write blocks, and verified the device MD5 on every run. The table uses SDK operation times. Manual port selection and the separate boot observation are outside the timer.

| CodeCraft Flash rc.8 at 3 Mbaud | Run 1 | Run 2 | Run 3 | Median |
| --- | ---: | ---: | ---: | ---: |
| Native CLI, Go / Rust | 77.60 s | 78.89 s | 78.92 s | **78.89 s** |
| Google Chrome, TypeScript / Rust WASM | 80.99 s | 81.13 s | 80.97 s | **80.99 s** |

| Espressif baseline | Baud settings tested | Watcher result |
| --- | --- | --- |
| Python esptool 5.7.0, default stub | 3,000,000 and 921,600 | ROM checksum error `0107` during RAM stub upload. Zero firmware bytes written. |
| Hosted esptool-js page, Chrome Web Serial | 921,600, 460,800, 230,400 and 115,200 | All four settings offered by the page returned status `1,7` during RAM stub upload. Zero firmware bytes written. |

At the matched 921,600 setting, both the CodeCraft CLI and Chrome client also failed while reading JEDEC flash capacity. Four additional compressed `--no-stub` attempts with the stock Python CLI did not complete. Neither Espressif baseline has a verified elapsed time for this image, so a relative Watcher speedup cannot be calculated. The final reboot log showed the application loading from flash and starting. PCB revision was unavailable. [Espressif’s official flasher](https://espressif.github.io/esptool-js/) · [Per-run timings, failures and boot observations](watcher-full-flash.json)

To reproduce the browser baseline, select Web Serial and the Watcher's ESP port on the official page, then click Connect. After a successful connection, select the complete BIN at `0x0`, keep flash mode, frequency and size, leave Erase all unchecked, and click Program. The first attempt used Chrome’s serial chooser. The remaining three reused the same site’s granted port and checked its OS descriptor. The run record identifies the exact bundle served by Espressif by SHA-256.

## Chrome versus the unpatched SenseCraft App dependency

Chrome 158.0.8127.89 loaded the stock npm distribution of esptool-js 0.5.7 directly on the same boards, images and baud settings as the CLI tests. Its bundle matched the installed SenseCraft App dependency byte for byte. The baseline bypassed the application loader and retained the stock Transport, RAM stub, compression and default write blocks. The CodeCraft Web SDK used a 16 KiB write block.

| L2 browser executor | Run 1 | Run 2 | Run 3 | Median |
| --- | ---: | ---: | ---: | ---: |
| esptool-js 0.5.7 | 9.110 s | 9.083 s | 9.069 s | 9.083 s |
| CodeCraft Web rc.8 | 6.841 s | 6.854 s | 6.813 s | 6.841 s |

In the earlier 3 Mbaud harness, a single CodeCraft CLI process took 79.09 s and a single Chrome invocation took 80.80 s on the same Watcher image. These wall-clock samples use the timing boundaries in the archived runs. [CLI data](runs.json) · [Browser data](browser-runs.json)

The stock package reported `Error: Guru Meditation Error detected` in the `connect` phase on all three Watcher attempts, before the call to writeFlash.

Timing excludes firmware file loading, serial port selection and top-level JS module import. It spans loader construction or SDK invocation through writing, device MD5, reset and disconnect. CodeCraft worker and WASM initialization are inside each timed run. Both clients disabled optional byte readback.

To reproduce, fetch the original bundle using `npm pack esptool-js@0.5.7`. Call `new ESPLoader({transport: new Transport(port), baudrate})`, `main()`, `writeFlash()`, `after("hard_reset")` and `transport.disconnect()`. Supply the whole BIN as a binary string at address 0, enable compression, keep image flash parameters, disable whole-chip erase and supply a host `calculateMD5Hash` callback over the bytes supplied by stock esptool-js. Confirm the device digest matches. For CodeCraft use `flash(port, manifest, bytes, {writeBlockBytes: 16384})`. Alternate tool order on L2.

[Browser samples and stock bundle digest](browser-runs.json)

## Reproduce on a confirmed board

Build the CLI following the [usage guide](../usage/README.md). Install stock esptool 5.7.0 in a separate Python environment. Set `PORT` to the device's programming interface and `TARGET`, `BAUD` and `IMAGE` to the matching target ID, rate and factory BIN. The commands below write the device.

```sh
python -m pip install 'esptool==5.7.0'
python -m esptool version
./dist/codecraft-flash describe --target "$TARGET" --baud "$BAUD" "$IMAGE" > manifest.json
./dist/codecraft-flash plan manifest.json

time python -m esptool --chip esp32s3 --port "$PORT" --baud "$BAUD" write-flash --compress 0x0 "$IMAGE"
time ./dist/codecraft-flash flash --port "$PORT" --write-block-bytes 16384 manifest.json "$IMAGE"
```

Alternate tool order and record each process wall time. Accept a sample only after esptool reports the full original byte count and verified hash, or CodeCraft reports `verified`, the expected `programmedBytes` and matching device digest. Retain failed attempts separately. For the Watcher block-size test, repeat the CodeCraft command with `4096` and `16384`. Keep the image, rate, port and verification mode fixed. Differential writes, skip-unchanged shortcuts, erase-only padding and full byte readback are separate workloads. [Espressif write-flash documentation](https://docs.espressif.com/projects/esptool/en/latest/esp32s3/esptool/basic-commands.html)

## Engineering reference: CodeCraft block sizes

In a native Rust engine block-size comparison, the same Watcher and 12,482,033-byte offline-assistant factory BIN used 3 Mbaud and device MD5 verification. The matched compressed streams were 6,439,796 bytes. Across 48 intervals, 16 KiB blocks require 427 DATA frames versus 1,606 at 4 KiB. Fewer frame acknowledgements account for part of the elapsed-time reduction.

| CodeCraft write block | Run 1 | Run 2 | Run 3 | Median |
| --- | ---: | ---: | ---: | ---: |
| 4 KiB | 91.15 s | 91.55 s | 91.39 s | 91.39 s |
| 16 KiB | 81.99 s | 81.53 s | 81.37 s | 81.53 s |

The median reduction between these two CodeCraft configurations was 10.8%.
