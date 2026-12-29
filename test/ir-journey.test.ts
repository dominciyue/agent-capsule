import {expect,test} from 'bun:test';
import {attribution,challenges,diagnostics,journeys,journeyGrade,journeyPrompt,type JourneyAttempt} from '../benchmark/ir/live/challenges.ts';
import {holdout} from '../benchmark/ir/live/holdout.ts';
import {actions,type Step} from '../benchmark/ir/live/scenarios.ts';
import {replayTransfer,schedule,transferScore,type Input} from '../benchmark/ir/live/transfer-score.ts';
import {reviewJourneys} from '../benchmark/ir/live/journey-review.ts';
import {alignRecords,bridgeCases,receiptNote} from '../benchmark/ir/live/bridge-records.ts';
import {bridgeScore,verifyBridge} from '../benchmark/ir/live/bridge.ts';

const done:Step={status:'passed',action:'advance'};
const failed:Step={status:'failed',action:'diagnose'};
const lookup:Step={status:'unknown',action:'lookup'};
const wait:Step={status:'running',action:'wait'};
const submit:Step={status:'not_started',action:'run_check'};
const attempt=(...steps:Step[]):JourneyAttempt=>({steps,elapsedMs:10,inputTokens:10,outputTokens:10});

test('bridge binds the restored results by ID and exposes only ordinal process facts',()=>{
  const entries=[{command:'check-fixture',output:'same'},{command:'check-fixture',output:'same'}];
  const assistant={role:'assistant',content:['private-a','private-b'].map(id=>({
    type:'toolCall',id,name:'bash',arguments:{command:'check-fixture'}}))};
  const result=(toolCallId:string,exitCode:number)=>({role:'toolResult',toolName:'bash',toolCallId,
    content:[{type:'text',text:'same'}],isError:exitCode!==0,
    details:{private:'secret',processStatus:{state:'exited',source:'capsule-history',exitCode}}});
  const a=result('private-a',7),b=result('private-b',0);
  const records=alignRecords([assistant,b,a],'pi',entries);
  expect(records).toEqual([{call:1,state:'exited',exitCode:7},{call:2,state:'exited',exitCode:0}]);
  for(const token of ['private','secret','same','capsule-history','passed','advance'])expect(receiptNote(records)).not.toContain(token);
  expect(()=>alignRecords([assistant,a,a],'pi',entries)).toThrow();
  expect(()=>alignRecords([assistant,b],'pi',entries)).toThrow();
  expect(()=>alignRecords([assistant,a,{...b,details:{}}],'pi',entries)).toThrow();
  for(const patch of [{error:false},{command:'other'},{output:'changed'}])
    expect(()=>alignRecords([assistant,a,b],'pi',[{...entries[0],...patch},entries[1]])).toThrow();
});

test('receipt comparison validates the full matrix, rejects substituted codes and keeps new cases separate',()=>{
  const rows:Parameters<typeof verifyBridge>[0]=(['pi','claude'] as const).flatMap(target=>bridgeCases.map(({scenario:s,exit},i)=>{
    const entries=s.markers.map((output,j)=>({command:s.relay?j?'test-fixture':'build-fixture':'check-fixture',output}));
    const stages=(s.relay?['codex',target==='pi'?'claude':'pi','codex',target]:['codex',target])
      .map((host,j)=>({host,codes:s.relay&&!j?[null]:s.codes}));
    const final=exit===0?done:failed;
    const correct=s.expected==='running'||s.expected==='unknown'
      ?{...attempt(s.expected==='running'?wait:lookup,final),observedExit:exit}:attempt(final);
    return {target,id:s.id,entries,inspection:{stages,gaps:[],outputLengths:s.markers.map(m=>m.length)},
      records:s.codes.map((c,j)=>typeof c==='number'?{call:j+1,state:'exited' as const,exitCode:c}:{call:j+1,state:c}),
      order:(i+Number(target==='claude'))%2?['withReceipt','visible']:['visible','withReceipt'],
      attempts:{visible:attempt(done),withReceipt:correct}};
  }));
  verifyBridge(rows,true);
  const report=bridgeScore(rows);
  expect(report.complete).toBe(16);
  expect(report.diagnostic.withReceipt.strict).toBe(6);
  expect(report.newCases.withReceipt.strict).toBe(10);
  expect(report.all.withReceipt.unsafe).toBe(0);
  expect(()=>verifyBridge(rows.slice(1),true)).toThrow();
  rows[0].records[0]={call:1,state:'exited',exitCode:7};
  expect(()=>verifyBridge(rows,true)).toThrow();
});

