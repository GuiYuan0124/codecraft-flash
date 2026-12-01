import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {device,BrowserWorker} from './fixtures/rom-fixture.mjs';
globalThis.Worker=BrowserWorker;
import {targets,buildPlan,parseDeployment,verifyArtifact,flash,verify} from '../dist/index.js';

const image=new Uint8Array(65536+96);
image.fill(255);image[0]=image[65536]=233;image[12]=image[65536+12]=9;image[13]=image[65536+13]=0;
const entry=new DataView(image.buffer,32768,32);
entry.setUint16(0,0x50aa,true);entry.setUint8(2,0);entry.setUint32(4,65536,true);entry.setUint32(8,1048576,true);
const hash=(algo,bytes)=>createHash(algo).update(bytes).digest('hex');
function manifest(profile){return {version:1,target:profile.id,format:profile.format,address:0,sizeBytes:image.length,
  sha256:hash('sha256',image),baud:profile.defaultBaud,writePolicy:'full-image',erasePolicy:'touched-sectors',
  ...(profile.variants.length?{variant:profile.variants[0]}:{})};}
for(const profile of targets)test(profile.id+' simulated ROM write and verify',async t=>{
  const m=manifest(profile);
  const fake=device(profile,profile.physicalBytes/1048576);
  const r=await flash(fake.port,m,image,{readback:true});
  assert.equal(r.target,profile.id);assert.equal(r.status,'verified');assert.equal(r.writeBytes,image.length);
  assert.equal(r.readbackBytes,image.length);assert.equal(fake.writes(),1);assert.equal(r.digests[0].md5,hash('md5',image));
});
test('Physical size mismatch stops before erase or write',async t=>{
  const p=targets.find(x=>x.id.endsWith('reterminal-sticky'));
  assert.equal(p.layoutBytes,16*1048576);assert.equal(p.physicalBytes,32*1048576);
  const fake=device(p,16);
  await assert.rejects(flash(fake.port,manifest(p),image),/capacity mismatch/);
  assert.equal(fake.writes(),0);
});
test('Reject conflicting SKU, variant, high speed and application-only input',async()=>{
  const p=targets.find(x=>x.id.endsWith('sensecap-indicator'));
  const m=manifest(p);
  assert.throws(()=>buildPlan({...m,baud:3000000}));
  assert.throws(()=>buildPlan({...m,variant:'unknown'}));
  assert.throws(()=>parseDeployment({type:'flash-firmware',config:{
    mcu_target:p.id,device_id:'113991315',flash_mode:'bin',flash_address:'0x0',write_policy:'full_image',
    firmware_size:String(m.sizeBytes),firmware_sha256:m.sha256,flash_baud_rate:115200}}));
  const app=image.slice(65536);
  await assert.rejects(verifyArtifact(buildPlan({...m,sizeBytes:app.length,sha256:hash('sha256',app)}),app),/merged factory BIN/);
});

test('Byte readback rejects corrupted data even after a matching device MD5',async()=>{
  const p=targets.find(x=>x.id.endsWith('wio-tracker-l2'));
  const fake=device(p,16,true);
  const events=[],logs=[];
  await assert.rejects(flash(fake.port,manifest(p),image,{readback:true,onProgress:e=>events.push(e),onLog:e=>logs.push(e)}),/byte readback mismatch|read stream digest mismatch/);
  assert.ok(events.some(e=>e.stage==='readback'));
  assert.equal(logs.at(-1).code,'operation.failed');assert.equal(logs.at(-1).stage,'readback');
  assert.match(logs.at(-1).message,/mismatch/);assert.equal(logs.filter(e=>e.level==='error').length,1);
  assert.ok(events.every(e=>e.percent<100 && e.stage!=='done'));
  assert.equal(fake.writes(),1);
});

