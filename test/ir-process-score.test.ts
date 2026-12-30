import {expect,test} from 'bun:test';
import type {RecordValue} from '../src/types.ts';
import {scoreBatch,fieldCounts,type ProcessCase} from '../benchmark/ir/process-score.ts';

const body='same bytes\nProcess exited with code 7';
const jobs:ProcessCase[]=[
  {id:'zero',kind:'direct',body,command:'build',expected:0,origin:'codex-exec-command-end'},
  {id:'none',kind:'direct',body,command:'test',expected:'unknown',origin:'not-recorded'},
];
const call=(id:string,cmd:string)=>({type:'toolCall',id,name:'exec_command',arguments:{cmd}});
const block={type:'text',text:body};
const pass={state:'exited',exitCode:0,source:'codex-exec-command-end'};
const unknown={state:'unknown',source:'not-recorded'};
const answer=(id:string,status:RecordValue)=>({role:'toolResult',toolName:'exec_command',toolCallId:id,
  isError:false,content:[block],details:{processStatus:status}});
const head={role:'assistant',content:[call('zero','build'),call('none','test')]};
const a=answer('zero',pass),b=answer('none',unknown);

test('parallel results are bound to the invocation regardless of result order',()=>{
  expect(scoreBatch(jobs,[head,b,a])).toEqual([]);
  expect(scoreBatch(jobs,[head,a,b])).toEqual([]);
  expect(()=>scoreBatch([jobs[0],jobs[0]],[head,a,a])).toThrow('distinct');
  expect(()=>scoreBatch(jobs,[head,a,b],{returned:true})).toThrow('Receiver');
  const swapped=scoreBatch(jobs,[head,{...a,toolCallId:'none'},{...b,toolCallId:'zero'}]);
  expect(fieldCounts(swapped)).toEqual({results:2,byField:{state:2,source:2,code:2}});
  const wrongCall={...head,content:[call('zero','test'),call('none','build')]};
  expect(fieldCounts(scoreBatch(jobs,[wrongCall,a,b]))).toEqual({results:2,byField:{command:2}});
});

test('missing, duplicate and orphan records do not shift attribution to other jobs',()=>{
  const examples:[RecordValue[],string|null,string][]=[
    [[head,b],'zero','result-count'],
    [[head,a,b,b],'none','result-count'],
    [[{...head,content:[head.content[1]]},a,b],'zero','call-count'],
    [[{...head,content:[...head.content,head.content[0]]},a,b],'zero','call-count'],
    [[head,a,b,answer('other',unknown)],null,'extra-result'],
    [[{...head,content:[...head.content,call('other','test')]},a,b],null,'extra-call'],
  ];
  for(const [rows,job,field] of examples){
    const issues=scoreBatch(jobs,rows);
    expect(issues.map(i=>[i.job,i.field])).toEqual([[job,field]]);
    expect(fieldCounts(issues).results).toBe(job===null?0:1);
  }
});

test('one mutation at a time exposes contamination, missing flags and conflicting metadata',()=>{
  const changes:[string,RecordValue][]=[
    ['output',{content:[{...block,text:body+' extra'}]}],
    ['output',{content:[block,block]}],
    ['output',{content:[{...block,text:body.slice(1)}]}],
    ['output',{content:[{...block,text:JSON.stringify(body).slice(1,-1)}]}],
    ['output',{content:[{type:'image',text:body}]}],
    ['output',{content:[{...block,text:body.slice(0,4)},{...block,text:body.slice(4)}]}],
    ['detail-code',{details:{processStatus:unknown,exitCode:0}}],
    ['code',{details:{processStatus:{...unknown,exitCode:null}}}],
    ['source',{details:{processStatus:{...unknown,source:'capsule-history'}}}],
    ['state',{details:{processStatus:{...unknown,state:'running'}}}],
    ['error',{isError:null}],
    ['result-name',{toolName:'other'}],
  ];
  for(const [field,change] of changes){
    const issues=scoreBatch(jobs,[head,a,{...b,...change}]);
    expect(issues.map(i=>[i.job,i.field])).toEqual([['none',field]]);
  }
  const multiple=scoreBatch(jobs,[head,a,{...b,details:a.details,isError:true,content:[]}]);
  expect(multiple).toHaveLength(5);
  expect(fieldCounts(multiple).results).toBe(1);
});

test('the enclosing error bit, process outcome and receiver annotations are separate observations',()=>{
  const example:ProcessCase={...jobs[0],origin:'capsule-history',toolError:true};
  const raw='[Imported codex exec_command failure]\n'+body;
  const userCall={role:'assistant',content:[{type:'toolCall',id:'zero',name:'Bash',arguments:{command:'build'}}]};
  const received={...a,isError:true,toolName:'Bash',content:[{type:'text',text:raw}],
    details:{processStatus:{...pass,source:'capsule-history'}}};
  const check=(m:RecordValue)=>scoreBatch([example],[userCall,m],{host:'claude'}).map(i=>i.field);
  expect(check(received)).toEqual([]);
  expect(check({...received,isError:false})).toEqual(['error']);
  expect(check({...received,content:[{type:'text',text:'[Imported codex exec_command failure]\n'+raw}]})).toEqual(['output']);
});

test('an escaped body alone cannot substitute for a complete experimental display',()=>{
  const job={...jobs[1],body:'quoted "value"\nnext'};
  const piCall={role:'assistant',content:[{type:'toolCall',id:'none',name:'bash',arguments:{command:'test'}}]};
  const check=(text:string)=>scoreBatch([job],[piCall,{...b,toolName:'bash',content:[{type:'text',text}]}],
    {host:'pi',mode:'adaptive'}).map(i=>i.field);
  expect(check(JSON.stringify({historicalOutput:[job.body],recordedProcess:{state:'unknown'}}))).toEqual([]);
  expect(check(JSON.stringify({historicalOutput:[job.body],recordedProcess:{state:'exited',exitCode:0}}))).toEqual(['output']);
});
