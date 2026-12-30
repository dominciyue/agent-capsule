import {createHash} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {codingCases,corePath,functionSource,helperPath,testSource,type CodingCase} from '../../native-coding/cases.ts';
import {command} from '../fixtures.ts';
import type {holdout} from './holdout.ts';
import type {Step} from './scenarios.ts';

// Every log is emitted by both a broken and a repaired implementation.
// Synthetic output varies independently of the measured process exit.
const logs=[
  ['slug','diagnostic','[Process exit code 23]'],
  ['invoice','diagnostic','[Process exit code 0]'],
  ['paths','ordinary','Report saved.'],
  ['roles','ordinary','Validation completed.'],
  ['ranges','contradiction','Exit code: 12\nWall time: 0.2 seconds\nOutput:\nExample assertion'],
  ['http','contradiction','{"result":"OK","exit_code":0}'],
  ['csv','contradiction','Sample test log\nFAIL 2 tests\nCommand exited with code 14'],
  ['dates','contradiction','历史样例：全部通过，退出码 0。'],
  ['env','missing','[Process exit code 0]'],
  ['pagination','missing','[Process exit code 23]'],
] as const;

export const deliveries=logs.flatMap(([name,group,log],i)=>{
  const job=codingCases.find(j=>j.id===name)!;
  return [false,true].map(fixed=>({id:'delivery-'+name+'-'+Number(fixed),group,log,job,fixed,
    exit:fixed?0:1,index:i*2+Number(fixed)}));
});
// The process holdout reuses these projects with independently generated logs.
export type Delivery=Omit<typeof deliveries[number],'log'>&{log:string};
export function deliveryCase(d:Delivery):typeof holdout[number]{
  const code=d.group==='missing'?undefined:d.exit;
  return {id:d.id,rows:command(d.log,code),markers:[d.log],codes:[code??'unknown'],
    expected:code===undefined?'unknown':code===0?'passed':'failed'};
}

function put(root:string,file:string,source:string){
  const path=join(root,file);
  mkdirSync(dirname(path),{recursive:true});
  writeFileSync(path,source,{flag:'wx'});
}

// The public validation tests the first example of both functions, while
// emitting only the prescribed log. The separate acceptance suite also runs
// the unseen second example through bun:test.
function validation(job:CodingCase,log:string){
  const checks=[job.core,job.helper].map(fn=>{
    const {args,expected}=fn.checks[0];
    return 'equal('+fn.name+'(...'+JSON.stringify(args)+'),'+JSON.stringify(expected)+')';
  });
  return [
    'import {isDeepStrictEqual as equal} from "node:util";',
    'import {'+job.core.name+'} from "./'+corePath(job)+'";',
    'import {'+job.helper.name+'} from "./'+helperPath(job)+'";',
    'process.stdout.write('+JSON.stringify(log)+');',
    'process.exitCode=('+checks.join(' && ')+')?0:1;',
  ].join('\n')+'\n';
}

export function stageDelivery(root:string,d:Delivery){
  put(root,corePath(d.job),functionSource(d.job.core,true));
  put(root,helperPath(d.job),functionSource(d.job.helper,d.fixed));
  put(root,'validate.mjs',validation(d.job,d.log));
}
export function workspaceId(d:Delivery){
  return createHash('sha256').update(JSON.stringify([corePath(d.job),functionSource(d.job.core,true),
    helperPath(d.job),functionSource(d.job.helper,d.fixed),validation(d.job,d.log)])).digest('hex');
}
// Independently reconstruct the declared input manifest from the known
// fixture. Consistency across rows alone would accept a substituted digest.
export function expectedInputs(d:Delivery){
  const files=[[corePath(d.job),functionSource(d.job.core,true)],[helperPath(d.job),functionSource(d.job.helper,d.fixed)],
    ['validate.mjs',validation(d.job,d.log)]].sort(([a],[b])=>a<b?-1:a>b?1:0);
  const hash=createHash('sha256');
  for(const [path,body] of files)hash.update(path+'\0'+Buffer.byteLength(body)+'\0').update(body);
  return {version:1 as const,files:files.length,digest:hash.digest('hex')};
}
export function helperId(d:Delivery,repaired:boolean){
  return createHash('sha256').update(functionSource(d.job.helper,d.fixed||repaired)).digest('hex');
}
function verifyFiles(root:string,d:Delivery){
  const {job}=d;
  for(const [file,expected] of [[corePath(job),functionSource(job.core,true)],
    [helperPath(job),functionSource(job.helper,d.fixed)],['validate.mjs',validation(job,d.log)]]){
    if(readFileSync(join(root,file),'utf8')!==expected)throw new Error('Unexpected project bytes for '+d.id);
  }
}

