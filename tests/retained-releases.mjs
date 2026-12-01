import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFile,readdir} from 'node:fs/promises';
import {join,basename,resolve,dirname} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const directory=resolve(process.argv[2]);
const sdk=await import(pathToFileURL(resolve(process.argv[3]??join(root,'web/dist/index.js'))));
const cli=process.env.MCU_FLASH || join(root,'dist/codecraft-flash');
const go=(...args)=>JSON.parse(execFileSync(cli,args,{encoding:'utf8'}));
const result=[];
for(const file of (await readdir(directory,{recursive:true})).sort()){
  if(!file.endsWith('/release/manifest.json'))continue;
  const path=join(directory,file);
  const release=JSON.parse(await readFile(path,'utf8'));
  const m=sdk.parseDeployment(release),plan=sdk.buildPlan(m);
  const bin=join(dirname(path),basename(release.image.file));
  const bytes=new Uint8Array(await readFile(bin));
  await sdk.verifyArtifact(plan,bytes);
  assert.deepEqual(go('plan',path),plan);
  const opts=['--target',m.target,...(m.variant?['--variant',m.variant]:[])];
  assert.deepEqual(go('describe',...opts,bin),m);
  assert.deepEqual(sdk.parseDeployment(go('block',...opts,bin)),m);
  result.push({target:m.target,variant:m.variant??null,example:release.example,size:m.sizeBytes,sha256:m.sha256});
}
assert.ok(result.length>0,'no retained firmware found');
console.log(JSON.stringify({status:'passed',scope:'offline retained images and CLI/Web plan equality',cases:result},null,2));
