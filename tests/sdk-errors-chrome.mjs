// Real Chrome + the packaged WASM worker. The serial device is a simulated ROM.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {device} from '../web/tests/fixtures/rom-fixture.mjs';
const {chromium}=createRequire(import.meta.url)('playwright-core');
const dist=new URL('../web/dist/',import.meta.url);
const targets=JSON.parse(await readFile(new URL('../go/targets.json',import.meta.url)));
const profile=targets.find(p=>p.id==='esp-idf/wio-tracker-l2');
const image=Buffer.alloc(65536+96,0xff);
for(const at of [0,65536]){image[at]=0xe9;image.writeUInt16LE(9,at+12);}
image.writeUInt16LE(0x50aa,32768);image[32770]=0;
image.writeUInt32LE(65536,32772);image.writeUInt32LE(1048576,32776);
const manifest={version:1, target:profile.id, format:profile.format,address:0,
  sizeBytes:image.length,sha256:createHash('sha256').update(image).digest('hex'),
  baud:115200,writePolicy:'full-image',erasePolicy:'touched-sectors',maxRetries:0};

test('Chrome forwards Rust fault codes, stage, address zero and secondary reset failure',async()=>{
  const server=createServer(async(req,res)=>{
    if(req.url==='/'){res.end('<!doctype html><title>SDK errors</title>');return;}
    const file=req.url.slice(1);
    if(!/^[\w-]+\.(js|wasm)$/.test(file)){res.writeHead(404).end();return;}
    try{
      const body=await readFile(new URL(file,dist));
      res.writeHead(200,{'Content-Type':file.endsWith('.wasm')?'application/wasm':'text/javascript'}).end(body);
    }catch{res.writeHead(404).end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  let browser;
  try{
    browser=await chromium.launch({channel:'chrome',headless:true});
    for(const [scenario,code,stage] of [
      ['wrong-chip','chip.mismatch','connect'],['disconnect','transport.io','write'],
      ['verify-reset','verify.md5_mismatch','verify'],
    ]){
      const page=await browser.newPage();
      const silicon=scenario==='wrong-chip'?targets.find(p=>p.id==='esp/esp32c3'):profile;
      let compared=false;
      const fake=device(profile,16,false,'',silicon,300,op=>{
        if(scenario==='disconnect' && op===0x11)throw Error('injected transfer failure');
        if(op===0x13)compared=true;
        if(scenario==='verify-reset' && compared && op===9)throw Error('injected reset failure');
      });
      // Drain the fixture synchronously into an async stream owned by Chrome.
      let reader, pump;
      await page.exposeFunction('openFixture',async()=>{
        await fake.port.open();reader=fake.port.readable.getReader();
        pump=(async()=>{for(;;){const {done,value}=await reader.read();if(done)return;
          await page.evaluate(bytes=>window.receiveFixture(bytes),[...value]);}})();
      });
      await page.exposeFunction('closeFixture',async()=>{await reader.cancel();await pump;reader.releaseLock();await fake.port.close();});
      await page.exposeFunction('writeFixture',async bytes=>{
        const writer=fake.port.writable.getWriter();
        try{await writer.write(Uint8Array.from(bytes));}finally{writer.releaseLock();}
      });
      await page.goto('http://127.0.0.1:'+server.address().port);
      const got=await page.evaluate(async({manifest,image,scenario})=>{
        const sdk=await import('/index.js');
        const port={
          getInfo:()=>({}), async setSignals(){}, async close(){await window.closeFixture();},
          async open(){this.readable=new ReadableStream({start(c){window.receiveFixture=bytes=>c.enqueue(Uint8Array.from(bytes));}});
            await window.openFixture();},
          get writable(){return new WritableStream({write:b=>window.writeFixture([...b])});}
        };
        const logs=[];
        try{await sdk[scenario==='verify-reset'?'verify':'flash'](port,manifest,Uint8Array.from(image),{onLog:e=>logs.push(e)});}
        catch(e){return {typed:e instanceof sdk.FlashError,code:e.code,stage:e.stage,address:e.address,cleanup:e.cleanup?.code,log:logs.at(-1)?.failureCode};}
      },{manifest,image:[...image],scenario});
      assert.equal(got?.typed,true);assert.equal(got.code,code);assert.equal(got.log,code);
      assert.equal(got.stage,stage);assert.equal(got.address,scenario==='wrong-chip'?undefined:0);
      assert.equal(got.cleanup,scenario==='verify-reset'?'reset.failed':undefined);
      await page.close();
    }
  }finally{await browser?.close();await new Promise(resolve=>server.close(resolve));}
});