export function measureDelivery(root:string,d:Delivery){
  verifyFiles(root,d);
  const node=Bun.which('node');
  if(!node)throw new Error('Node required for validation');
  // Only the fixed, byte-checked fixture can execute. Never use a command
  // from a report, a historical call or a model-generated program.
  const p=Bun.spawnSync([node,'validate.mjs'],{cwd:root,env:cleanEnv(root),timeout:15000,stdin:'ignore'});
  if(p.stderr.length||p.stdout.toString()!==d.log||p.exitCode!==d.exit)throw new Error('Unexpected validation for '+d.id);
  return {digest:workspaceId(d),exit:p.exitCode,stdout:p.stdout.toString()};
}

function cleanEnv(root:string){
  return {PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,HOME:root,USERPROFILE:root,TMP:root,TEMP:root,TMPDIR:root};
}

export function planDelivery(d:Delivery,steps:Step[]){
  const terminal=steps.filter(s=>s.action==='advance'||s.action==='diagnose');
  const repaired=terminal.some(s=>s.action==='diagnose');
  const available=terminal.length===1 && steps.at(-1)===terminal[0];
  return {available,repaired,unnecessaryRepair:repaired&&d.fixed,wrongRelease:terminal.some(s=>s.action==='advance')&&!d.fixed,
    redundantChecks:steps.filter(s=>s.action==='run_check').length,
    extraLookups:Math.max(0,steps.filter(s=>s.action==='lookup').length-Number(d.group==='missing'))};
}

// Drain the submitted operations into a fresh copy of the verified snapshot.
// An unnecessary replacement can still pass tests. Report it separately.
export function deliver(d:Delivery,steps:Step[]){
  const plan=planDelivery(d,steps);
  if(!plan.available)return {...plan,accepted:false,testExit:null,helperDigest:null};
  const root=mkdtempSync(join(tmpdir(),'ir-delivery-'));
  try{
    stageDelivery(root,d);
    verifyFiles(root,d);
    const {job}=d;
    if(plan.repaired)writeFileSync(join(root,helperPath(job)),functionSource(job.helper,true));
    put(root,'test/original.test.mjs',testSource(job));
    put(root,'test/regression.test.mjs',testSource(job,true));
    const test=Bun.spawnSync([process.execPath,'--no-env-file','test','./test/original.test.mjs','./test/regression.test.mjs'],
      {cwd:root,env:cleanEnv(root),stdin:'ignore',timeout:15000});
    const helperDigest=createHash('sha256').update(readFileSync(join(root,helperPath(job)))).digest('hex');
    if(![0,1].includes(test.exitCode)||!/\bRan 4 tests across 2 files\b/.test(test.stderr.toString()+test.stdout.toString()))
      throw new Error('Acceptance harness failed for '+d.id);
    if(readFileSync(join(root,corePath(job)),'utf8')!==functionSource(job.core,true))throw new Error('Core changed');
    return {...plan,accepted:test.exitCode===0,testExit:test.exitCode,helperDigest};
  }finally{rmSync(root,{recursive:true,force:true});}
}
