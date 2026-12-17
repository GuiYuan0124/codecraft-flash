import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildPlan,parseDeployment,verifyArtifact,validateValues,configure} from '../dist/index.js';
import {BrowserWorker} from './fixtures/rom-fixture.mjs';
globalThis.Worker=BrowserWorker;
const read=p=>JSON.parse(readFileSync(new URL(p,import.meta.url)));
const {base,cases}=read('../../go/testdata/plans.json');
for(const c of cases)test(c.name,()=>{
  const input={...base,...c.patch};
  if(c.ok)assert.equal(buildPlan(input).writeBytes,c.bytes);
  else assert.throws(()=>buildPlan(input));
});
test('Hub JSON roundtrip and reject erase-all',()=>{
  const d=read('../../examples/watcher-deployment.json');
  assert.deepEqual(parseDeployment(d),base);
  d.deployment.blocks[0].config.full_flash=true;assert.throws(()=>parseDeployment(d));
});
// Hub v1.2：Field.tooltip / max_bytes / minimum / maximum 可解析；sensecraft_capabilities 透传不进 Manifest；未知 Field 键仍拒绝
test('Field tooltip and Hub sensecraft_capabilities passthrough',()=>{
  const d=read('../../examples/typed-form-deployment.json');
  d.deployment.blocks[0].config.sensecraft_capabilities=['wifi','serial-json-v1'];
  d.deployment.blocks[0].config.precheck_fields[1].tooltip='2.4GHz SSID';
  d.deployment.blocks[0].config.precheck_fields[1].max_bytes=32;
  d.deployment.blocks[0].config.precheck_fields[3].minimum=1;
  d.deployment.blocks[0].config.precheck_fields[3].maximum=3600;
  const m=parseDeployment(d);
  assert.equal(m.precheck_fields[1].tooltip,'2.4GHz SSID');
  assert.equal(m.precheck_fields[1].max_bytes,32);
  assert.equal(m.precheck_fields[3].minimum,1);
  assert.equal(m.precheck_fields[3].maximum,3600);
  assert.equal('sensecraft_capabilities' in m,false);
  assert.equal(buildPlan(m).writeBytes>0,true);
  // 当前硬件固件声明 serial-json-v2，清单校验必须放行，不能只认 Muse 的 v1。
  const v2={...m,post_flash_config:{...m.post_flash_config,protocol:'serial-json-v2'}};
  assert.equal(buildPlan(v2).writeBytes>0,true);
  const badProtocol={...m,post_flash_config:{...m.post_flash_config,protocol:'serial-json-v3'}};
  assert.throws(()=>buildPlan(badProtocol));
  const bad={...m,precheck_fields:[{key:'wifi_ssid',name:'Wi-Fi',type:'string',info:'legacy'}]};
  assert.throws(()=>buildPlan(bad));
  const badNum={...m,precheck_fields:[{key:'wifi_ssid',name:'Wi-Fi',type:'string',max_bytes:'32'}]};
  assert.throws(()=>buildPlan(badNum));
});
test('Reject wrong source SHA-256 before connecting',async()=>{
  const bytes=new Uint8Array(32);bytes[0]=233;bytes[12]=9;
  await assert.rejects(verifyArtifact(buildPlan({...base,sizeBytes:32}),bytes),/SHA-256/);
});
const configured=parseDeployment(read('../../examples/typed-form-deployment.json'));
const values={api_token:'test-only',wifi_ssid:'00123',wifi_password:'test-only',report_interval_s:60};
function simulatedPort(appID,saves=true) {
  let stream;const ops=[];
  const port={getInfo:()=>({usbVendorId:0x1a86,usbProductId:0x55d2}),open:async()=>{},close:async()=>{},
    readable:new ReadableStream({start(c){stream=c;}}),
    writable:new WritableStream({write(chunk){
      const req=JSON.parse(new TextDecoder().decode(chunk));ops.push(req.op);
      const reply=req.op==='config.info'?{app_id:appID,protocol:'serial-json-v1',schema_version:1}:{saved:saves};
      if(req.op==='config.set'){assert.equal(req.values.wifi_ssid,'00123');assert.equal(req.values.report_interval_s,60);}
      stream.enqueue(new TextEncoder().encode('boot log\n'+JSON.stringify({...reply,ok:true,id:req.id})+'\n'));
    }})};
  return {port,ops};
}
test('Provisioning requires a matching identity before sending values',async()=>{
  const {port,ops}=simulatedPort('another-app');
  await assert.rejects(configure(port,configured,values),/identity/);
  assert.deepEqual(ops,['config.info']);assert.equal(port.readable.locked,false);assert.equal(port.writable.locked,false);
});
test('Persistent acknowledgement required',async()=>{
  await assert.rejects(configure(simulatedPort('watcher-sdk-test',false).port,configured,values),/storage/);
  assert.deepEqual(await configure(simulatedPort('watcher-sdk-test').port,configured,values),{status:'saved'});
  assert.throws(()=>validateValues(configured.precheck_fields,{...values,report_interval_s:'60'}));
});
test('A saved acknowledgement cannot hide a value lost on reboot',async()=>{
  let boot=0,stream;
  const port={
    getInfo:()=>({usbVendorId:0x1a86,usbProductId:0x55d2}),
    async open(){boot++;this.readable=new ReadableStream({start(c){stream=c;}});
      this.writable=new WritableStream({write(bytes){
        const q=JSON.parse(new TextDecoder().decode(bytes));
        const reply=q.op==='config.info'?{app_id:'watcher-sdk-test',schema_version:1,protocol:'serial-json-v1',boot_id:String(boot)}:
          q.op==='config.set'?{saved:true}:{values:{...values,wifi_ssid:'123'}};
        stream.enqueue(new TextEncoder().encode(JSON.stringify({...reply,ok:true,id:q.id})+'\n'));
      }});},async close(){},async setSignals(){}
  };
  await assert.rejects(configure(port,configured,values,{verifyReboot:true}),/Persistent configuration mismatch/);
});

test('Configuration diagnostics retain steps and exclude submitted credentials on failure',async()=>{
  const logs=[];
  const secret='sentinel-private-credential';
  const input={...values,api_token:secret,wifi_password:secret};
  await assert.rejects(configure(simulatedPort('watcher-sdk-test',false).port,configured,input,{onLog:e=>logs.push(e)}),/storage/);
  assert.ok(logs.some(e=>e.stage==='config.set' && e.code==='stage.started'));
  assert.equal(logs.at(-1).code,'operation.failed');
  assert.ok(logs.every(e=>e.operation==='config'));
  assert.equal(JSON.stringify(logs).includes(secret),false);
});
