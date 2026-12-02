# CodeCraft Flash 使用指南

[English](README.md) · [项目概览](../../README.zh_CN.md)

## 构建 CLI 和浏览器页面

从新检出的仓库根目录运行以下命令。原生端已在 macOS arm64、Go 1.24、Rust 1.89 和 C 链接器环境中验证。Web 构建使用 Node 24 和 npm。浏览器需要支持 Web Serial 和 WebAssembly JSPI，真机验收使用 macOS 上的 Chrome 158。

```sh
git clone https://github.com/Seeed-Solution/codecraft-flash.git
cd codecraft-flash
bash scripts/build-native.sh
./dist/codecraft-flash targets

rustup target add wasm32-wasip1
(cd web && npm ci && npm run build && mkdir -p ../dist && npm pack --pack-destination ../dist)
node scripts/build-demo.mjs
node scripts/serve-demo.mjs
```

打开[本地烧录页](http://127.0.0.1:18765/)。部署到其他主机时，通过 HTTPS 提供 `dist/site`，将 Worker 和 `core.wasm` 放在页面打包脚本旁。

## 全量烧录

选择为实际板型构建的工厂 BIN，将 `PORT` 设为已确认的串口。Watcher 使用底部 USB-C，选择 ESP32-S3 接口。Himax 接口的 USB 厂商和产品 ID 与其相同。

```sh
export PORT=/dev/cu.YOUR_CONFIRMED_PORT
./dist/codecraft-flash describe --target esp-idf/wio-tracker-l2 firmware.bin > manifest.json
./dist/codecraft-flash plan manifest.json
./dist/codecraft-flash flash --port "$PORT" --progress manifest.json firmware.bin
```

清单绑定板型、适用的变体、大小、SHA-256、起始地址和波特率。全量模式从地址零写入整个文件，包含填充字节。擦除覆盖所有触及的扇区，原有数据可能被覆盖。输入须为包含分区表与应用的合并工厂镜像。

在 Chrome 中粘贴完整部署 JSON 或 SDK 清单，选取对应 BIN，点击「全量烧录」。只有 BIN 时，可以在页面选择板型并生成清单。高级模式支持修改波特率、块大小、重试次数，或选择局部 Flash 区间。区间偏移与原始 BIN 中的偏移相同。起点须按 4 KiB 对齐，终点如果不是文件末尾也须对齐。[清单格式](../../contracts/manifest-v1.schema.json)

## 校验、日志与配置

```sh
./dist/codecraft-flash flash --port "$PORT" --readback --log manifest.json firmware.bin 2>flash.jsonl
./dist/codecraft-flash verify --port "$PORT" --readback manifest.json firmware.bin
./dist/codecraft-flash config --port "$PORT" --verify-reboot manifest.json values.json
```

第一条命令烧录并在启动前逐字节读回比对。第二条只读校验。应用启动后可能更新 NVS，后续校验可选择不可变区间。第三条要求固件支持 `serial-json-v1`，并在清单声明匹配的应用配置协议。页面按 `precheck_fields` 渲染表单，可导入本地参数值 JSON。凭据单独保存在参数文件中。固件烧录成功后，应用配置握手仍可能失败。

`onProgress` / `OnProgress` 提供阶段字节数、总量、重试次数和总百分比；成功复位后固件进度到 100%。`onLog` / `OnLog` 按顺序提供时间戳、操作、级别、阶段、事件码和说明，区间重试附带地址和原因。页面支持复制、导出日志。CLI 将 JSON Lines 日志写到 stderr，最终回执写到 stdout。需要逐行解析 stderr 时单独使用 `--log`。

## 接入 TypeScript

通过 GitHub Release 安装 TypeScript 包。在用户点击事件中调用串口选择器，将 `core-worker.js` 和 `core.wasm` 放在同一目录，可用 `workerURL` 指定 Worker 地址。

```sh
npm install https://github.com/Seeed-Solution/codecraft-flash/releases/download/v0.1.0/seeed-studio-codecraft-flash-0.1.0.tgz
```

```ts
import { flash, parseDeployment, requestPort } from '@seeed-studio/codecraft-flash';

async function program(deployment: unknown, file: File) {
  const manifest = parseDeployment(deployment);
  const port = await requestPort(manifest.target);
  const bytes = new Uint8Array(await file.arrayBuffer());
  return flash(port, manifest, bytes, {
    readback: true,
    onProgress: e => console.log(e.stage, e.percent),
    onLog: e => console.log(e.code, e.message),
  });
}
```

## 接入 Go

使用 `@main` 安装 `Seeed-Solution` 下的 Go 模块，Go 会将解析出的版本写入应用的 `go.mod`。历史标签 v0.1.0 声明的是迁移前的模块路径。macOS 和 Linux 的 arm64、amd64 原生静态库已随模块提供。启用 cgo 并安装 C 编译器。Debian/Ubuntu 还需要 `libudev-dev`。

```sh
go get github.com/Seeed-Solution/codecraft-flash/go@main
go install github.com/Seeed-Solution/codecraft-flash/go/cmd/codecraft-flash@main
```

```go
import (
    "context"
    "io"
    "log"

    flash "github.com/Seeed-Solution/codecraft-flash/go"
)

func program(ctx context.Context, port string, deployment []byte, image io.Reader) (flash.NativeResult, error) {
    manifest, err := flash.ReadDeployment(deployment)
    if err != nil {
        return flash.NativeResult{}, err
    }
    return flash.FlashNative(ctx, manifest, image, flash.NativeOptions{
        Port: port, Readback: true,
        OnProgress: func(e flash.Progress) { log.Printf("%s %d%%", e.Stage, e.Percent) },
        OnLog: func(e flash.LogEvent) { log.Printf("%s %s", e.Code, e.Message) },
    })
}
```

Go 的硬件操作需要启用 cgo。[支持的设备配置](../../go/targets.json) · [带类型参数的部署示例](../../examples/typed-form-deployment.json) · [复现性能测试](../benchmarks/README.zh_CN.md)
