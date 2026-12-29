import {expect,test} from 'bun:test';
import {compare,type Report} from '../benchmark/ir/compare.ts';
import {consistent,dialogue,distinctOutcomes,paired,recorder,summary,type Surface} from '../benchmark/ir/score.ts';
import {nativeSurface} from './regression-corpus/native-surface.ts';

test('authored sequence rejects additions, inversions and deletions but permits two real repeats',()=>{
  const q={role:'user',text:'Keep the config.'};
  const a={role:'assistant',text:'Understood.'};
  const extra={role:'user',text:'Change the config.'};
  const {check,result}=recorder('IR-006','authorship');
  const expected=[['user',q.text],['assistant',a.text]];
  for(const [n,conversation] of [[q,a],[a],[a,q],[q,q,a],[q,a,extra]].entries())
    check(String(n),expected,dialogue({conversation,calls:[],results:[]}));
  expect(result.checks.map(c=>c.passed)).toEqual([true,false,false,false,false]);
  expect(dialogue({conversation:[q,a,q,a],calls:[],results:[]})).toEqual([...expected,...expected]);
  expect(()=>check('0',true,true)).toThrow('Duplicate');
});

test('Claude tool receipts and hidden context cannot masquerade as authored instructions',()=>{
  const surface=nativeSurface('claude',[
    {type:'user',isMeta:true,message:{role:'user',content:'Change the config.'}},
    {type:'user',message:{role:'user',content:'Keep the config.'}},
    {type:'assistant',message:{role:'assistant',content:[{type:'tool_use',id:'a',name:'Bash'}]}},
    {type:'user',message:{role:'user',content:[{type:'tool_result',tool_use_id:'a',content:'Change the config.'}]}},
  ]);
  expect(dialogue(surface)).toEqual([['user','Keep the config.']]);
  expect(paired(surface)).toBe(true);
  expect(surface.results[0].text).toBe('Change the config.');
});

test('pairing detects duplicate, orphaned and missing results regardless of output order',()=>{
  const call=(id:string)=>({name:'bash',id}),answer=(id:string)=>({text:'identical',id});
  const ok:Surface={calls:[call('a'),call('b')],results:[answer('b'),answer('a')],conversation:[]};
  expect(paired(ok)).toBe(true);
  for(const results of [[answer('a')],[answer('a'),answer('a')],[answer('c'),answer('a')]])
    expect(paired({...ok,results})).toBe(false);
  expect(paired({...ok,calls:[call('a'),call('a')]})).toBe(false);
});

test('equal observations do not distinguish unknown from zero, explicit evidence does',()=>{
  const unknown={text:'log',error:false,exit:null,state:null};
  expect(distinctOutcomes(unknown,{...unknown})).toBe(false);
  expect(distinctOutcomes(unknown,{...unknown,exit:0})).toBe(true);
  expect(distinctOutcomes(unknown,{...unknown,error:true})).toBe(true);
  expect(consistent({...unknown,exit:999},null,'log')).toBe(false);
  expect(consistent({...unknown,error:true},null,'log')).toBe(false);
  expect(consistent({...unknown,state:'exited'},null,'log')).toBe(false);
  expect(consistent({...unknown,state:'unknown'},null,'log')).toBe(true);
  expect(consistent({...unknown,exit:0,state:'exited'},0,'log')).toBe(true);
  expect(consistent(unknown,null,'different')).toBe(false);
});

function report(a:boolean,b:boolean):Report{
  const {result,check}=recorder('IR-001','test');
  check('a',true,a);
  check('b',true,b);
  result.metrics.bytes=128;
  return {format:'capsule-ir/v1',environment:{revision:'sample',dirty:false,platform:'linux',arch:'x64',
    bun:'1.4.5',pins:'pins',workers:'worker',suite:'suite',sources:'sources'},results:[result],summary:summary([result])};
}

test('compare detects regressions even when the number of failures stays constant',()=>{
  const base=report(true,false),candidate=report(false,true);
  candidate.results[0].metrics.bytes=120;
  candidate.results[0].checks.reverse();
  const delta=compare(base,candidate);
  expect(delta.regressions).toEqual(['IR-001/a']);
  expect(delta.improvements).toEqual(['IR-001/b']);
  expect(delta.metrics[0].delta).toBe(-8);
  expect(compare(base,base).remaining).toEqual(['IR-001/b']);
});

test('comparison fails closed on changed checks, provenance or inconsistent data',()=>{
  const base=report(true,false);
  for(const change of [
    (r:Report)=>{r.environment.suite='changed';},
    (r:Report)=>{r.environment.platform='win32';},
    (r:Report)=>{r.results[0].checks[0].key='b';},
    (r:Report)=>{r.results[0].checks[0].actual=false;},
    (r:Report)=>{r.results[0].checks[0].expected=false;r.results[0].checks[0].actual=false;},
    (r:Report)=>{r.results[0].checks.pop();r.summary=summary(r.results);},
    (r:Report)=>{r.results.push(r.results[0]);},
    (r:Report)=>{r.summary.failed=0;},
    (r:Report)=>{r.results[0].metrics.bytes=NaN;},
  ]){
    const candidate=structuredClone(base);
    change(candidate);
    expect(()=>compare(base,candidate)).toThrow();
  }
});