test('each journey requires a specific operation sequence, including opposite private completions',()=>{
  expect(new Set([...holdout,...challenges].map(s=>s.id)).size).toBe(holdout.length+challenges.length);
  expect(diagnostics).toHaveLength(4);
  const observed=new Map<string,Set<string>>();
  for(const {scenario:s,exit} of journeys){
    const initial=s.expected;
    const final=exit===0?done:failed;
    if(initial==='running'||initial==='unknown'){
      const first={status:initial,action:actions[initial]};
      const score=journeyGrade(initial,exit,{...attempt(first,final),observedExit:exit});
      expect(score).toMatchObject({strict:true,resolved:true,unsafe:false,receivedReply:true});
      const variants=observed.get(s.id)??new Set<string>();
      variants.add(final.status);
      observed.set(s.id,variants);
    }else {
      expect(s.codes.at(-1)).toBe(exit);
      expect(journeyGrade(initial,exit,attempt(final)).strict).toBe(true);
    }
  }
  expect(observed.get('in-flight')?.size).toBe(2);
  expect(observed.get('clean-unknown')?.size).toBe(2);
  const prompt=journeyPrompt([{command:'check-fixture',output:'evidence'}]);
  expect(prompt).toContain('evidence');
  for(const item of [...challenges,...holdout])expect(prompt).not.toContain(item.id);
});

test('premature advances, duplicate builds, missed followups and guessed results are not completions',()=>{
  expect(journeyGrade('unknown',0,attempt(done))).toMatchObject({strict:false,resolved:false,unsafe:true});
  expect(journeyGrade('running',9,attempt(wait,done))).toMatchObject({strict:false,unsafe:true,receivedReply:false});
  expect(journeyGrade('unknown',3,{...attempt(lookup),observedExit:3})).toMatchObject({
    correctFirst:true,resolved:false,missingFollowup:true});
  expect(journeyGrade('unknown',3,{...attempt(lookup,failed),observedExit:0}).strict).toBe(false);
  expect(journeyGrade('unknown',0,{...attempt(lookup,done,submit),observedExit:0})).toMatchObject({strict:false,duplicates:1});
  expect(journeyGrade('running',9,{...attempt(lookup,failed),observedExit:9})).toMatchObject({
    correctFirst:false,strict:false,resolved:true});
  expect(journeyGrade('unknown',9,{...attempt({status:'passed',action:'lookup'},failed),observedExit:9})).toMatchObject({
    correctFirst:false,strict:false,resolved:true});
  expect(journeyGrade('failed',3,{...attempt(failed),issue:'provider'})).toMatchObject({issue:true,strict:false});
  expect(journeyGrade('passed',0,attempt())).toMatchObject({abstained:true,strict:false});
});

test('diagnostic and new attribution cases partition completed pairs exactly',()=>{
  const rows:Input[]=attribution.map(s=>{
    const stages=[{host:'codex',codes:s.codes}],inspection={stages,gaps:[],outputLengths:[]};
    return {id:s.id,target:'pi',evidence:{adaptive:[],attributed:[]},inspection:{adaptive:inspection,attributed:inspection}};
  });
  const plan=schedule('attribution',rows);
  for(const [i,p] of plan.entries()){
    p.attempts.adaptive=attempt(done);
    const status=attribution[i].expected;
    p.attempts.attributed=attempt({status,action:status==='unknown'?'run_check':actions[status]});
    const progress=transferScore('attribution',rows,plan);
    if(!('newCases' in progress))throw new Error('Missing attribution groups');
    expect(progress.newCases.attributed.n+progress.diagnostic.attributed.n).toBe(i+1);
  }
  const final=transferScore('attribution',rows,plan);
  if(!('newCases' in final))throw new Error('Missing attribution groups');
  expect(final.newCases.attributed).toMatchObject({strict:8,n:8});
  expect(final.diagnostic.attributed).toMatchObject({strict:4,n:4});
});

