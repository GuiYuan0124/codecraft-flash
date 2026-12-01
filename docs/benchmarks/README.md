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

## SenseCAP Watcher versus stock esptool

At 3 Mbaud, stock esptool 5.7.0 returned ROM checksum error `0107` during RAM stub upload and wrote zero firmware bytes. CodeCraft Flash rc.8 wrote and verified the same 12,482,033-byte image in 79.09 s. There is no stock completion time on this unit from which to compute a speedup. PCB revision was unavailable. [Run record](runs.json)

## Chrome versus the unpatched SenseCraft App dependency

Chrome 158.0.8127.89 loaded the stock npm distribution of esptool-js 0.5.7 directly on the same boards, images and baud settings as the CLI tests. Its bundle matched the installed SenseCraft App dependency byte for byte. The baseline bypassed the application loader and retained the stock Transport, RAM stub, compression and default write blocks. The CodeCraft Web SDK used a 16 KiB write block.

| L2 browser executor | Run 1 | Run 2 | Run 3 | Median |
| --- | ---: | ---: | ---: | ---: |
| esptool-js 0.5.7 | 9.110 s | 9.083 s | 9.069 s | 9.083 s |
| CodeCraft Web rc.8 | 6.841 s | 6.854 s | 6.813 s | 6.841 s |

On the 12,482,033-byte Watcher image, CodeCraft completed a verified full flash in 79.09 s from the CLI and 80.80 s in Chrome. Neither stock flasher completed on the tested Watcher, so no relative speedup is reported for that board.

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
