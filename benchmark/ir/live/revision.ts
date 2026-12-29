import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {join,posix} from 'node:path';
import {current,type provenance} from '../product.ts';

// Preserve path spelling, order and line-ending rules used for the original
// delivery trials. Reading committed blobs never checks out or executes them.
const shared=['scenarios.ts','holdout.ts','challenges.ts','bridge-records.ts','delivery-fixture.ts','probe.ts','wire.ts','agent.ts',
  'workflow.mjs','run.ts','score.ts','../fixtures.ts','../product.ts','../../native-coding/messages-provider.ts','../../native-coding/cases.ts'];
const suite=['benchmark/ir/cases.ts','benchmark/ir/fixtures.ts','benchmark/ir/product.ts','benchmark/ir/score.ts',
  'benchmark/ir/run.ts','test/regression-corpus/native-surface.ts'];
export const deliveryFiles=['delivery.ts','delivery-score.ts','receipts.ts','sensitivity.ts','token-count.ts'];
const relative=(name:string)=>posix.join('benchmark/ir/live',name);
type Environment=ReturnType<typeof provenance>;
type Reader=(name:string)=>string;
function digest(names:string[],read:Reader,seed=''){
  const hash=createHash('sha256').update(seed);
  for(const name of names)hash.update(name).update('\0').update(read(name).replaceAll('\r\n','\n')).update('\0');
  return hash.digest('hex');
}

export function evaluatorId(files:string[],read:Reader=name=>readFileSync(join(current,name),'utf8')){
  const local=(name:string)=>read(relative(name));
  return digest(files,local,digest(shared,local));
}

function git(args:string[],input?:string){
  return execFileSync('git',['-C',current,...args],{input,maxBuffer:64*1024*1024,timeout:30000,stdio:['pipe','pipe','pipe']});
}

// Resolve only paths from the tracked source tree and the fixed evaluator
// manifest. Never accept paths, arbitrary Git expressions or code from JSON.
export function verifyRevision(env:Environment,evaluator:string,files:string[]){
  const rev=env.revision;
  if(!/^[a-f0-9]{40}$/.test(rev)||env.dirty!==false||!/^[a-f0-9]{64}$/.test(env.workers))
    throw new Error('Invalid delivery provenance');
  git(['merge-base','--is-ancestor',rev,'HEAD']);
  const sources=git(['ls-tree','-r','-z','--name-only',rev,'--','src','integrations']).toString().split('\0')
    .filter(f=>/\.(ts|js|tsx|mjs|cjs)$/.test(f)).sort();
  const paths=[...new Set([...sources,...suite,'runtime-pins.json',...[...shared,...files].map(relative)])];
  if(!sources.length||paths.some(p=>/[\n\r]/.test(p)))throw new Error('Invalid source inventory');
  const data=git(['cat-file','--batch'],paths.map(p=>rev+':'+p+'\n').join(''));
  const text=new Map<string,string>();
  let offset=0;
  for(const path of paths){
    const nl=data.indexOf(10,offset);
    const entry=/^[a-f0-9]+ blob (\d+)$/.exec(data.toString('utf8',offset,nl));
    if(!entry||nl===-1)throw new Error('Missing source object at '+rev);
    offset=nl+1;
    const end=offset+Number(entry[1]);
    if(data[end]!==10)throw new Error('Truncated source object');
    text.set(path,data.toString('utf8',offset,end));
    offset=end+1;
  }
  const read=(path:string)=>text.get(path)!;
  if(offset!==data.length||env.sources!==digest(sources,read)||env.pins!==digest(['runtime-pins.json'],read)||
    env.suite!==digest(suite,read)||evaluator!==evaluatorId(files,read))
    throw new Error('Evaluation or product digests disagree with the recorded Git revision');
}
