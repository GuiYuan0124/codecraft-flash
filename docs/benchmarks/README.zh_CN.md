# 全量烧录性能测试

[English](README.md) · [逐轮数据](runs.json) · [使用指南](../usage/README.zh_CN.md)

## Wio Tracker L2 对比原版 esptool

板型为 Wio Tracker L2，使用原生 USB，配置波特率 115200，主机为 macOS 26.5.2 arm64，固件为 813,792 字节的 `wifi_scan` 工厂 BIN。两款工具都从地址零压缩传输并写入整个文件，执行设备 MD5 校验和复位。从进程启动计时到退出，包含主机准备、连接、写入、校验和复位。关闭额外的逐字节读回。原生 USB 的波特率设置无法直接换算成物理 UART 吞吐量。

| CLI | 第 1 轮 | 第 2 轮 | 第 3 轮 | 中位数 |
| --- | ---: | ---: | ---: | ---: |
| 乐鑫原版 esptool 5.7.0 | 6.907 秒 | 6.856 秒 | 7.128 秒 | 6.907 秒 |
| CodeCraft Flash rc.8，原生 Go/Rust，16 KiB | 6.703 秒 | 6.721 秒 | 6.785 秒 | 6.721 秒 |

已将已安装 CLI 中的 52 个 esptool Python 和 JSON 文件与 PyPI 上的 5.7.0 原始发行包逐字节核对，包含随包提供的 RAM stub。

执行顺序分别为 esptool → CodeCraft、CodeCraft → esptool、esptool → CodeCraft。本次中位耗时减少 **0.186 秒（2.7%）**。早期一次 4 KiB 写块测试中，原版 esptool 为 7.07 秒，CodeCraft 原生 Rust CLI 为 7.15 秒。不同设备、链路、块大小和镜像会改变结果，此结论仅适用于这里测量的 L2 镜像全量烧录。

## SenseCAP Watcher 对比原版 esptool

在 3 Mbaud 工况下，原版 esptool 5.7.0 上传 RAM stub 时收到 ROM 校验错误 `0107`，固件写入量为零。CodeCraft Flash rc.8 全量写入并校验同一份 12,482,033 字节镜像，用时 79.09 秒。这台设备没有原版成功耗时，无法计算提速比例。PCB 修订号未知。[逐轮记录](runs.json)

## Chrome 对比 SenseCraft App 的原版依赖

在与原生测试相同的设备、BIN 和波特率下，Chrome 158.0.8127.89 直接加载 npm 原包 `esptool-js@0.5.7`。bundle 与本地 SenseCraft App 安装的依赖逐字节一致。基线绕过应用加载器，保留原包的 Transport、RAM stub、压缩方式和默认写块。对照组调用 CodeCraft Web SDK，写块为 16 KiB。

| L2 浏览器执行器 | 第 1 轮 | 第 2 轮 | 第 3 轮 | 中位数 |
| --- | ---: | ---: | ---: | ---: |
| esptool-js 0.5.7 | 9.110 s | 9.083 s | 9.069 s | 9.083 s |
| CodeCraft Web rc.8 | 6.841 s | 6.854 s | 6.813 s | 6.841 s |

Watcher 指定镜像为 12,482,033 字节，CodeCraft 原生 CLI 全刷 79.09 秒，Chrome 全刷 80.80 秒。原版 Python 和浏览器工具均未取得成功耗时，Watcher 暂无可报告的相对提速。

Watcher 原包的三次尝试都在 `connect` 阶段报 `Guru Meditation Error detected`，尚未调用 `writeFlash`。

计时排除固件文件读取、串口选择和顶层 JS 模块加载。从烧录器创建或 SDK 调用开始，到写入、设备 MD5、复位和断开串口结束。CodeCraft 每轮的 Worker/WASM 初始化在计时内。两端关闭额外逐字节读回。

复现时使用 `npm pack esptool-js@0.5.7` 获取官方 bundle，直接调用 `new ESPLoader({transport: new Transport(port), baudrate})`、`main()`、`writeFlash()`、`after("hard_reset")`、`transport.disconnect()`。写入参数使用基址 0、完整 BIN 转为二进制字符串、压缩、保留 Flash 参数、关闭整片擦除；`calculateMD5Hash` 对原包传入的字节计算主机 MD5 并等待设备匹配。对照组调用 `flash(port, manifest, bytes, {writeBlockBytes: 16384})`。L2 每轮交替顺序。

[浏览器逐轮记录与原包摘要](browser-runs.json)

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

## 工程参考：CodeCraft 写块大小

原生 Rust 内核的块大小对比使用同一台 Watcher、同一份 12,482,033 字节的离线助手工厂 BIN、3 Mbaud 和设备 MD5 验证。压缩流均为 6,439,796 字节，覆盖 48 个区间。16 KiB 写块需传输 427 个 DATA 帧，4 KiB 需 1,606 个。帧确认次数减少，是耗时下降的原因之一。

| CodeCraft 写块 | 第 1 轮 | 第 2 轮 | 第 3 轮 | 中位数 |
| --- | ---: | ---: | ---: | ---: |
| 4 KiB | 91.15 秒 | 91.55 秒 | 91.39 秒 | 91.39 秒 |
| 16 KiB | 81.99 秒 | 81.53 秒 | 81.37 秒 | 81.53 秒 |

在这两种 CodeCraft 配置之间，中位耗时减少了 10.8%。
