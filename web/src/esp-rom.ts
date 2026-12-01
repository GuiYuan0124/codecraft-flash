import {withOperationLog, type FlashLogEvent, type Diagnostic} from './log.js';
import {buildPlan,type Manifest} from './plan.js';
import {espProfile} from './targets.js';
import {matchesPort} from './transport.js';
import {claim,release} from './port.js';
import {BrowserLink} from './serial-link.js';

export interface FlashProgress {
    stage: 'prepare' | 'connect' | 'write' | 'retry' | 'verify' | 'readback' | 'readback-retry' | 'reset' | 'done';
    /** Cumulative confirmed image bytes written. Zero for verify-only operations. */
    completedBytes: number;
    /** Confirmed bytes within the active phase, including on retry events. */
    stageBytes: number;
    /** Selected image bytes for a metered phase. Zero for phases without byte counts. */
    totalBytes: number;
    /** Whole-operation work percentage. Reaches 100 after successful reset. */
    percent: number;
    /** Cumulative connection, write and readback retries in this operation. */
    retries: number;
}
export interface FlashOptions{signal?:AbortSignal;onLog?:(event:FlashLogEvent)=>void;onProgress?:(e:FlashProgress)=>void;readback?:boolean;workerURL?:URL;writeBlockBytes?:number}
export type FlashResult=ReturnType<typeof buildPlan>&{status:'verified';backend:string;operation:'flash'|'verify';programmedBytes:number;connectionRetries:number;digests:{offset:number;length:number;md5:string}[];
 compressedBytes:number;retries:number;connectMs:number;writeMs:number;verifyMs:number;elapsedMs:number;readbackBytes:number;readbackMs:number;readbackRetries:number;readbackBauds?:number[];readbackBlockBytes?:number[];capacityBytes:number;effectiveBlockBytes:number};
export function flash(port:SerialPort,manifest:Manifest,input:Uint8Array,opts:FlashOptions={}):Promise<FlashResult>{
 return execute(port,manifest,input,opts,false);
}
export function verify(port:SerialPort,manifest:Manifest,input:Uint8Array,opts:FlashOptions={}):Promise<FlashResult>{
 return execute(port,manifest,input,opts,true);
}
async function execute(port:SerialPort,manifest:Manifest,input:Uint8Array,opts:FlashOptions,verifyOnly:boolean):Promise<FlashResult>{
 const op=verifyOnly?'verify':'flash';
 return withOperationLog(op,opts.onLog,opts.signal,async emit=>{
   const plan=buildPlan(manifest);
   if(input.length!==plan.sizeBytes)throw Error('Image size mismatch');
   if(!matchesPort(espProfile(plan.target),port))throw Error('Serial bridge mismatch');
   const request={op,port:'web-serial',manifest,readback:!!opts.readback,writeBlockBytes:opts.writeBlockBytes};
   return runCore<FlashResult>(port, request, input, opts, emit);
 });
}
export async function runCore<T>(port:SerialPort,request:Record<string,unknown>,input:Uint8Array,opts:FlashOptions={},emit?:(event:Diagnostic)=>void):Promise<T>{
 const operation=request.op;
 if(opts.onLog && !emit && (operation==='flash' || operation==='verify' || operation==='config')){
   return withOperationLog(operation,opts.onLog,opts.signal,observer=>runCore<T>(port,request,input,opts,observer));
 }
 opts.signal?.throwIfAborted();
 claim(port);
 const link=new BrowserLink(port,request.op!=='config');
 let worker:Worker|undefined,abort:(()=>void)|undefined;
 let inFlight:Promise<unknown>=Promise.resolve();
 try{
   worker=new Worker(opts.workerURL??new URL('./core-worker.js',import.meta.url),{type:'module'});
   const w=worker,bytes=Uint8Array.from(input),info=port.getInfo();
   return await new Promise<T>((resolve,reject)=>{
     abort=()=>{w.terminate();reject(opts.signal!.reason??Error('Cancelled'));};
     opts.signal?.addEventListener('abort',abort,{once:true});
     w.onerror=e=>reject(Error(e.message));w.onmessageerror=()=>reject(Error('Worker message decoding failed'));
     w.onmessage=({data})=>{
       if(data.type==='log'){emit?.(data.event);return;}
       if(data.type==='progress'){try{opts.onProgress?.(data.value);}catch(e){reject(e);}return;}
       if(data.type==='finish'){try{if(data.error)reject(Error(data.error));else resolve(JSON.parse(data.result));}catch(e){reject(e);}return;}
       inFlight=link.dispatch(data.op,data.args).then(value=>{
         const copy=value?Uint8Array.from(value):undefined;
         w.postMessage({type:'reply',id:data.id,value:copy},copy?[copy.buffer]:[]);
       }).catch(error=>w.postMessage({type:'reply',id:data.id,error:String(error)}));
     };
     w.postMessage({type:'start',request,bytes,logs:!!emit,vid:info.usbVendorId??0,pid:info.usbProductId??0},[bytes.buffer]);
   });
 }finally{
   if(abort)opts.signal?.removeEventListener('abort',abort);
   if(worker){worker.onmessage=null;worker.terminate();}
   try{await inFlight;await link.close();}finally{release(port);}
 }
}
