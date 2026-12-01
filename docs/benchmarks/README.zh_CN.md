# 全量烧录性能测试

[English](README.md) · [逐轮数据](runs.json) · [使用指南](../usage/README.zh_CN.md)

## Wio Tracker L2 对比原版 esptool

板型为 Wio Tracker L2，使用原生 USB，配置波特率 115200，主机为 macOS 26.5.2 arm64，固件为 813,792 字节的 `wifi_scan` 工厂 BIN。两款工具都从地址零压缩传输并写入整个文件，执行设备 MD5 校验和复位。从进程启动计时到退出，包含主机准备、连接、写入、校验和复位。关闭额外的逐字节读回。原生 USB 的波特率设置无法直接换算成物理 UART 吞吐量。

| CLI | 第 1 轮 | 第 2 轮 | 第 3 轮 | 中位数 |
| --- | ---: | ---: | ---: | ---: |
| 乐鑫原版 esptool 5.7.0 | 6.907 秒 | 6.856 秒 | 7.128 秒 | 6.907 秒 |
| CodeCraft Flash rc.8，原生 Go/Rust，16 KiB | 6.703 秒 | 6.721 秒 | 6.785 秒 | 6.721 秒 |

执行顺序分别为 esptool → CodeCraft、CodeCraft → esptool、esptool → CodeCraft。本次中位耗时减少 **0.186 秒（2.7%）**。早期一次 4 KiB 写块测试中，原版 esptool 为 7.07 秒，CodeCraft 原生 Rust CLI 为 7.15 秒。不同设备、链路、块大小和镜像会改变结果，此结论仅适用于这里测量的 L2 镜像全量烧录。

## SenseCAP Watcher 底部 USB-C

原生 Rust 内核的块大小对比使用同一台 Watcher、同一份 12,482,033 字节的离线助手工厂 BIN、3 Mbaud 和设备 MD5 验证。压缩流均为 6,439,796 字节，覆盖 48 个区间。16 KiB 写块需传输 427 个 DATA 帧，4 KiB 需 1,606 个。帧确认次数减少，是耗时下降的原因之一。

| CodeCraft 写块 | 第 1 轮 | 第 2 轮 | 第 3 轮 | 中位数 |
| --- | ---: | ---: | ---: | ---: |
| 4 KiB | 91.15 秒 | 91.55 秒 | 91.39 秒 | 91.39 秒 |
| 16 KiB | 81.99 秒 | 81.53 秒 | 81.37 秒 | 81.53 秒 |

**耗时减少 10.8%** 来自 CodeCraft 的两个写块配置。原版 esptool 5.7.0 在这台 Watcher 上传 RAM stub 时收到 ROM 校验错误 `0107`，实际写入固件字节数为零，没有可比较的成功耗时。随后 CodeCraft rc.8 使用同一镜像完成全量写入与校验，实测 79.09 秒。两个结果均收录在[逐轮数据](runs.json)。两款测试板的 PCB 修订号均未知。

## 真机复现

按[使用指南](../usage/README.zh_CN.md)构建 CLI，在单独的 Python 环境安装原版 esptool 5.7.0。将 `PORT` 设为已确认的烧录接口，`TARGET`、`BAUD`、`IMAGE` 分别设为目标板型 ID、波特率和工厂 BIN。以下命令将写入设备。

```sh
python -m pip install 'esptool==5.7.0'
python -m esptool version
./dist/codecraft-flash describe --target "$TARGET" --baud "$BAUD" "$IMAGE" > manifest.json
./dist/codecraft-flash plan manifest.json

time python -m esptool --chip esp32s3 --port "$PORT" --baud "$BAUD" write-flash --compress 0x0 "$IMAGE"
time ./dist/codecraft-flash flash --port "$PORT" --write-block-bytes 16384 manifest.json "$IMAGE"
```

交替改变工具运行顺序，记录每轮从启动到退出的实际耗时。确认 esptool 报告原始镜像的完整写入字节数及哈希通过，或 CodeCraft 返回 `verified`、预期的 `programmedBytes` 和匹配的设备摘要，才计为成功样本。失败尝试单独保留。Watcher 块大小对比使用同一条 CodeCraft 命令，分别填写 `4096`、`16384`，保持镜像、波特率、端口和校验模式一致。差分写入、跳过未变化镜像、只擦除填充区和完整字节读回属于不同工况。[乐鑫 write-flash 文档](https://docs.espressif.com/projects/esptool/en/latest/esp32s3/esptool/basic-commands.html)
