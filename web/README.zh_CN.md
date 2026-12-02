# @seeed-studio/codecraft-flash

通过 Web Serial 烧录和校验 ESP32-S3 工厂镜像。TypeScript SDK 在 WebAssembly Worker 中运行共享的 CodeCraft Rust 内核。页面需要安全上下文，浏览器需要支持 Web Serial 和 WebAssembly JSPI。

```sh
npm install https://github.com/Seeed-Solution/codecraft-flash/releases/download/v0.1.0/seeed-studio-codecraft-flash-0.1.0.tgz
```

```ts
import { flash, parseDeployment, requestPort } from '@seeed-studio/codecraft-flash';

async function program(deployment: unknown, file: File) {
  const manifest = parseDeployment(deployment);
  const port = await requestPort(manifest.target);
  const image = new Uint8Array(await file.arrayBuffer());
  return flash(port, manifest, image, {
    onProgress: event => console.log(event.stage, event.percent),
    onLog: event => console.log(event.code, event.message),
  });
}
```

在用户点击时调用 `program`。将 `core-worker.js` 和 `core.wasm` 放在同一目录。如果打包工具调整了资源位置，可用 `workerURL` 指定 Worker 的 URL。

[使用指南](https://github.com/Seeed-Solution/codecraft-flash/blob/main/docs/usage/README.zh_CN.md) · [English](https://github.com/Seeed-Solution/codecraft-flash/blob/main/web/README.md) · [Apache-2.0](https://github.com/Seeed-Solution/codecraft-flash/blob/main/LICENSE)
