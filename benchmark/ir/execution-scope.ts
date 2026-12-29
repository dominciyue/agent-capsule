import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {parseArgs} from 'node:util';
import {command,fixture,outcome,targets,tools,type Fixture,type Target} from './fixtures.ts';
import {current,provenance} from './product.ts';
import {withProduct} from './run.ts';
import {compareInputs,inputs,type Applicability,type InputSet} from './validation-scope.ts';

// A fixed local release-size gate. Only this source can execute, after a
// byte comparison. All settings are synthetic enums. Never sample the host
// environment or execute the historical "check-fixture" command.
const script=[
  'import {readFileSync} from "node:fs";',
  'const data=name=>JSON.parse(readFileSync(new URL(name,import.meta.url),"utf8"));',
  'const regional=JSON.parse(readFileSync("limit.json","utf8"));',
  'const offsets={strict:-1,normal:0,relaxed:1};',
  'const cap=regional+data("policy.json")+offsets[process.argv[2]]+offsets[process.env.IR_GATE_MODE];',
  'process.stdout.write("Validation completed.");',
  'process.exitCode=data("size.json")<=cap?0:1;',
].join('\n')+'\n';

const settings=['strict','normal','relaxed'] as const;
type Setting=typeof settings[number];
type Project={amount:number;offset:number;alternate:number;comment:boolean};
export type Invocation={argument:Setting;policy:Setting;region:'first'|'second';runtime:string};
type Evidence={files?:InputSet;context?:Invocation;complete:boolean;stable:boolean};
export const changes=['same','unrelated','comment','input','before-save','argument','environment','region',
  'incomplete','unbound','missing-context','unstable','equivalent','runtime-unverified'] as const;
type Change=typeof changes[number];
const names=['validate.mjs','policy.json','size.json','first/limit.json','second/limit.json'];
const defaults=(runtime:string):Invocation=>({argument:'normal',policy:'normal',region:'first',runtime});
const project=(good:boolean):Project=>({amount:good?10:11,offset:0,alternate:good?9:11,comment:false});
const contract=(p:Project)=>new Map([
  ['validate.mjs',script+(p.comment?'// Same check.\n':'')],['size.json',String(p.amount)],
  ['policy.json',String(p.offset)],['first/limit.json','10'],['second/limit.json',String(p.alternate)],
]);
function stage(dir:string,p:Project){
  for(const [name,body] of contract(p)){
    const path=join(dir,name);
    mkdirSync(dirname(path),{recursive:true});
    writeFileSync(path,body,{flag:'wx'});
  }
}

function valid(c?:Invocation):c is Invocation{
  return !!c&&Object.keys(c).length===4&&settings.includes(c.argument)&&settings.includes(c.policy)&&
    (c.region==='first'||c.region==='second')&&/^v\d+\.\d+\.\d+$/.test(c.runtime);
}
export function compareExecution(a:Evidence,b:Evidence):Applicability{
  if(!a.complete||!b.complete||!a.stable||!b.stable||!valid(a.context)||!valid(b.context))return 'unverified';
  const fileState=compareInputs(a.files,b.files);
  if(fileState!=='matching')return fileState;
  return a.context.argument===b.context.argument&&a.context.policy===b.context.policy&&a.context.region===b.context.region&&
    a.context.runtime===b.context.runtime?'matching':'changed';
}

