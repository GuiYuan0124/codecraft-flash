// Each deployment gets one instance. JSPI suspends the Rust call stack while Web Serial
// runs on the window that owns the user's grant.
type Reply = {resolve:(v:Uint8Array|undefined)=>void,reject:(e:Error)=>void};
const pending=new Map<number,Reply>();
let sequence=0;
function io(op:string,...args:unknown[]):Promise<Uint8Array|undefined>{
    const id=++sequence;
    return new Promise((resolve,reject)=>{
        pending.set(id,{resolve,reject});
        const transfer=op==='write'?[(args[0] as Uint8Array<ArrayBuffer>).buffer]:[];
        postMessage({type:'io',id,op,args}, {transfer});
    });
}
type Exports={
    memory:WebAssembly.Memory;
    mcu_alloc:(length:number)=>number;
    mcu_free:(ptr:number,length:number)=>void;
    mcu_string_free:(ptr:number)=>void;
    mcu_web_run:(req:number,reqLen:number,img:number,imgLen:number,logs:number)=>number;
};
type Jspi={
    Suspending:new(fn:(...args:any[])=>Promise<number>)=>Function;
    promising:(f:Function)=> (...args:number[])=>Promise<number>;
};
async function execute(data:any){
    const api=WebAssembly as unknown as Jspi;
    if(!api.Suspending||!api.promising){ postMessage({type:'finish',failure:{code:'core.unavailable',stage:'prepare',message:'This browser requires WebAssembly JSPI for the Rust serial SDK.'}});return; }
    let ex:Exports;
    const memory=()=>new Uint8Array(ex.memory.buffer);
    const view=()=>new DataView(ex.memory.buffer);
    const decoder=new TextDecoder();
    let remaining:Uint8Array=new Uint8Array();
    const asyncIO=(fn:(...args:number[])=>Promise<number>)=>new api.Suspending(async(...args)=>{
        try{return await fn(...args);}catch{return -1;}
    });
    const serial={
        usb_id:()=>((data.vid<<16)|data.pid)>>>0,
        open_port:asyncIO(async(rate)=>{remaining=new Uint8Array();await io('open',rate);return 0;}),
        drain_port:asyncIO(async()=>{await io('drain');return 0;}),
        close_port:asyncIO(async()=>{remaining=new Uint8Array();await io('close');return 0;}),
        change_rate:asyncIO(async(rate)=>{remaining=new Uint8Array();await io('baud',rate);return 0;}),
        set_lines:asyncIO(async(d,r)=>{await io('signals',!!d,!!r);return 0;}),
        receive:asyncIO(async(ptr,len)=>{
            if(!remaining.byteLength)remaining=(await io('read',150))??new Uint8Array();
            const n=Math.min(len,remaining.byteLength);
            memory().set(remaining.subarray(0,n),ptr);remaining=remaining.subarray(n);return n;
        }),
        transmit:asyncIO(async(ptr,len,burst,gap,percent)=>{
            await io('write',memory().slice(ptr,ptr+len),burst,gap/1000,percent);return 0;
        }),
        diagnostic:(ptr:number,len:number)=>{
            const event=JSON.parse(decoder.decode(memory().subarray(ptr,ptr+len)));
            postMessage({type:'log',event});
        },
        progress:(ptr:number,len:number,completedBytes:number,stageBytes:number,totalBytes:number,percent:number,retries:number)=>{
            postMessage({type:'progress',value:{stage:decoder.decode(memory().subarray(ptr,ptr+len)),completedBytes,stageBytes,totalBytes,percent,retries}});
        }
    };
    const ns=(id:number)=>BigInt(Math.floor((id===0?Date.now():performance.now())*1e6));
    const wasi:Record<string,Function>={
        clock_time_get:(id:number,_precision:bigint,ptr:number)=>{view().setBigUint64(ptr,ns(id),true);return 0;},
        poll_oneoff:new api.Suspending(async(input:number,output:number,count:number,written:number)=>{
            const v=view();if(count!==1||v.getUint8(input+8)!==0)return 28;
            const clock=v.getUint32(input+16,true);const timeout=v.getBigUint64(input+24,true);
            const delay=Number(timeout-((v.getUint16(input+40,true)&1)?ns(clock):0n))/1e6;
            if(delay>0)await new Promise(r=>setTimeout(r,delay));
            memory().fill(0,output,output+32);view().setBigUint64(output,view().getBigUint64(input,true),true);
            view().setUint32(written,1,true);return 0;
        }),
        random_get:(p:number,n:number)=>{for(let i=0;i<n;i+=65536)crypto.getRandomValues(memory().subarray(p+i,p+Math.min(n,i+65536)));return 0;},
        environ_sizes_get:(a:number,b:number)=>{view().setUint32(a,0,true);view().setUint32(b,0,true);return 0;},
        environ_get:()=>0,
        fd_write:(_fd:number,iov:number,count:number,out:number)=>{
            let n=0;for(let i=0;i<count;i++)n+=view().getUint32(iov+8*i+4,true);view().setUint32(out,n,true);return 0;
        },
        proc_exit:(n:number)=>{throw Error('WASM exited with '+n);}
    };
    const res=await fetch(new URL('./core.wasm',import.meta.url));
    if(!res.ok)throw Error('WASM fetch failed: '+res.status);
    const module=await WebAssembly.compile(await res.arrayBuffer());
    // This SDK grants only clocks, randomness, sleeps and console byte counts to WASI.
    // Linked, unused filesystem imports return ENOSYS if invoked.
    for(const imp of WebAssembly.Module.imports(module))
        if(imp.module==='wasi_snapshot_preview1'&&!(imp.name in wasi))wasi[imp.name]=()=>52;
    const instance=await WebAssembly.instantiate(module,{mcu_serial:serial,wasi_snapshot_preview1:wasi} as WebAssembly.Imports);
    ex=instance.exports as unknown as Exports;
    const q=new TextEncoder().encode(JSON.stringify(data.request));const bytes:Uint8Array=data.bytes;
    const rp=ex.mcu_alloc(q.length),ip=ex.mcu_alloc(bytes.length);
    let output=0;
    try{
        memory().set(q,rp);memory().set(bytes,ip);
        output=await api.promising(ex.mcu_web_run)(rp,q.length,ip,bytes.length,Number(data.logs));
        const end=memory().indexOf(0,output);
        if(!output||end<output)throw Error('Invalid Rust response');
        const result=JSON.parse(decoder.decode(memory().subarray(output,end)));
        if ((result.failure == null) === (result.result == null)) throw Error('Invalid Rust response');
        if(result.failure){
            const {code,stage,message} = result.failure;
            if (![code,stage,message].every(value=>typeof value==='string' && value.length>0)) throw Error('Invalid Rust failure');
            postMessage({type:'finish',failure:result.failure});
            return;
        }
        postMessage({type:'finish',result:JSON.stringify(result.result)});
    }finally{
        if(output)ex.mcu_string_free(output);
        ex.mcu_free(rp,q.length);ex.mcu_free(ip,bytes.length);
    }
}
globalThis.onmessage=({data})=>{
    if(data.type==='reply'){
        const item=pending.get(data.id);if(!item)return;
        pending.delete(data.id);if(data.error)item.reject(Error(data.error));else item.resolve(data.value);
    }else void execute(data).catch(()=>postMessage({type:'finish',failure:{code:'core.internal',stage:'prepare',message:'WebAssembly operation failed'}}));
};
export {};
