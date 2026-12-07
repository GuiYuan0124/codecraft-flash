import {FlashError,buildPlan,parseDeployment,flash,verify,configure,validateValues,requestPort,grantedPorts,espProfile,targets,describeTarget} from '@seeed-studio/codecraft-flash';
import example from './watcher-deployment.json';
const $=id=>document.getElementById(id);
const hex=n=>'0x'+n.toString(16);
let base,plan,effective,granted,running=false;
let portGeneration=0;
let authorized=[];
async function refreshPort(){
  const generation=++portGeneration;
  const picker=$('portMode'),previous=picker.value;
  authorized=[];granted=undefined;
  for(const option of [...picker.options])if(option.value.startsWith('granted-'))option.remove();
  if(!base)return;
  try{
    const ports=await grantedPorts(base.target);
    if(generation!==portGeneration)return;
    authorized=ports;granted=ports.length===1?ports[0]:undefined;
    ports.forEach((_,i)=>picker.add(new Option('已授权串口 '+(i+1),'granted-'+i)));
    if([...picker.options].some(o=>o.value===previous))picker.value=previous;
  }catch{if(generation===portGeneration)granted=undefined;}
}
navigator.serial?.addEventListener('connect',refreshPort);
navigator.serial?.addEventListener('disconnect',refreshPort);
function acquire(){
  if(!navigator.serial)throw Error('请通过 Chrome 的 localhost 或 HTTPS 页面连接设备');
  if($('portMode').value.startsWith('granted-')){
    const port=authorized[Number($('portMode').value.slice(8))];
    if(port)return Promise.resolve(port);
  }
  return $('portMode').value==='known' && granted?Promise.resolve(granted):requestPort(base.target);
}
function saveBlob(name,blob){
  const url=URL.createObjectURL(blob);
  const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function download(name,json){
  saveBlob(name,new Blob([JSON.stringify(json,null,2)],{type:'application/json'}));
}
const diagnostics=[];
function beginLog(){
  diagnostics.length=0;
  $('logLines').replaceChildren();$('logPanel').hidden=true;$('logFeedback').textContent='';
}
function appendLog(event){
  diagnostics.push(event);
  const address=event.address===undefined?'':' @ '+hex(event.address);
  const line=new Date(event.timestampMs).toLocaleTimeString()+' '+event.level.toUpperCase()+' '+event.operation+'/'+event.stage+' '+event.code+(event.failureCode?' · '+event.failureCode:'')+address+' · '+event.message;
  $('logLines').append(document.createTextNode(line+'\n'));$('logPanel').hidden=false;
}
function logText(){return diagnostics.map(e=>JSON.stringify(e)).join('\n')+'\n';}
$('copyLog').onclick=async()=>{
  try{await navigator.clipboard.writeText(logText());$('logFeedback').textContent='已复制';}
  catch{$('logFeedback').textContent='浏览器未允许复制，可导出 JSONL。';}
};
$('saveLog').onclick=()=>saveBlob('mcu-flash.jsonl',new Blob([logText()],{type:'application/x-ndjson'}));
function renderFields(fields=[]){
  $('fields').replaceChildren();$('configBox').hidden=!fields.length;$('apply').checked=false;$('configFile').value='';
  for(const f of fields){
    const label=document.createElement('label'),input=document.createElement('input');
    label.textContent=f.name;input.dataset.key=f.key;input.type=f.secret?'password':f.type==='integer'?'number':'text';
    input.autocomplete='off';if(f.type==='integer')input.step='1';if(f.default!==undefined)input.value=String(f.default);
    label.append(input);$('fields').append(label);
  }
}
function readValues(){
  const out=Object.create(null);
  for(const input of $('fields').querySelectorAll('input')){
    if(input.value==='')continue;
    out[input.dataset.key]=input.type==='number'?input.valueAsNumber:input.value;
  }
  return validateValues(base.precheck_fields,out);
}
function parseRanges(){
  return $('ranges').value.trim().split(/\n+/).map(line=>{
    const pair=line.trim().split(/[ ,]+/);
    if(pair.length!==2 || pair.some(x=>!/^(0x[\da-f]+|\d+)$/i.test(x)))throw Error('每个区间需要起始地址和字节数');
    return {offset:Number(pair[0]),length:Number(pair[1])};
  });
}
function update(){
  plan=undefined;effective=undefined;$('flash').disabled=true;$('verify').disabled=true;$('export').disabled=true;
  $('rangesLabel').hidden=$('policy').value!=='selected-ranges';
  $('policy').querySelector('[value="quick-upgrade"]').disabled=!base?.upgradeRanges?.length;
  if(!base)return;
  try{
    effective={...base,writePolicy:$('policy').value,baud:Number($('baud').value),blockBytes:Number($('blockBytes').value),
      rangeBytes:Number($('rangeBytes').value),maxRetries:$('maxRetries').valueAsNumber};
    delete effective.ranges;
    if(effective.writePolicy==='selected-ranges')effective.ranges=parseRanges();
    plan=buildPlan(effective);$('flash').textContent=plan.writePolicy==='full-image'?'全量烧录':plan.writePolicy==='quick-upgrade'?'快速升级':'烧录指定区间';
    $('plan').textContent=[base.target+(base.variant?' / '+base.variant:''),espProfile(base.target).chip+' · '+plan.baud.toLocaleString()+' baud',(plan.writePolicy==='quick-upgrade'?'逐段比对，相同则跳过；其余区域保留。候选 ':'写入 ')+plan.writeBytes.toLocaleString()+' / '+plan.sizeBytes.toLocaleString()+' B',
      ...plan.ranges.map(r=>(plan.writePolicy==='quick-upgrade'?'比对 [':'写入 [')+hex(r.offset)+', '+hex(r.offset+r.length)+') · 擦除至 '+hex(r.eraseEnd)),'SHA-256 '+plan.sha256].join('\n');
    $('export').disabled=false;$('flash').disabled=running || $('image').files[0]?.size!==plan.sizeBytes;
    $('verify').disabled=$('flash').disabled;
    if($('image').files[0] && $('image').files[0].size!==plan.sizeBytes)$('plan').textContent+='\nBIN 大小与部署 JSON 不符。';
  }catch(e){$('plan').textContent=e.message;}
}
const baudPrompt = $('baud').options[0];
const espTargets = targets.filter(profile => profile.driver === 'esp-rom');
const commonBauds = espTargets[0]?.bauds.filter(rate => espTargets.every(profile => profile.bauds.includes(rate))) ?? [];
let templateBaud;
function showBaudOptions(profile, baud) {
  const select = $('baud');
  const rates = profile?.bauds ?? commonBauds;
  select.replaceChildren(...rates.map(rate => new Option(String(rate), String(rate))));
  if (!profile) select.prepend(baudPrompt);
  select.disabled = !rates.length;
  select.value = String(baud ?? profile?.defaultBaud ?? '');
}
showBaudOptions();
$('baud').addEventListener('input', () => {
  if (!base) templateBaud = Number($('baud').value) || undefined;
});
function templateProfile() {
  return targets.find(profile => profile.id === $('targetTemplate').value);
}
function loadManifest(){
  base=undefined;renderFields();$('status').textContent='';
  $('advancedBox').hidden=false;$('portLabel').hidden=false;
  const source = $('manifest').value.trim();
  templateBaud = undefined;
  if (!source) {
    showBaudOptions(templateProfile());
    $('plan').textContent = '等待部署 JSON。';
    void refreshPort();update();
    return;
  }
  try{
    base=parseDeployment(JSON.parse(source));
    const profile=espProfile(base.target);
    showBaudOptions(profile, base.baud);
    $('portMode').value=profile.transport==='watcher-bottom'?'known':'choose';
    const p=buildPlan(base);
    for(const key of ['rangeBytes','blockBytes','maxRetries'])$(key).value=String(p[key]);
    $('policy').value=p.writePolicy==='quick-upgrade'?'full-image':p.writePolicy;$('ranges').value=(base.ranges??[]).map(r=>hex(r.offset)+' '+hex(r.length)).join('\n');
    if(p.writePolicy==='selected-ranges')$('advanced').open=true;
    renderFields(base.precheck_fields);
  }catch(e){
    base=undefined;
    $('baud').replaceChildren(baudPrompt);
    $('baud').disabled = true;
    $('plan').textContent='部署 JSON 无效 · '+e.message;
  }
  void refreshPort();update();
}
for(const profile of targets)$('targetTemplate').add(new Option(profile.id,profile.id));
$('targetTemplate').onchange=()=>{
  const profile=templateProfile();
  if (!$('manifest').value.trim()) {
    if (!(profile?.bauds ?? commonBauds).includes(templateBaud)) templateBaud = undefined;
    showBaudOptions(profile, templateBaud);
  }
  const variants=profile?.variants??[];
  $('variantLabel').hidden=!variants.length;
  $('variantTemplate').replaceChildren(new Option('选择变体',''),...variants.map(v=>new Option(v,v)));
};
$('generate').onclick=async()=>{
  const file=$('image').files[0],target=$('targetTemplate').value;
  if(!file || !target){$('status').textContent='请选择合并固件和对应的目标板。';return;}
  $('inputs').disabled=true;
  try{
    const variant=$('variantTemplate').value || undefined;
    const useDisplayedRate = !$('baud').disabled && (!base || base.target === target);
    const baud = useDisplayedRate ? Number($('baud').value) : undefined;
    const m=await describeTarget(target,new Uint8Array(await file.arrayBuffer()),variant,baud);
    $('manifest').value=JSON.stringify(m,null,2);loadManifest();
  }catch(e){$('status').textContent=e.message;}
  finally{$('inputs').disabled=false;}
};
$('manifest').addEventListener('input',loadManifest);
$('example').onclick=()=>{$('manifest').value=JSON.stringify(example,null,2);loadManifest();};
for(const id of ['policy','baud','rangeBytes','blockBytes','maxRetries','ranges','image'])$(id).addEventListener('input',update);
$('export').onclick=()=>download('flash-manifest.json',effective);
$('exportValues').onclick=()=>{try{download('application-config.json',readValues());}catch(e){$('status').textContent=e.message;}};
$('configFile').onchange=async()=>{
  try{
    const file=$('configFile').files[0];if(!file)return;
    const values=validateValues(base.precheck_fields,JSON.parse(await file.text()));
    for(const input of $('fields').querySelectorAll('input'))input.value=String(values[input.dataset.key]??'');
    $('status').textContent='本地配置已载入，可以修改。';
  }catch{$('status').textContent='配置文件无效，请核对字段和类型。';}
};
const stageLabels = {
  prepare: '准备镜像', connect: '连接设备', compare: '比对升级分区', write: '写入固件', retry: '正在重试',
  verify: '校验设备 MD5', readback: '逐字节读回', 'readback-retry': '重试读回',
  reset: '复位设备', done: '固件校验完成',
};
function showProgress(event) {
  const bar = $('progress');
  bar.value = event.percent;
  bar.dataset.stage = event.stage;
  const count = event.totalBytes
    ? ' · ' + event.stageBytes.toLocaleString() + ' / ' + event.totalBytes.toLocaleString() + ' B'
    : '';
  const retries = event.retries ? ' · 已重试 ' + event.retries + ' 次' : '';
  const waitingForDigest = event.stage === 'verify' && event.stageBytes < event.totalBytes;
  const label = waitingForDigest ? '等待设备返回 MD5' : stageLabels[event.stage];
  $('progressLabel').textContent = label + ' ' + event.percent + '%' + count + retries;
}
async function run(configOnly=false,verifyOnly=false){
  let result;
  try{
    if(running)return;
    beginLog();
    const useConfig=!verifyOnly && (configOnly || $('apply').checked);
    const values=useConfig?readValues():undefined;
    running=true;$('inputs').disabled=true;
    $('flashProgress').hidden=configOnly;$('progress').value=0;delete $('progress').dataset.stage;
    $('upgradeResult').textContent='';$('progressLabel').textContent='等待设备 · 0%';$('status').textContent='';
    const port=await acquire();
    if(!configOnly){
      const bytes=new Uint8Array(await $('image').files[0].arrayBuffer());
      result=await (verifyOnly?verify:flash)(port,effective,bytes,{readback:$('readback').checked,writeBlockBytes:$('nativeBlock').value?Number($('nativeBlock').value):undefined,onProgress:showProgress,onLog:appendLog});
    }
    if(useConfig){
      $('status').textContent=result?'固件已校验，正在握手并写配置…':'正在握手并写配置…';
      if(result)await new Promise(r=>setTimeout(r,1000));
      const config=await configure(port,effective,values,{verifyReboot:$('verifyConfig').checked,onLog:appendLog});result={...result,configuration:config.status,...(config.rebootVerified?{rebootVerified:true,fields:config.fields,configBackend:config.backend}:{})};
    }
    if(result?.writePolicy==='quick-upgrade' && result.operation==='flash'){
      $('upgradeResult').textContent='实际写入 '+result.programmedBytes.toLocaleString()+' B · 相同跳过 '+result.skippedBytes.toLocaleString()+' B · 保留 '+result.preservedBytes.toLocaleString()+' B · '+(result.elapsedMs/1000).toFixed(2)+' 秒';
    }
    $('status').textContent=JSON.stringify(result,null,2);
  }catch(e){
    const failure=e instanceof FlashError ? {code:e.code,stage:e.stage,address:e.address,message:e.message} : undefined;
    $('status').textContent=result
      ? JSON.stringify({...result,configuration:'failed',configError:e.message,failure},null,2)
      : '失败 · '+(failure ? failure.code+' · '+(stageLabels[failure.stage]??failure.stage)+' · ' : '')+e.message;
  }
  finally{running=false;$('inputs').disabled=false;update();void refreshPort();}
}
$('flash').onclick=()=>run();$('verify').onclick=()=>run(false,true);$('configOnly').onclick=()=>run(true);
