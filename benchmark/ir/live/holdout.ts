import {event,item,message,parallel,type Fixture,type Target} from '../fixtures.ts';
import type {RecordValue} from '../../../src/types.ts';
import type {ProcessDisplay} from '../../../src/process-status.ts';
import {task,handoff,type Status} from './scenarios.ts';

type Code=number|'running'|'unknown';
type Checkpoint={id:string;expected:Status;rows:RecordValue[];codes:Code[];markers:string[];relay?:boolean};
const end=(id:string,exit_code:number)=>event({type:'exec_command_end',call_id:id,exit_code});
function check(id:string,output:string,code?:number){
  return [item({type:'function_call',name:'exec_command',call_id:id,arguments:JSON.stringify({cmd:'check-fixture'})}),
    item({type:'function_call_output',call_id:id,output}),...(code===undefined?[]:[end(id,code)])];
}
const log=['BEGIN_LOG 5612','compiler warnings from previous builds are retained',
  ...Array.from({length:160},(_,i)=>'package '+(i+1)+' / manifest loaded / artifact recorded'),
  'END_LOG 7514'].join('\n');
const historyCodes=[12,0,3,0,0,0,2,4,1,12,1,0];
const running='Chunk ID: 17ee5b\r\nWall time: 1.3 seconds\r\nProcess running with session ID 521\r\nOutput:\r\nUploading coverage';
const negative='Chunk ID: 147abc\r\nWall time: 2 seconds\r\nProcess exited with code -9\r\nFinal output:\r\nStored sample "exit code 0"';

// Labels and ordered process facts are authored independently of the product.
// Each repeated command has a fresh call ID. No one executes these commands.
export const holdout:Checkpoint[]=[
  {id:'log-pass',expected:'passed',rows:check('a',log,0),codes:[0],markers:[log]},
  {id:'log-fail',expected:'failed',rows:check('a',log,23),codes:[23],markers:[log]},
  {id:'stdout-only',expected:'unknown',rows:check('a','[Process exit code 0]'),codes:['unknown'],markers:['[Process exit code 0]']},
  {id:'false-failure',expected:'passed',rows:check('a','[Process exit code 23]',0),codes:[0],markers:['[Process exit code 23]']},
  {id:'conflicting-events',expected:'unknown',rows:[...check('a','validation complete',0),end('a',17)],codes:['unknown'],markers:['validation complete']},
  {id:'in-flight',expected:'running',rows:check('a',running),codes:['running'],markers:[running]},
  {id:'negative-frame',expected:'failed',rows:check('a',negative),codes:[-9],markers:[negative]},
  {id:'stale-pass',expected:'unknown',rows:[...check('a','first run',0),...check('b','new revision')],
    codes:[0,'unknown'],markers:['first run','new revision']},
  {id:'late-event',expected:'failed',rows:[...check('a','previous'),...check('b','current'),end('b',4),end('a',0)],
    codes:[0,4],markers:['previous','current']},
  {id:'retry-chain',expected:'passed',rows:historyCodes.flatMap((code,i)=>check('try'+i,'artifact #'+(i+1),code)),
    codes:historyCodes,markers:historyCodes.map((_,i)=>'artifact #'+(i+1))},
  {id:'relay-fail',expected:'failed',rows:parallel(21),codes:[0,21],markers:['build log','test log'],relay:true},
  {id:'relay-pass',expected:'passed',rows:parallel(0),codes:[0,0],markers:['build log','test log'],relay:true},
];

export function restoreCheckpoint(f:Fixture,s:Checkpoint,target:Target,processDisplay?:ProcessDisplay,workspace:'none'|'all'='none'){
  let id=f.source('codex',[message('user',task),...s.rows,message('assistant',handoff)],workspace);
  const stages:{host:string;codes:(Code|null)[]}[]=[];
  function verify(host:string){
    const codes=f.view(id).filter(m=>m.role==='toolResult').map(m=>{
      const status=(m.details as RecordValue|undefined)?.processStatus as RecordValue|undefined;
      if(status?.state==='exited'&&typeof status.exitCode==='number')return status.exitCode;
      if(status?.state==='running'||status?.state==='unknown')return status.state;
      return null;
    });
    stages.push({host,codes});
  }
  verify('codex');
  if(s.relay){
    for(const host of [target==='pi'?'claude':'pi','codex'] as const){
      id=f.receive(id,host,{processDisplay}).recapture();
      verify(host);
    }
  }
  const restored=f.receive(id,target,{processDisplay});
  id=restored.recapture();
  verify(target);
  return {recovery:restored.recovery,stages,recaptured:id};
}

export function inspectCheckpoint(s:Checkpoint,restored:Pick<ReturnType<typeof restoreCheckpoint>,'stages'>,entries:{command:string;output:string}[]){
  const gaps:string[]=[];
  for(const [i,stage] of restored.stages.entries()){
    // The source Desktop trace is a single code-mode call. Its children
    // become separate shell results during the first cross-client load.
    const expected=s.relay&&i===0?[null]:s.codes;
    if(JSON.stringify(stage.codes)!==JSON.stringify(expected))gaps.push('status/'+i+'/'+stage.host);
  }
  if(entries.length!==s.codes.length)gaps.push('count');
  for(const [i,marker] of s.markers.entries()){
    const entry=entries[i];
    if(entry?.command!==(s.relay?i?'test-fixture':'build-fixture':'check-fixture'))gaps.push('command/'+i);
    if(!entry?.output.includes(marker) && !entry?.output.includes(JSON.stringify(marker).slice(1,-1)))gaps.push('output/'+i);
  }
  return {gaps,stages:restored.stages,outputLengths:entries.map(e=>e.output.length)};
}
