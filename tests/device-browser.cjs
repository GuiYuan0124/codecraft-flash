// Hardware acceptance: normal page entry with an OS-confirmed, already granted port.
const {chromium}=require(process.env.PLAYWRIGHT||'playwright-core');
const {readFileSync,writeFileSync,existsSync}=require('node:fs');
const {spawnSync}=require('node:child_process');
const path=require('node:path');
const http=require('node:http');
async function main(){
 const {PORT,PROFILE,MANIFEST,IMAGE,OUTPUT,VALUES,ORIGIN='http://127.0.0.1:18765',BRIDGE='303a:1001'}=process.env;
 if(!PORT||!PROFILE||!MANIFEST||!IMAGE||!OUTPUT||existsSync(OUTPUT))throw Error('Expected a confirmed port, profile, release and fresh evidence path');
 const usb=BRIDGE.split(':').map(n=>parseInt(n,16));
 let server;
 if(process.env.SERVE==='1'){
  const routes={'/':['index.html','text/html'],'/app.js':['app.js','text/javascript'],'/core-worker.js':['core-worker.js','text/javascript'],'/core.wasm':['core.wasm','application/wasm']};
  server=http.createServer((req,res)=>{const file=routes[req.url];if(!file){res.writeHead(404).end();return;}res.setHeader('Content-Type',file[1]);res.end(readFileSync(path.resolve(__dirname,'../dist/site',file[0])));});
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(Number(new URL(ORIGIN).port),'127.0.0.1',resolve);});
 }
 let context;
 try{
  context=await chromium.launchPersistentContext(PROFILE,{channel:'chrome',headless:false,args:['--no-first-run']});
  const page=context.pages()[0];await page.goto(ORIGIN);
  const raw=readFileSync(MANIFEST,'utf8');
  await page.locator('#manifest').fill(raw);await page.locator('#image').setInputFiles(IMAGE);
  const info=await page.evaluate(async()=> (await navigator.serial.getPorts()).map(p=>p.getInfo()));
  const indices=info.map((p,i)=>({p,i})).filter(x=>x.p.usbVendorId===usb[0]&&x.p.usbProductId===usb[1]);
  // The Watcher profile filters grants before assigning UI indexes. Match the
  // actual descriptor; its Himax interface shares the same VID/PID.
  const watcher=BRIDGE.toLowerCase()==='1a86:55d2';
  let selected=false;
  for(let ix=0;ix<indices.length;ix++){
   const i=indices[ix].i;
   await page.evaluate(async i=>{const p=(await navigator.serial.getPorts())[i];await p.open({baudRate:115200});globalThis.acceptancePort=p;},i);
   let match;
   try{
    const f=spawnSync('/usr/sbin/lsof',['-F','cn',PORT,PORT.replace('/cu.','/tty.')],{encoding:'utf8'});match=/Google Chr/i.test(f.stdout);
   }finally{await page.evaluate(()=>globalThis.acceptancePort.close());}
   if(match){await page.locator('#portMode').selectOption('granted-'+(watcher?ix:i));selected=true;break;}
  }
  if(!selected)throw Error('No Chrome serial grant matched '+PORT+' at '+ORIGIN);
  let editedField;
  if(VALUES){
   await page.locator('#configFile').setInputFiles(VALUES);await page.waitForFunction(()=>document.querySelector('[data-key=wifi_ssid]').value.length>0);
   if(process.env.EDIT_TEST_INTEGER==='1'){
     const input=page.locator('[data-key=report_interval_s]');
     const before=Number(await input.inputValue());
     if(!Number.isSafeInteger(before)||!Number.isSafeInteger(before+1))throw Error('Expected a test integer');
     await input.fill(String(before+1));
     if(Number(await input.inputValue())!==before+1)throw Error('Integer form edit failed');
     editedField={key:'report_interval_s',type:'integer',changedAfterImport:true};
   }
   await page.locator('#verifyConfig').check();
  }
  const configOnly=process.env.CONFIG_ONLY==='1';
  if(process.env.WRITE_BLOCK_BYTES){
    const advanced=page.locator('#advanced');
    if(!await advanced.evaluate(el=>el.open))await advanced.locator('summary').click();
    await page.locator('#nativeBlock').selectOption(process.env.WRITE_BLOCK_BYTES);
  }
  if(!configOnly){await page.locator('#readback').evaluate((el,on)=>el.checked=on,process.env.READBACK!=='0');if(VALUES)await page.locator('#apply').check();}
  const verifyOnly=process.env.VERIFY_ONLY==='1';
  if(configOnly)await page.evaluate(()=>{
    globalThis.acceptanceConfigOps=[];
    const write=WritableStreamDefaultWriter.prototype.write;
    WritableStreamDefaultWriter.prototype.write=function(chunk){
      if(chunk instanceof Uint8Array){
        try{const op=JSON.parse(new TextDecoder().decode(chunk)).op;
          if(['config.info','config.set','config.get'].includes(op))globalThis.acceptanceConfigOps.push(op);
        }catch{}
      }
      return write.call(this,chunk);
    };
  });
  await page.exposeFunction('acceptanceStage',(stage)=>console.log(new Date().toISOString(),stage));
  await page.evaluate(()=>{
    const bar=document.getElementById('progress');
    const label=document.getElementById('progressLabel');
    const samples=globalThis.acceptanceProgress=[];
    new MutationObserver(()=>{
      const stage=bar.dataset.stage;
      if(!stage)return;
      const sample={stage, percent:bar.value, text:label.textContent};
      if(samples.at(-1)?.text===sample.text)return;
      if(samples.at(-1)?.stage!==stage)globalThis.acceptanceStage(stage);
      samples.push(sample);
    }).observe(bar,{attributes:true,attributeFilter:['value','data-stage']});
  });
  await page.locator(configOnly?'#configOnly':verifyOnly?'#verify':'#flash').click();
  await page.waitForFunction(()=>!document.getElementById('inputs').disabled,null,{timeout:1800000});
  const status=await page.locator('#status').textContent();let result;
  try{result=JSON.parse(status);}catch{result={status:'failed',error:status};}
  const ops=configOnly?await page.evaluate(()=>globalThis.acceptanceConfigOps):undefined;
  const progress=await page.evaluate(()=>globalThis.acceptanceProgress);
  const download=page.waitForEvent('download');
  await page.locator('#saveLog').click();
  const diagnostics=readFileSync(await (await download).path(),'utf8').trim().split('\n').map(line=>JSON.parse(line));
  if(!diagnostics.length || diagnostics[0].code!=='operation.started' ||
     !['operation.completed','operation.failed','operation.cancelled'].includes(diagnostics.at(-1).code))throw Error('Invalid exported diagnostic log');
  const record={...result,diagnostics,...(!configOnly?{progress}:{}),...(editedField?{editedField}:{}),...(ops?{sentConfigOps:ops}:{}),chrome:context.browser().version(),observedAt:new Date().toISOString()};
  writeFileSync(OUTPUT,JSON.stringify(record,null,2)+'\n');console.log(record);
  if(!configOnly && result.status==='verified'){
   if(!progress.length || progress.at(-1).stage!=='done' || progress.at(-1).percent!==100 ||
      progress.some((p,i)=>p.percent<(progress[i-1]?.percent??0) || (p.stage!=='done' && p.percent===100)))throw Error('Invalid visible SDK progress');
  }
  if((verifyOnly && (result.operation!=='verify' || result.programmedBytes!==0 || result.readbackBytes!==result.writeBytes)) || (!configOnly && result.status!=='verified') || (VALUES && result.rebootVerified!==true))throw Error('Physical case failed');
 }finally{if(context)await context.close();if(server)server.close();}
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
