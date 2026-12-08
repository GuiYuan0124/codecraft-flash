import {hostFailure} from './errors.js';
import {hasFactoryLayout,imageSha256} from './factory.js';
import {buildPlan,type Manifest,type ProgrammingBaud} from './plan.js';
import {espProfile} from './targets.js';

/** Bind a publisher-selected target and variant to the complete bytes of a factory BIN. */
export async function describeTarget(target:string, bytes:Uint8Array<ArrayBuffer>, variant?:string, baud?:ProgrammingBaud):Promise<Manifest>{
  const profile=espProfile(target);
  if(bytes.length>profile.layoutBytes || !hasFactoryLayout(bytes,profile.layoutBytes,profile.chipId,profile.bootOffset))
    throw hostFailure('image.factory_layout_mismatch','prepare','Expected a merged factory BIN for the selected target');
  const manifest:Manifest={version:1,target:profile.id,format:profile.format,address:0,sizeBytes:bytes.length,
    sha256:await imageSha256(bytes),
    baud:baud??profile.defaultBaud,writePolicy:'full-image',erasePolicy:'touched-sectors',
    ...(variant!==undefined?{variant}:{})};
  buildPlan(manifest);
  return manifest;
}
