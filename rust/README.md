# Native Rust ESP32-S3 flasher

[简体中文](README.zh_CN.md)

Build from the local MCU Flash SDK checkout with `cargo build --locked --release --manifest-path rust/Cargo.toml`. The native executable embeds the board catalog and the pinned Espressif RAM stub.  Cargo uses the existing [board catalog](../go/targets.json) and [RAM stub and licenses](../go/assets/PROVENANCE.md) at build time.

Cargo places ordinary release builds at `rust/target/release/mcu-esptool`. To build a locally trained PGO executable, install `llvm-tools-preview` for the active Rust toolchain and run `rust/bench/build-pgo.sh deployment.json firmware.bin rust/target/release/mcu-esptool-local`. The script trains offline with the supplied BIN and the Rust library tests. The measured macOS candidate also used physical device profiles.

```sh
rust/target/release/mcu-esptool plan deployment.json
rust/target/release/mcu-esptool prepare --jobs 4 deployment.json firmware.bin
rust/target/release/mcu-esptool probe --target esp-idf/sensecap-watcher --port "$PORT"
rust/target/release/mcu-esptool flash --port "$PORT" deployment.json firmware.bin
rust/target/release/mcu-esptool flash --port "$PORT" --readback deployment.json firmware.bin
rust/target/release/mcu-esptool verify --port "$PORT" --readback deployment.json firmware.bin
rust/target/release/mcu-esptool read-flash --target esp-idf/sensecap-watcher --port "$PORT" --address 0x10000 --length 4096 app-sample.bin
```

Default flash physically programs all image bytes. Optional `--erase-padding` issues a sector erase for each whole aligned interval consisting exclusively of 0xFF. Both policies verify exactly the same original-file MD5.

Native flash accepts an explicit `--write-block-bytes 16384` override. Valid packet sizes are 1024, 2048, 4096, 8192 and 16384 bytes. Shared manifest limits continue to apply during initial parsing. The result reports the effective size after transport qualification.

For explicit byte comparison, `flash` and `verify` accept `--readback --read-block-bytes 4096`. Allowed initial read packets are 128, 256, 512, 1024, 2048 and 4096 bytes. Watcher defaults to 512. On receive errors it reduces the packet size within the manifest retry budget. The output lists every packet size actually used.

A deployment can be an SDK manifest, a CodeCraft factory release, or a Hub document with one firmware block. Full mode covers the image from zero through its last byte and verifies the device MD5. Use manifest ranges for partial writes. The last touched sector can extend beyond the last image byte. Factory SHA-256 and board layout validation precede serial I/O. The executor checks the USB bridge when the board declares one, ESP32-S3 ROM security state and physical flash capacity.

The report distinguishes covered bytes, programmed bytes, erase-only bytes, transmitted deflate bytes, retries, device MD5 and optional byte-readback time. `elapsedMs` includes image preparation and reset. The byte comparison runs before application boot. Independent verification of an already running deployment should select immutable ranges when the application updates NVS. Range export commits a new local file only after the device digest matches.

A verified C1/00 checksum rejection on FLASH_DEFL_DATA spends one retry to send the same sequence again with conservative UART pacing. The pinned stub checks this checksum before dispatching the write. Ambiguous acknowledgements require reconnect, chip identity verification and interval replay. The retry budget is shared within the interval. Results expose frameRetries and rangeReplays. [Espressif stub v2.0.0 command handler](https://github.com/espressif/esp-flasher-stub/blob/v2.0.0/src/command_handler.c)

The local candidate targets unprotected ESP32-S3 factory BINs. Both [SDK entry points](../README.md) call the Rust provisioning protocol. Physical acceptance covers Watcher and L2 on macOS arm64.

[Hardware benchmarks](../docs/benchmarks/README.md)
