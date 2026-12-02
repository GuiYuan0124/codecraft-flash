import {Worker as NodeWorker} from 'node:worker_threads';
import {readFileSync} from 'node:fs';
import {inflateSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
export class BrowserWorker {
 constructor(url){
   this.w=new NodeWorker(new URL('./node-worker.mjs',import.meta.url),{workerData:{url:String(url)}});
   this.w.on('message',data=>this.onmessage?.({data}));
   this.w.on('error',e=>this.onerror?.({message:e.message}));
 }
 postMessage(value,transfer){this.w.postMessage(value,transfer);}
 terminate(){void this.w.terminate();}
}
const words=(...v)=>{const b=Buffer.alloc(v.length*4);v.forEach((n,i)=>b.writeUInt32LE(n,i*4));return b;};
function frame(b){const a=[192];for(const v of b){if(v===192)a.push(219,220);else if(v===219)a.push(219,221);else a.push(v);}a.push(192);return Uint8Array.from(a);}
const chipSpecs=JSON.parse(readFileSync(new URL('../../../contracts/esp-chips.json',import.meta.url)));
export function device(profile,mib,corruptReadback=false,ramFault="",silicon=profile,revision=300,fault,security={}){
 const spec=chipSpecs.find(c=>c.name===silicon.chip);
 const asset=spec.key==="esp32p4" && revision<300 ? "esp32p4-rev1" : spec.key;
 const stub=JSON.parse(readFileSync(new URL("../../../rust/stubs/"+asset+".json",import.meta.url)));
 let ramAddress,ramExpected,ramChunks=[];
 let rejectedRam=false;
 let rx=null,parts=[],incoming=[],memory=Buffer.alloc(profile.layoutBytes),address=0,writeCount=0;
 let pendingRead=null,seq=0;
 function respond(b){rx.enqueue(frame(b));}
 function decoded(raw){
   const values=[];
   for(let i=0;i<raw.length;i++){let v=raw[i];if(v===219){v=raw[++i]===220?192:219;}values.push(v);}
   const b=Buffer.from(values);
   if(pendingRead){
     const n=b.readUInt32LE(0);assert.equal(n,pendingRead.pos);
     readNext();return;
   }
   const op=b[1],body=b.subarray(8);
   fault?.(op,body);
   let val=0,payload=Buffer.alloc(0);
   if(op===7 && ramFault && !rejectedRam){
     rejectedRam=true;
     respond(Buffer.concat([Buffer.from([1,op,4,0]),words(0),Buffer.from([1,7,0,0])]));
     return;
   }
   switch(op){
   case 0x14:
     assert.notEqual(spec.id,0,"classic ROM has no security-info opcode");
     payload=spec.id===2 ? words(0,0,0) : words(security.flags??0,security.crypt??0,0,spec.id,0);break;
   case 5:
     ramAddress=body.readUInt32LE(12);
     assert.ok(ramAddress===stub.text_start || ramAddress===stub.data_start,"wrong stub RAM address");
     ramExpected=Buffer.from(ramAddress===stub.text_start ? stub.text : stub.data,"base64");
     assert.equal(body.readUInt32LE(),ramExpected.length);ramChunks=[];break;
   case 7:
     ramChunks.push(body.subarray(16));
     if(Buffer.concat(ramChunks).length===ramExpected.length)assert.deepEqual(Buffer.concat(ramChunks),ramExpected);
     break;
   case 6:assert.equal(body.readUInt32LE(4),stub.entry);break;
   case 0x0a:
     if(body.readUInt32LE(0)===0x60007044 && rejectedRam && ramFault==="swap-after-reject")val=1;
     if(spec.id===12 && body.readUInt32LE(0)===0x60008844)val=revision===0?0:(1<<20);
     if(body.readUInt32LE(0)===0x40001000)val=spec.id===0?0xf01d83:spec.id===2?0x7c6:0;
     if(body.readUInt32LE(0)===0x5012d04c)val=(Math.floor(revision/100)<<4)|(revision%100);
     if(body.readUInt32LE(0)===spec.spiBase+spec.w0)val=(Math.log2(mib*1048576)<<16)|0x40ef;
     break;
   case 0x10:address=body.readUInt32LE(12);parts=[];seq=0;writeCount++;break;
   case 0x11:
     assert.equal(body.readUInt32LE(4),seq++);assert.equal(body.subarray(16).reduce((sum,v)=>sum^v,239),b[4]);parts.push(body.subarray(16));break;
   case 0x12:inflateSync(Buffer.concat(parts)).copy(memory,address);break;
   case 0x13:payload=createHash('md5').update(memory.subarray(body.readUInt32LE(),body.readUInt32LE()+body.readUInt32LE(4))).digest();break;
   case 0xd2:{
     const offset=body.readUInt32LE();
     pendingRead={data:memory.subarray(offset,offset+body.readUInt32LE(4)),pos:0,block:body.readUInt32LE(8)};break;
   }}
   respond(Buffer.concat([Buffer.from([1,op,payload.length+2,0]),words(val),payload,Buffer.alloc(2)]));
   if(op===6)respond(Buffer.from('OHAI'));
   if(op===0xd2)readNext();
 }
 function readNext(){
   if(pendingRead.pos===pendingRead.data.length){respond(createHash('md5').update(pendingRead.data).digest());pendingRead=null;return;}
   const b=pendingRead.data.subarray(pendingRead.pos,pendingRead.pos+pendingRead.block);pendingRead.pos+=b.length;const sent=Buffer.from(b);if(corruptReadback==='truncate-once'){
       corruptReadback=false;respond(sent.subarray(0,-1));return;
     }
     if(corruptReadback)sent[0]^=1;
     respond(sent);
 }
 const port={
   getInfo:()=>profile.usb??{},
   async open(){incoming=[];pendingRead=null;this.readable=new ReadableStream({start(c){rx=c;}});},
   async close(){this.readable=null;},
   async setSignals(){},
   get writable(){return new WritableStream({write(data){for(const v of data){if(v!==192){incoming.push(v);continue;}if(incoming.length){decoded(incoming);incoming=[];}}}});}
 };
 return {port,writes:()=>writeCount};
}
