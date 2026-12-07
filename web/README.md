# @seeed-studio/codecraft-flash

Flash and verify merged ESP firmware images over Web Serial. The TypeScript SDK runs the shared CodeCraft Rust engine in a WebAssembly worker. It requires a secure context and a browser with Web Serial and WebAssembly JSPI support.

Wio Terminal and Grove Beginner Kit sketch flashing uses the shared Rust core from the Go CLI or Chrome Web Serial.

```sh
npm install @seeed-studio/codecraft-flash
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

Call `program` from a user click. Serve `core-worker.js` and `core.wasm` together. If a bundler relocates these assets, pass the worker’s URL in the `workerURL` option.

[Usage guide](https://github.com/Seeed-Solution/codecraft-flash/tree/main/docs/usage) · [简体中文](https://github.com/Seeed-Solution/codecraft-flash/blob/main/web/README.zh_CN.md) · [Apache-2.0](https://github.com/Seeed-Solution/codecraft-flash/blob/main/LICENSE)
