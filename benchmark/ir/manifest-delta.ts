import {createHash} from 'node:crypto';
import {canonical,assertHash} from '../../src/object-format.ts';
import type {Image} from '../../src/types.ts';
import {encodeRuns,decodeRuns} from './spans.ts';

// Research codec for the image manifest only. Its output is never published
// as a Capsule object or accepted by a product bundle reader.
type Splice={head:number;tail:number;insert:string[]};
const hash=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');

function splice(before:string[],after:string[]):Splice{
  let head=0,tail=0;
  const shared=Math.min(before.length,after.length);
  while(head<shared&&before[head]===after[head])head++;
  while(head+tail<shared&&before[before.length-1-tail]===after[after.length-1-tail])tail++;
  return {head,tail,insert:after.slice(head,after.length-tail)};
}
function restore(before:string[],edit:Splice){
  if(!edit||!Number.isSafeInteger(edit.head)||!Number.isSafeInteger(edit.tail)||edit.head<0||edit.tail<0||
    edit.head+edit.tail>before.length||!Array.isArray(edit.insert))throw new Error('Invalid manifest spans');
  edit.insert.forEach(assertHash);
  return [...before.slice(0,edit.head),...edit.insert,...before.slice(before.length-edit.tail)];
}
function parse(bytes:Buffer):Image{
  const x=JSON.parse(bytes.toString('utf8'));
  if(x?.kind!=='image'||x.version!==1||!Array.isArray(x.native)||!Array.isArray(x.view?.messages)||
    !Buffer.from(canonical(x)).equals(bytes))throw new Error('Expected a canonical v1 image');
  x.native.forEach(assertHash);
  x.view.messages.forEach(assertHash);
  return x;
}

export function encodeManifest(base:Buffer,target:Buffer,codec:'edges'|'runs'='edges'){
  const old=parse(base),next=parse(target);
  const {native,view,...fields}=next;
  const {messages,...remaining}=view;
  const encode=codec==='runs'?encodeRuns:splice;
  return Buffer.from(canonical({version:codec==='runs'?2:1,base:hash(base),fields,view:remaining,
    native:encode(old.native,native),messages:encode(old.view.messages,messages)}));
}
export function decodeManifest(base:Buffer,patch:Buffer,expected:string){
  assertHash(expected);
  const old=parse(base),delta=JSON.parse(patch.toString('utf8'));
  if(![1,2].includes(delta?.version)||delta.base!==hash(base))throw new Error('Wrong manifest base or version');
  const decode=delta.version===2?decodeRuns:restore;
  const next=Buffer.from(canonical({...delta.fields,native:decode(old.native,delta.native),
    view:{...delta.view,messages:decode(old.view.messages,delta.messages)}}));
  if(hash(next)!==expected)throw new Error('Reconstructed image identity mismatch');
  parse(next);
  return next;
}

export function estimateManifest(base:Buffer,target:Buffer,expected:string,deltaBytes:number){
  const start=performance.now();
  const patch=encodeManifest(base,target);
  const encodeMs=performance.now()-start;
  const resuming=performance.now();
  const after=decodeManifest(base,patch,expected);
  const decodeMs=performance.now()-resuming;
  if(!after.equals(target)||deltaBytes<target.length)throw new Error('Cannot account for the root object');
  const saving=Math.max(0,target.length-patch.length);
  return {manifestBytes:target.length,patchBytes:patch.length,estimatedDeltaBytes:deltaBytes-saving,
    fractionSaved:saving/deltaBytes,encodeMs,decodeMs};
}
