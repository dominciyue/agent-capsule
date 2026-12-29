import {isDeepStrictEqual} from 'node:util';

export type Value = string | number | boolean | null | Value[];
export interface Check { key:string; expected:Value; actual:Value; passed:boolean }
export type Measure = (key:string,expected:Value,actual:Value)=>void;
export interface Result {
  id:string;
  title:string;
  checks:Check[];
  metrics:Record<string, number>;
}

// Restrict observations to the synthetic facts the case explicitly chose to disclose.
export function recorder(id:string,title:string) {
  const result:Result={id,title,checks:[],metrics:{}};
  const check:Measure=(key,expected,actual)=>{
    if(result.checks.some(c=>c.key===key))throw new Error('Duplicate check '+id+'/'+key);
    result.checks.push({key,expected,actual,passed:isDeepStrictEqual(expected,actual)});
  };
  return {result,check};
}

export interface Outcome {
  text:string;
  error:boolean|null;
  exit:number|null;
  state:string|null;
}

// Only compare facts visible on the tool result. Different IDs, timestamps,
// output transport keys and sidecar paths cannot make a pair distinguishable.
export function distinctOutcomes(a:Outcome,b:Outcome) {
  return !isDeepStrictEqual(a,b);
}

// Separability and evidence consistency are independent checks. A boolean
// false alone cannot certify an exit. Nor may a missing code acquire one.
export function consistent(o:Outcome|undefined,expected:number|null,body:string) {
  if(!o || !o.text.includes(body))return false;
  if(o.exit!==null && o.exit!==expected)return false;
  if(expected===null)return o.error!==true && (o.state===null || o.state==='unknown');
  if(o.state!==null && o.state!=='exited')return false;
  return o.error===null || o.error===(expected!==0);
}

export interface Surface {
  conversation:{role:string;text:string}[];
  calls:{id:string;name:string}[];
  results:{id:string;text:string}[];
}

export function dialogue(surface:Surface) {
  return surface.conversation.map(m=>[m.role,m.text]);
}

// These fixtures have distinct call IDs. Reject duplicate, orphaned and missing
// results, even when the surviving texts happen to match the expected sequence.
export function paired(surface:Surface) {
  const {calls,results}=surface;
  const ids=new Set(calls.map(c=>c.id));
  return ids.size===calls.length && calls.length===results.length &&
    calls.every(c=>c.id && !['undefined','null'].includes(c.id)) &&
    results.every(r=>ids.delete(r.id)) && ids.size===0;
}

export function summary(results:Result[]) {
  const checks=results.flatMap(r=>r.checks);
  return {cases:results.length,checks:checks.length,failed:checks.filter(c=>!c.passed).length,
    affectedCases:results.filter(r=>r.checks.some(c=>!c.passed)).map(r=>r.id)};
}
