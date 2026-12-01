# Rust 原生 ESP32-S3 烧录器

[English](README.md)

在本地 MCU Flash SDK 目录执行 `cargo build --locked --release --manifest-path rust/Cargo.toml`。原生程序内嵌板型目录及固定版本的 Espressif RAM stub，macOS 候选版位于 `rust/target/release/mcu-esptool`。构建时使用已有的[板型目录](../go/targets.json)和 [RAM stub 来源及许可证](../go/assets/PROVENANCE.md)。

普通 Cargo release 产物位于 `rust/target/release/mcu-esptool`。要重建本地 PGO 版本，给当前 Rust 工具链安装 `llvm-tools-preview`，然后运行 `rust/bench/build-pgo.sh deployment.json firmware.bin rust/target/release/mcu-esptool-local`。脚本使用指定 BIN 和 Rust 库测试离线训练。实测的 macOS 候选版还使用了真机采集的 profile。

```sh
rust/target/release/mcu-esptool plan deployment.json
rust/target/release/mcu-esptool prepare --jobs 4 deployment.json firmware.bin
rust/target/release/mcu-esptool probe --target esp-idf/sensecap-watcher --port "$PORT"
rust/target/release/mcu-esptool flash --port "$PORT" deployment.json firmware.bin
rust/target/release/mcu-esptool flash --port "$PORT" --readback deployment.json firmware.bin
rust/target/release/mcu-esptool verify --port "$PORT" --readback deployment.json firmware.bin
rust/target/release/mcu-esptool read-flash --target esp-idf/sensecap-watcher --port "$PORT" --address 0x10000 --length 4096 app-sample.bin
```

默认全刷实际编程全部镜像字节。可选的 `--erase-padding` 对完整扇区对齐且全部为 0xFF 的区间执行擦除，两种模式均校验原始镜像的同一份 MD5。

原生 CLI 可用 `flash --write-block-bytes 16384` 指定写入包大小，可选 1024、2048、4096、8192、16384 字节。共享清单仍按原 SDK 的限制解析，结果中的 `effectiveBlockBytes` 是串口识别后实际采用的包大小。

要逐字节比对，可在 `flash` 或 `verify` 使用 `--readback --read-block-bytes 4096`。起始读包可选 128、256、512、1024、2048、4096 字节，Watcher 默认 512。接收出错时会按清单的重试额度缩小读包，结果列出实际采用的大小。

部署 JSON 接受 SDK 清单、CodeCraft 工厂固件发布清单和包含一个固件块的 Hub 文档。全量模式从地址零覆盖整个镜像，并校验设备 MD5。局部烧录的范围由清单指定，最后一个扇区的擦除边界可能超出镜像末尾。SDK 在打开串口前检查文件 SHA-256 及板型布局，在写入前校验已声明的 USB 桥、ESP32-S3 ROM 安全状态和物理 Flash 容量。

结果分别记录覆盖量、编程量、仅擦除量、压缩发送量、重试次数、设备 MD5 和可选的逐字节读回耗时。`elapsedMs` 包含主机准备和设备复位。整镜像的逐字节比对在应用启动前进行。应用可能在启动后修改 NVS，独立校验已运行的固件时可选择不可变区间。区间导出会在设备摘要匹配后创建一个新的本地文件。

收到 FLASH_DEFL_DATA 的 C1/00 校验拒绝时，SDK 使用较保守的串口节奏，重发相同序号的数据帧。固定版本的 stub 在安排写入前检查这个校验值。应答不确定时，SDK 重新连接、核对芯片身份并重刷区间。两种恢复方式共享区间重试额度，结果分别记录 frameRetries 和 rangeReplays。[Espressif stub v2.0.0 命令处理源码](https://github.com/espressif/esp-flasher-stub/blob/v2.0.0/src/command_handler.c)

本地候选版面向未启用保护的 ESP32-S3 工厂 BIN。[Go 与 TypeScript SDK](../README.zh_CN.md) 均调用 Rust 应用配置协议。真机验收范围为 macOS arm64 上的 Watcher 和 L2。

[真机性能对比](../docs/benchmarks/README.zh_CN.md)
