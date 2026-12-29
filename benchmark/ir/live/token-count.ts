import {execFileSync} from 'node:child_process';
import type {Entry} from './scenarios.ts';

// Compare the serialized historical evidence only. CLI whole-turn usage
// additionally includes varying tool loops, agent scaffolding and generation.
export function countTokens<M extends string>(rows:{evidence:Record<M,Entry[]>;tokens?:Record<M,number>}[],modes:readonly M[]){
  const code=[
    'import json,sys,tiktoken',
    'enc=tiktoken.get_encoding("o200k_base")',
    'data=json.loads(sys.stdin.buffer.read())',
    'print(json.dumps({"version":tiktoken.__version__,"counts":[len(enc.encode_ordinary(s)) for s in data]}))',
  ].join('\n');
  const input=JSON.stringify(rows.flatMap(row=>modes.map(m=>JSON.stringify(row.evidence[m]))));
  const result=JSON.parse(execFileSync(process.env.CAPSULE_IR_PYTHON??'python',['-c',code],{input,encoding:'utf8',timeout:60000}));
  if(result.counts.length!==rows.length*modes.length || !result.counts.every((n:number)=>Number.isSafeInteger(n)&&n>=0))
    throw new Error('Invalid tokenizer response');
  rows.forEach((row,i)=>{
    row.tokens=Object.fromEntries(modes.map((m,j)=>[m,result.counts[i*modes.length+j]])) as Record<M,number>;
  });
  return {encoding:'o200k_base',library:'tiktoken',version:result.version};
}
