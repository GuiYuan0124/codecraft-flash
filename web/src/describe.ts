import {hasFactoryLayout} from './factory.js';
import {buildPlan,type Manifest,type ProgrammingBaud} from './plan.js';
import {espProfile} from './targets.js';

/** Bind a publisher-selected target and variant to the complete bytes of a factory BIN. */
export async function describeTarget(target:string, bytes:Uint8Array<ArrayBuffer>, variant?:string, baud?:ProgrammingBaud):Promise<Manifest>{
  const profile=espProfile(target);
  if(bytes.length>profile.layoutBytes || !hasFactoryLayout(bytes,profile.layoutBytes))
    throw Error('Expected a merged factory BIN for the selected target');
  const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  const manifest:Manifest={version:1,target:profile.id,format:profile.format,address:0,sizeBytes:bytes.length,
    sha256:Array.from(digest,b=>b.toString(16).padStart(2,'0')).join(''),
    baud:baud??profile.defaultBaud,writePolicy:'full-image',erasePolicy:'touched-sectors',
    ...(variant!==undefined?{variant}:{})};
  buildPlan(manifest);
  return manifest;
}