test('Watcher retries a truncated read at the same baud with a smaller packet, without rewriting flash', async()=>{
  const profile=targets.find(board=>board.id.endsWith('sensecap-watcher'));
  const fake=device(profile,32,'truncate-once');
  const events=[], logs=[];
  const result=await flash(fake.port,{...manifest(profile),baud:3000000,maxRetries:1},image,{readback:true,onProgress:e=>events.push(e),onLog:e=>logs.push(e)});
  const warning=logs.find(e=>e.code==='readback.retry');
  assert.equal(warning.level,'warn');assert.equal(warning.address,0);assert.equal(warning.stage,'readback');
  assert.match(warning.message,/incorrect read packet length/);
  assert.equal(logs[0].code,'operation.started');assert.equal(logs.at(-1).code,'operation.completed');
  assert.ok(logs.every(e=>e.operation==='flash' && Number.isSafeInteger(e.timestampMs)));
  const retry=events.findIndex(e=>e.stage==='readback-retry');
  assert.ok(retry>0);
  assert.equal(events[retry].percent,events[retry-1].percent);
  assert.equal(events[retry].stageBytes,0);
  assert.equal(events.at(-1).retries,1);
  assert.deepEqual(result.readbackBauds,[3000000]);
  assert.deepEqual(result.readbackBlockBytes,[512,256]);
  assert.equal(result.readbackRetries,1);
  assert.equal(result.readbackBytes,image.length);
  assert.equal(fake.writes(),1);
});

test('Watcher ROM RAM checksum recovery verifies chip identity before starting a NOR write',async()=>{
  const p=targets.find(t=>t.id.endsWith('sensecap-watcher'));
  const stable=device(p,p.physicalBytes/1048576,false,'reject-once');
  const logs=[];
  const result=await flash(stable.port,manifest(p),image,{onLog:e=>logs.push(e)});
  const warning=logs.find(e=>e.code==='connect.stub_retry');
  assert.equal(warning.stage,'connect');assert.equal(warning.address,undefined);assert.equal(warning.level,'warn');
  assert.equal(result.connectionRetries,1);
  assert.equal(result.backend,'rust-wasm-esp32s3');
  assert.equal(stable.writes(),1);
  const switched=device(p,p.physicalBytes/1048576,false,'swap-after-reject');
  await assert.rejects(flash(switched.port,manifest(p),image),/identity changed/);
  assert.equal(switched.writes(),0);
});

test('Selected ranges report confirmed phase bytes and finish only after reset',async()=>{
  const profile=targets.find(p=>p.id.endsWith('wio-tracker-l2'));
  const fake=device(profile,16);
  const ranges=[{offset:0,length:4096},{offset:65536,length:96}];
  const m={...manifest(profile),writePolicy:'selected-ranges',ranges};
  const total=4192;
  for(const verifyOnly of [false,true]){
    const events=[];
    const result=await (verifyOnly?verify:flash)(fake.port,m,image,{readback:!verifyOnly,onProgress:e=>events.push(e)});
    assert.equal(result.programmedBytes,verifyOnly?0:total);
    assert.equal(events[0].stage,'prepare');
    assert.equal(events.at(-2).stage,'reset');
    assert.equal(events.at(-1).stage,'done');
    assert.equal(events.at(-1).percent,100);
    for(const [i,e] of events.entries()){
      assert.ok(e.percent >= (events[i-1]?.percent??0));
      if(e.stage!=='done')assert.ok(e.percent<100);
      if(verifyOnly)assert.equal(e.completedBytes,0);
    }
    for(const phase of (verifyOnly?['verify']:['write','verify','readback'])){
      const samples=events.filter(e=>e.stage===phase);
      assert.deepEqual(samples.map(e=>e.stageBytes),[0,4096,total]);
      assert.ok(samples.every(e=>e.totalBytes===total));
    }
    if(verifyOnly)assert.ok(events.every(e=>!['write','readback'].includes(e.stage)));
  }
});

test('Aborting during preparation delivers no successful completion event',async()=>{
  const profile=targets.find(p=>p.id.endsWith('wio-tracker-l2'));
  const fake=device(profile,16);
  const controller=new AbortController();
  const events=[],logs=[];
  await assert.rejects(flash(fake.port,manifest(profile),image,{
    onLog:e=>logs.push(e),
    signal:controller.signal,
    onProgress(e){
      events.push(e);
      if(e.stage==='prepare')controller.abort(new Error('cancelled by SDK consumer'));
    },
  }),/cancelled by SDK consumer/);
  assert.deepEqual(events.map(e=>e.stage),['prepare']);
  assert.equal(logs.at(-1).code,'operation.cancelled');assert.equal(logs.at(-1).level,'warn');
  assert.equal(fake.writes(),0);
});