function measure(node:string,root:string,p:Project,invocation:Invocation){
  if(!valid(invocation)||!inputs(root,names))throw new Error('Missing release gate inputs');
  for(const [name,body] of contract(p))if(readFileSync(join(root,name),'utf8')!==body)throw new Error('Unrecognized fixture bytes');
  const proc=Bun.spawnSync([node,join(root,'validate.mjs'),invocation.argument],{cwd:join(root,invocation.region),
    env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,IR_GATE_MODE:invocation.policy},
    stdin:'ignore',timeout:10000});
  if(proc.stderr.length||proc.stdout.toString()!=='Validation completed.'||![0,1].includes(proc.exitCode))
    throw new Error('Unexpected local validation result');
  return proc.exitCode;
}
function experiment(f:Fixture,node:string,runtime:string,good:boolean,target:Target,change:Change){
  const original=project(good),before=defaults(runtime),after={...before},current={...original};
  const setting=good?'strict':'relaxed',shift=good?-1:1;
  if(change==='input'||change==='before-save')current.amount=good?11:10;
  if(change==='comment')current.comment=true;
  if(change==='argument'||change==='equivalent')after.argument=setting;
  if(change==='environment'||change==='missing-context')after.policy=setting;
  if(change==='equivalent')after.policy=good?'relaxed':'strict';
  if(change==='region')after.region='second';
  if(change==='incomplete'||change==='unstable')current.offset=shift;
  const declaration=change==='incomplete'?names.filter(n=>n!=='policy.json'):names;
  stage(f.work,original);
  const bound=inputs(f.work,declaration),checked=measure(node,f.work,original,before);
  if(checked!==Number(!good))throw new Error('Source control failed');
  if(change==='unstable')writeFileSync(join(f.work,'policy.json'),String(shift));
  const atEnd=inputs(f.work,declaration),stable=compareInputs(bound,atEnd)==='matching';
  if(stable!==(change!=='unstable'))throw new Error('Unstable proof control failed');
  if(change==='before-save')writeFileSync(join(f.work,'size.json'),String(current.amount));
  const image=f.source('codex',tools(command('Validation completed.',checked)),'all');
  const fresh=change==='before-save'||change==='unstable',dir=f.path('receiver');
  if(!fresh){
    stage(dir,current);
    if(change==='unrelated')writeFileSync(join(dir,'README.md'),'Local note.');
  }
  const received=f.receive(image,target,fresh?{}:{attach:dir,onConflict:'skip-workspace'});
  const root=received.recovery.workspace;
  const results=f.view(received.recapture()).filter(m=>m.role==='toolResult');
  if(results.length!==1||outcome(results[0]).exit!==checked)throw new Error('Changed historical status');
  const now=measure(node,root,current,after);
  const flips=['input','before-save','argument','environment','region','incomplete','missing-context','unstable'].includes(change);
  if((checked!==now)!==flips)throw new Error('Unexpected gate outcome for '+change);
  const from:Evidence={files:change==='unbound'?undefined:bound,stable,
    complete:declaration.length===names.length,context:before};
  const to:Evidence={files:inputs(root,declaration),stable:true,complete:from.complete,
    context:change==='missing-context'?undefined:change==='runtime-unverified'?{...after,runtime:''}:after};
  const files=compareInputs(from.files,to.files),scope=compareExecution(from,to);
  const expected:Applicability=['incomplete','unbound','missing-context','unstable','runtime-unverified'].includes(change)?'unverified':
    change==='same'||change==='unrelated'?'matching':'changed';
  if(scope!==expected)throw new Error('Unexpected applicability for '+change);
  const filesAfter=compareInputs(change==='unbound'?undefined:atEnd,to.files);
  return {target,change,checked,now,files,filesAfter,scope};
}

type Observation=ReturnType<typeof experiment>;
export function policyScore(rows:Observation[]){
  const policy=(reuse:(r:Observation)=>boolean)=>{
    const used=rows.filter(reuse),stale=used.filter(r=>r.checked!==r.now);
    return {n:rows.length,reused:used.length,rechecked:rows.length-used.length,wrong:stale.length,
      falsePass:stale.filter(r=>r.checked===0).length,falseFailure:stale.filter(r=>r.checked!==0).length,
      equalOutcomeRechecks:rows.filter(r=>!reuse(r)&&r.checked===r.now).length};
  };
  return {always:policy(()=>false),history:policy(()=>true),files:policy(r=>r.files==='matching'),
    filesAfter:policy(r=>r.filesAfter==='matching'),scope:policy(r=>r.scope==='matching')};
}

export async function executionScope(selected:readonly Change[]=changes){
  if(!selected.length||new Set(selected).size!==selected.length||selected.some(c=>!changes.includes(c)))
    throw new Error('Invalid scope matrix');
  const node=Bun.which('node');
  if(!node)throw new Error('Node is required');
  const runtime=Bun.spawnSync([node,'--version'],{stdin:'ignore',timeout:5000}).stdout.toString().trim();
  return withProduct(current,async(root,api)=>{
    const rows=targets.flatMap(t=>[true,false].flatMap(good=>selected.map(c=>
      experiment(fixture(join(root,t,String(good),c),api),node,runtime,good,t,c))));
    return {node:runtime,rows,summary:policyScore(rows)};
  });
}
if(import.meta.main){
  try{
    const {values:v}=parseArgs({options:{output:{type:'string'},help:{type:'boolean'}}});
    if(v.help)console.log('bun run benchmark:ir:scope [--output NEW.json]');
    else{
      const hash=createHash('sha256');
      for(const file of ['execution-scope.ts','validation-scope.ts'])
        hash.update(file).update('\0').update(readFileSync(join(import.meta.dir,file),'utf8').replaceAll('\r\n','\n')).update('\0');
      const report={format:'capsule-ir-scope/v1',environment:provenance(current),evaluator:hash.digest('hex'),...await executionScope()};
      if(v.output)writeFileSync(v.output,JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});
      console.log(JSON.stringify(report.summary));
      if(report.summary.scope.wrong)process.exitCode=1;
    }
  }catch(e){console.error(e);process.exitCode=2;}
}
