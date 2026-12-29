import {readFileSync} from 'node:fs';
import {isDeepStrictEqual as same,parseArgs} from 'node:util';
import type {provenance} from './product.ts';
import {summary,type Result,type Value} from './score.ts';

export interface Report {
  format:'capsule-ir/v1';
  environment:ReturnType<typeof provenance>;
  results:Result[];
  summary:ReturnType<typeof summary>;
}

function validValue(x:unknown):x is Value {
  return x===null || typeof x==='boolean' || typeof x==='string' || Number.isFinite(x) ||
    Array.isArray(x) && x.every(validValue);
}
function index(report:Report) {
  if(report?.format!=='capsule-ir/v1' || !Array.isArray(report.results) || !report.results.length)
    throw new Error('Expected a nonempty capsule-ir/v1 report');
  const env=report.environment;
  if(!env || ![env.revision,env.sources,env.platform,env.arch,env.bun,env.suite,env.pins,env.workers].every(s=>typeof s==='string' && s.length>0) ||
      typeof env.dirty!=='boolean')throw new Error('Invalid benchmark provenance');
  const map=new Map<string,Result>();
  for(const r of report.results) {
    if(!/^IR-\d{3}$/.test(r.id) || map.has(r.id) || !Array.isArray(r.checks) || !r.checks.length)
      throw new Error('Empty or duplicate case '+r.id);
    const keys=new Set<string>();
    for(const c of r.checks) {
      if(!c.key || typeof c.key!=='string' || keys.has(c.key) || !validValue(c.expected) || !validValue(c.actual) ||
        c.passed!==same(c.expected,c.actual))throw new Error('Invalid or duplicate check in '+r.id);
      keys.add(c.key);
    }
    if(!r.metrics || typeof r.metrics!=='object' || Array.isArray(r.metrics) || !Object.values(r.metrics).every(Number.isFinite))
      throw new Error('Invalid measurements in '+r.id);
    map.set(r.id,r);
  }
  if(!same(summary(report.results),report.summary))throw new Error('Inconsistent summary');
  return map;
}

// Compare the same assertions, never just two totals. Fixing one assertion
// cannot mask breaking a different assertion, even within a single case.
export function compare(base:Report,candidate:Report) {
  const before=index(base),after=index(candidate);
  for(const key of ['suite','pins','platform','arch','bun'] as const)
    if(base.environment[key]!==candidate.environment[key])throw new Error('Incompatible '+key);
  if(before.size!==after.size)throw new Error('Incompatible case selection');
  const regressions:string[]=[],improvements:string[]=[],remaining:string[]=[];
  const metrics:{key:string;base:number;candidate:number;delta:number}[]=[];
  for(const [id,a] of before){
    const b=after.get(id);
    if(!b || a.checks.length!==b.checks.length)throw new Error('Incompatible case '+id);
    const checks=new Map(b.checks.map(c=>[c.key,c]));
    for(const old of a.checks){
      const key=id+'/'+old.key;
      const next=checks.get(old.key);
      if(!next || !same(old.expected,next.expected))throw new Error('Changed contract '+key);
      if(old.passed && !next.passed)regressions.push(key);
      if(!old.passed && next.passed)improvements.push(key);
      if(!old.passed && !next.passed)remaining.push(key);
    }
    if(!same(Object.keys(a.metrics).sort(),Object.keys(b.metrics).sort()))throw new Error('Incompatible measurements '+id);
    for(const [name,value] of Object.entries(a.metrics)){
      const candidate=b.metrics[name];
      metrics.push({key:id+'/'+name,base:value,candidate,delta:candidate-value});
    }
  }
  return {base:base.environment,candidate:candidate.environment,regressions,improvements,remaining,metrics};
}

if(import.meta.main){
  try{
    const {values}=parseArgs({options:{base:{type:'string'},candidate:{type:'string'}}});
    if(!values.base || !values.candidate)throw new Error('Supply --base and --candidate report files');
    const report=(file:string):Report=>JSON.parse(readFileSync(file,'utf8'));
    const diff=compare(report(values.base),report(values.candidate));
    console.log(JSON.stringify(diff,null,2));
    if(diff.regressions.length)process.exitCode=1;
  }catch(error){console.error(error);process.exitCode=2;}
}
