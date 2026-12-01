# Full-image flashing benchmarks

[简体中文](README.zh_CN.md) · [Machine-readable runs](runs.json) · [Usage guide](../usage/README.md)

## Wio Tracker L2 versus stock esptool

Wio Tracker L2, native USB, 115200 configured baud, macOS 26.5.2 arm64, 813,792-byte `wifi_scan` factory BIN. Both tools used compression, wrote the entire image at address zero, verified device MD5 and reset the board. The timer spans process launch to exit and includes host preparation, serial connection, write, verification and reset. Optional byte-by-byte readback was disabled. The configured line rate on a native USB port does not imply a physical 115200-bit/s UART transfer.

| CLI | Run 1 | Run 2 | Run 3 | Median |
| --- | ---: | ---: | ---: | ---: |
| Espressif esptool 5.7.0 | 6.907 s | 6.856 s | 7.128 s | 6.907 s |
| CodeCraft Flash rc.8, native Go/Rust, 16 KiB | 6.703 s | 6.721 s | 6.785 s | 6.721 s |

The order was esptool → CodeCraft, CodeCraft → esptool, then esptool → CodeCraft. Median elapsed time decreased by **0.186 s (2.7%)** in this sample. An earlier single pair with 4 KiB CodeCraft blocks measured 7.07 s for stock esptool and 7.15 s for CodeCraft's native Rust CLI. Board, transport, block size and workload matter. These measurements cover complete writes of one L2 image.

## SenseCAP Watcher over the bottom USB-C port

In a native Rust engine block-size comparison, the same Watcher and 12,482,033-byte offline-assistant factory BIN used 3 Mbaud and device MD5 verification. The matched compressed streams were 6,439,796 bytes. Across 48 intervals, 16 KiB blocks require 427 DATA frames versus 1,606 at 4 KiB. Fewer frame acknowledgements account for part of the elapsed-time reduction.

| CodeCraft write block | Run 1 | Run 2 | Run 3 | Median |
| --- | ---: | ---: | ---: | ---: |
| 4 KiB | 91.15 s | 91.55 s | 91.39 s | 91.39 s |
| 16 KiB | 81.99 s | 81.53 s | 81.37 s | 81.53 s |

The **10.8% reduction** compares the two block sizes inside CodeCraft. In the stock esptool comparison on this Watcher, esptool 5.7.0 returned ROM checksum error `0107` while uploading its RAM stub. It wrote zero firmware bytes and produced no comparable completion time. CodeCraft rc.8 then wrote and verified the complete image in 79.09 s. Both outcomes are in the [run record](runs.json). Hardware PCB revisions were unavailable. Results describe these units and images.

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
