// Timestamps are Unix milliseconds at the point each binding delivers the event.
export type FlashOperation = 'flash' | 'verify' | 'config';
export interface FlashLogEvent {
  timestampMs: number;
  operation: FlashOperation;
  level: 'info' | 'warn' | 'error';
  stage: string;
  code: string;
  message: string;
  address?: number;
}
export type Diagnostic = Omit<FlashLogEvent,'timestampMs'|'operation'>;
export async function withOperationLog<T>(
  operation: FlashOperation, sink: ((event:FlashLogEvent)=>void)|undefined,
  signal: AbortSignal|undefined, run: (emit?: (event:Diagnostic)=>void)=>Promise<T>
):Promise<T> {
  if(!sink)return run();
  let stage='prepare';
  const emit=(event:Diagnostic)=>{
    stage=event.stage;
    // Diagnostic consumers are observers. Their failures must not interrupt a write.
    try { sink({...event,timestampMs:Date.now(),operation}); } catch {}
  };
  emit({level:'info',stage,code:'operation.started',message:'Operation started'});
  try {
    const result=await run(emit);
    emit({level:'info',stage:'done',code:'operation.completed',message:'Operation completed'});
    return result;
  } catch(error) {
    if(signal?.aborted)emit({level:'warn',stage,code:'operation.cancelled',message:'Operation cancelled'});
    else {
      const detail=error instanceof Error?error.message:String(error);
      let message='Operation failed during '+stage;
      if(stage==='prepare'){
        const cause=detail.replace(/^(Error: )+/,'');
        if(['BIN size, SHA-256 or factory layout mismatch','Image size mismatch','Serial bridge mismatch'].includes(cause))message=cause;
      }
      if(stage!=='prepare' && operation!=='config')message=detail.replace(/^(Error: )+/,'');
      if(operation==='config' && stage.startsWith('config.')){
        const safe=['timed out','device rejected','identity mismatch','persistent storage','Persistent configuration mismatch','application reboot not observed'].find(s=>detail.includes(s));
        if(safe)message=stage+': '+safe;
      }
      emit({level:'error',stage,code:'operation.failed',message});
    }
    throw error;
  }
}
