# CodeCraft Flash

[English](README.md) · [使用指南](docs/usage/README.zh_CN.md) · [真机性能测试](docs/benchmarks/README.zh_CN.md)

通过 Go CLI 或 Chrome 网页烧录 ESP32-S3 工厂镜像。两个入口使用同一份 Rust 内核，按清单核对镜像，在设备端 MD5 校验通过后复位。

## 实测性能

在 Wio Tracker L2 上，全量写入并校验 **813,792 字节**，CodeCraft Flash 用时 **6.72 秒**，乐鑫原版 **esptool 5.7.0 用时 6.91 秒**。相同设备、固件和 115200 波特率，每款工具各测三轮，比较从进程启动到退出的中位数。此工况下，CodeCraft 的**总耗时减少 2.7%**。

在 SenseCAP Watcher 上，原生 Rust 内核以 3 Mbaud、16 KiB 写块全量写入并校验 **12,482,033 字节，中位用时 81.53 秒**。相同内核使用 4 KiB 写块时为 91.39 秒，**中位耗时减少 10.8%**。本轮 rc.8 全刷实测为 **79.09 秒**。原版 esptool 在这台 Watcher 上未通过 RAM stub 上传，因此 Watcher 的百分比来自 CodeCraft 两种配置之间的对比。[原始测量值、轮次和复现命令](docs/benchmarks/README.zh_CN.md)

## 支持的操作

- 全量写入合并工厂 BIN，或指定按扇区对齐的区间做局部更新。
- 对已烧录的区间做只读校验。需要核对每个字节时开启完整读回。
- 在 CLI 和浏览器订阅进度、结构化日志。重试事件携带受影响区间的地址和协议错误原因。
- 从本地 BIN 生成清单，或粘贴完整部署 JSON。实现 `serial-json-v1` 的固件可以在烧录后接收类型化配置，并验证重启后仍能读回。

## 快速开始

在装有 Rust、Go 和 C 链接器的 macOS arm64 环境，从仓库根目录运行：

```sh
bash scripts/build-native.sh
./dist/codecraft-flash targets
./dist/codecraft-flash describe --target esp-idf/wio-tracker-l2 firmware.bin > manifest.json
./dist/codecraft-flash plan manifest.json
```

确认目标板及串口后，设置 `PORT` 并执行：

```sh
./dist/codecraft-flash flash --port "$PORT" --progress manifest.json firmware.bin
```

[使用指南](docs/usage/README.zh_CN.md)提供浏览器测试页面启动方式、**`@seeed-studio/codecraft-flash`** 本地安装、Go SDK 接入、日志、逐字节读回和应用配置示例。

## 设备覆盖范围

[设备目录](go/targets.json)包含八款 ESP32-S3 的板型配置。Wio Tracker L2 与 SenseCAP Watcher 已完成真机验证，八款板型均通过模拟 ROM 写入和校验测试。Watcher 使用底部 USB-C 的 ESP 接口。SenseCAP Indicator 需要指定 `dx` 或 `gx` 变体。SDK 接受未签名、未加密的合并工厂镜像。应用参数配置取决于固件是否实现相应协议。

[清单格式](contracts/manifest-v1.schema.json) · [部署示例](examples/typed-form-deployment.json) · [Rust CLI](rust/README.zh_CN.md) · [乐鑫 RAM stub 来源](go/assets/PROVENANCE.md)