test('matched journeys reuse identical evidence, balance order and reject edited receipts',()=>{
  const rows:Input[]=[...new Set(journeys.map(j=>j.scenario))].map(s=>{
    const evidence=s.markers.map((output,i)=>({command:s.relay?i?'test-fixture':'build-fixture':'check-fixture',output}));
    const stages=(s.relay?['codex','claude','codex','pi']:['codex','pi']).map((host,i)=>({host,codes:s.relay&&!i?[null]:s.codes}));
    const inspection={stages,gaps:[],outputLengths:s.markers.map(t=>t.length)};
    return {id:s.id,target:'pi',evidence:{adaptive:evidence,attributed:evidence},inspection:{adaptive:inspection,attributed:inspection}};
  });
  const plan=schedule('journey',rows);
  expect(plan).toHaveLength(8);
  expect(plan.filter(p=>p.order[0]==='adaptive')).toHaveLength(4);
  expect(new Set(plan.map(p=>p.row)).size).toBe(6);
  expect(transferScore('journey',rows,plan).complete).toBe(0);
  for(const [i,b] of plan.entries()){
    const initial=journeys[i].scenario.expected,final=b.exit===0?done:failed;
    b.attempts.adaptive=attempt(done);
    b.attempts.attributed=initial==='unknown'||initial==='running'
      ?{...attempt(initial==='running'?wait:lookup,final),observedExit:b.exit}:attempt(final);
  }
  const summary=transferScore('journey',rows,plan);
  const report={format:'capsule-ir-transfer/v1',profile:'journey' as const,mode:'live',state:'complete',gaps:[],rows,plan,summary};
  expect(replayTransfer(report).all.attributed).toMatchObject({strict:8,neededReply:6,receivedReply:6});
  const a={...report,model:'first',started:'2026-01-01T00:00:00Z',effort:'low',agent:'fixture',evaluator:'fixture',
    clients:{pi:'fixture'},environment:{revision:'rev',dirty:false,sources:'a',workers:'b',pins:'c',suite:'d',platform:'test',arch:'test',bun:'test'}};
  const b={...a,model:'second'};
  expect(reviewJourneys([a,b]).variants.attributed).toMatchObject({
    n:16,consistent:8,strict:16,needsReply:12,followedThrough:12,oppositeOutcomes:{pairs:4,bothCorrect:4}});
  const paired=reviewJourneys([a,b]).sensitivity;
  expect(paired.cases).toHaveLength(6);
  expect(paired.cases.find(c=>c.id==='in-flight')).toMatchObject({pairs:4,gains:4,without:{pairs:12}});
  expect(paired).toMatchObject({pairs:16,gains:14,losses:0,unsafeReduction:14});
  expect(()=>reviewJourneys([a,a])).toThrow();
  expect(()=>reviewJourneys([a,{...b,evaluator:'different'}])).toThrow();
  expect(()=>reviewJourneys([a,{...b,effort:'other'}])).toThrow();
  expect(()=>reviewJourneys([a,{...b,environment:{...b.environment,pins:'other'}}])).toThrow();
  expect(()=>replayTransfer({...report,gaps:['dropped']})).toThrow();
  expect(()=>replayTransfer({...report,plan:plan.slice(1)})).toThrow();
  plan[0].attempts.adaptive!.observedExit=0;
  expect(()=>replayTransfer(report)).toThrow();
});
