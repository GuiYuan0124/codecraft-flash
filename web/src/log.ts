import {FlashError, hostFailure} from './errors.js';
// Timestamps are Unix milliseconds at the point each binding delivers the event.
export type FlashOperation = 'flash' | 'verify' | 'config' | 'arduino.flash';
export interface FlashLogEvent {
  timestampMs: number;
  operation: FlashOperation;
  level: 'info' | 'warn' | 'error';
  stage: string;
  code: string;
  message: string;
  address?: number;
  failureCode?: string;
}
export type Diagnostic = Omit<FlashLogEvent,'timestampMs'|'operation'>;
export async function withOperationLog<T>(
  operation: FlashOperation, sink: ((event:FlashLogEvent)=>void)|undefined,
  signal: AbortSignal|undefined, run: (emit?: (event:Diagnostic)=>void)=>Promise<T>
):Promise<T> {

  let stage='prepare';
  const emit=(event:Diagnostic)=>{
    stage=event.stage;
    // Diagnostic consumers are observers. Their failures must not interrupt a write.
    try { sink?.({...event,timestampMs:Date.now(),operation}); } catch {}
  };
  emit({level:'info',stage,code:'operation.started',message:'Operation started'});
  try {
    const result=await run(sink ? emit : undefined);
    emit({level:'info',stage:'done',code:'operation.completed',message:'Operation completed'});
    return result;
  } catch(error) {
    const failure = error instanceof FlashError ? error
      : signal?.aborted ? hostFailure('operation.cancelled',stage,'Operation cancelled',signal.reason)
      : hostFailure('core.internal',stage,'Flash operation failed',error);
    const cancelled = failure.code === 'operation.cancelled';
    emit({stage:failure.stage, level:cancelled ? 'warn' : 'error',
      code:cancelled ? 'operation.cancelled' : 'operation.failed',
      failureCode:failure.code, message:failure.message, address:failure.address});
    throw failure;
  }
}
