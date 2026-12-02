import {hostFailure} from './errors.js';
import {buildPlan, type Field, type Manifest} from './plan.js';
import {withOperationLog, type FlashLogEvent} from './log.js';
import {runCore} from './esp-rom.js';

export function validateValues(fields: Field[], input: unknown): Record<string,string | number> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw hostFailure('config.invalid','prepare','Configuration must be an object');
  const values = input as Record<string,unknown>;
  if (Object.keys(values).some(k => !fields.some(f => f.key === k))) throw hostFailure('config.invalid','prepare','Unknown configuration key');
  const result: Record<string,string | number> = Object.create(null);
  for (const f of fields) {
    const v = Object.hasOwn(values,f.key) ? values[f.key] : f.default;
    if (v === undefined && !f.required) continue;
    if (f.type === 'integer' ? !Number.isSafeInteger(v) : typeof v !== 'string' || (f.required && !v.length)) throw hostFailure('config.invalid','prepare','Invalid configuration field');
    result[f.key] = v as string | number;
  }
  return result;
}
export async function configure(port: SerialPort, manifest: Manifest, input: unknown, opts: {verifyReboot?:boolean;signal?:AbortSignal;onLog?:(event:FlashLogEvent)=>void} = {}) {
  return withOperationLog('config',opts.onLog,opts.signal,async emit=>{
    buildPlan(manifest);
    const spec = manifest.post_flash_config;
    if (!spec || !manifest.precheck_fields) throw hostFailure('config.invalid','prepare','Firmware has no declared configuration protocol');
    const values = validateValues(manifest.precheck_fields,input);
    if (JSON.stringify(values).length > 8192) throw hostFailure('config.invalid','prepare','Configuration is too large');
    const request={op:'config',port:'web-serial',manifest,values,verifyReboot:!!opts.verifyReboot,nonce:crypto.randomUUID()};
    const result=await runCore<{status:'saved';rebootVerified:boolean;fields:number;backend:string}>(port,request,new Uint8Array(),opts,emit);
    return opts.verifyReboot?result:{status:result.status};
  });
}
