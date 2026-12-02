# ESP RAM stubs and chip definitions

The native and WebAssembly cores embed the same Espressif v2.0.0 NOR stubs. Each JSON file is copied byte-for-byte from [esptool v5.7.0, stub set 2](https://github.com/espressif/esptool/tree/9873d4ea12a887fdbe9e769b43c5a121401ba3c4/esptool/targets/stub_flasher/2). The sources live in [rust/stubs](../../rust/stubs). This directory supplies the Apache-2.0 and MIT notices for the prebuilt native SDK and browser package. The SDK uses their text, initialized data and entry address.

[Chip definitions and asset SHA-256](../../contracts/esp-chips.json) follow the [pinned Espressif ROM target files](https://github.com/espressif/esptool/tree/9873d4ea12a887fdbe9e769b43c5a121401ba3c4/esptool/targets). ESP32-P4 revisions below 3.0 select the upstream esp32p4-rev1.json asset. The revision choice and chip inventory also match [espflash's loader](https://github.com/esp-rs/espflash/blob/ae4a595098b2c4aa0dea840b678dd2853726d64b/espflash/src/flasher/stubs.rs).
