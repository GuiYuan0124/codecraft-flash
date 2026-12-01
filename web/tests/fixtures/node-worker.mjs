import {parentPort,workerData} from 'node:worker_threads';
import {readFile} from 'node:fs/promises';
globalThis.postMessage=(msg,opts)=>parentPort.postMessage(msg,Array.isArray(opts)?opts:opts?.transfer);
globalThis.fetch=async url=>new Response(await readFile(url));
await import(workerData.url);
parentPort.on('message',data=>globalThis.onmessage({data}));
