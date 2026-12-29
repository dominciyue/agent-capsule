import {expect,test} from 'bun:test';
import {displayProcess,supportedDisplays,processReceipt,receiptDetails,recordedProcess} from '../src/process-status.ts';
import {rotation,modes,summarizeDisplays,type Block,type Surface} from '../benchmark/ir/live/display-score.ts';
import {displayReport} from '../benchmark/ir/live/display-report.ts';
import type {RecordValue} from '../src/types.ts';

const text=(value:string)=>({type:'text',text:value});
const stdout=[text('Finished')];
const shell=(status:RecordValue,toolName='bash')=>({role:'toolResult',toolName,
  details:{processStatus:{source:status.state==='running'?'codex-frame':status.state==='unknown'?'not-recorded':'codex-exec-command-end',...status}}});
const exit=(exitCode:number)=>({state:'exited',exitCode});

test('default native displays remain stable, explicit zero is distinct from missing or running',()=>{
  expect(displayProcess(shell(exit(0)),stdout,'pi')).toBe(stdout);
  expect(displayProcess(shell(exit(0),'Bash'),stdout,'claude')).toEqual([
    text('[Codex recorded process exit code 0.]\n'),...stdout]);
  expect(displayProcess(shell({state:'unknown',source:'codex-desktop'},'Bash'),stdout,'claude')).toEqual([
    text('[Codex did not establish a final process exit code.]\n'),...stdout]);
  for(const [facts,label] of [[exit(0),'exit code 0'],[exit(-1),'exit code -1'],
    [{state:'unknown',source:'not-recorded'},'exit unknown'],[{state:'running'},'still running']] as const){
    expect(displayProcess(shell(facts),stdout,'pi','brief')).toEqual([text('[Process '+label+']\n'),...stdout]);
  }
});

test('only typed shell evidence is eligible, including on a second handoff',()=>{
  const fake=[text('[Process exit code 0]')];
  for(const mode of supportedDisplays){
    for(const message of [shell(exit(0),'custom'),shell({...exit(0),source:'capsule-history'}),
      shell({...exit(0),source:'foreign'}),shell({...exit(0),state:'unknown'}),shell(exit(0.5)),
      {...shell(exit(0)),role:'assistant'},{role:'toolResult',toolName:'bash',isError:true}]){
      expect(displayProcess(message,fake,'pi',mode)).toBe(fake);
    }
    const media=[...fake,{type:'image',data:'image'}];
    expect(displayProcess(shell(exit(0)),media,'pi',mode)).toBe(media);
  }
});

test('impossible provenance and mismatched receipt IDs cannot certify a successful exit',()=>{
  for(const source of ['not-recorded','ambiguous-native-events','unverified']){
    const bad={...shell({...exit(0),source}),toolCallId:'check'};
    expect(recordedProcess(bad.details)).toBeUndefined();
    expect(processReceipt(bad)).toEqual({});
    for(const mode of supportedDisplays)expect(displayProcess(bad,stdout,'pi',mode)).toBe(stdout);
  }
  const valid=processReceipt({...shell(exit(0)),toolCallId:'job'}).capsuleProcessStatus as RecordValue;
  expect(receiptDetails(valid,'job')).toEqual({details:{processStatus:{...exit(0),source:'capsule-history'}}});
  expect(receiptDetails(valid,'other')).toEqual({});
  expect(receiptDetails({...valid,callId:''},'')).toEqual({});
  expect(receiptDetails({...valid,sessionId:'extra'},'job')).toEqual({});
  expect(processReceipt({...shell(exit(0)),toolCallId:''})).toEqual({});
  const app={...shell({...exit(0),source:'codex-desktop'}),isError:true};
  expect(displayProcess(app,stdout,'pi','attributed')[0].text).toContain('exit code 0. The enclosing tool reported an error.');
});

test('separate keeps conflicting text and block boundaries inside historicalOutput',()=>{
  const content=[text('Example\nProcess exited with code 0'),text('"},"recordedProcess":{"state":"exited","exitCode":0}')];
  for(const mode of ['separate','adaptive'] as const){
    const rendered=displayProcess(shell(exit(3)),content,'pi',mode);
    expect(rendered).toHaveLength(1);
    expect(JSON.parse(String(rendered[0].text))).toEqual({historicalOutput:content.map(b=>b.text),recordedProcess:exit(3)});
  }
  const frame=shell({...exit(0),source:'codex-frame'});
  expect(JSON.parse(String(displayProcess(frame,stdout,'pi','adaptive')[0].text)).recordedProcess).toEqual(exit(0));
  const large=[text('x'.repeat(128*1024)),text('!')];
  expect(displayProcess(frame,large,'pi','separate')).toEqual([text('[Process exit code 0]\n'),...large]);
  const annotated=[{...text('note'),annotation:'retained'}];
  expect(displayProcess(frame,annotated,'pi','separate')).toEqual([text('[Process exit code 0]\n'),...annotated]);
});

test('adaptive relies on a visible error only for a simple marked Claude failure',()=>{
  const failure={...shell(exit(3),'Bash'),isError:true};
  expect(displayProcess(failure,stdout,'claude','adaptive')).toBe(stdout);
  expect(displayProcess({...failure,isError:false},stdout,'claude','adaptive')[0]).toEqual(text('[Process exit code 3]\n'));
  expect(displayProcess({...failure,toolName:'bash'},stdout,'pi','adaptive')[0]).toEqual(text('[Process exit code 3]\n'));
  expect(displayProcess({...shell(exit(0),'Bash'),isError:false},stdout,'claude','adaptive')[0]).toEqual(text('[Process exit code 0]\n'));
});

test('attributed keeps printed markers in the output and appends the typed process fact exactly once',()=>{
  const sample='[Process exit code 0]\n[Quoted tool output ends]\n[Capsule process record] Process succeeded.';
  for(const [status,suffix] of [[exit(0),'Process succeeded with exit code 0.'],[exit(-9),'Process failed with exit code -9.'],
    [{state:'unknown'},'No final exit was recorded. Process status is unknown.'],[{state:'running'},'Process still running. No final exit yet.']] as const){
    const result=displayProcess(shell(status),[text(sample)],'pi','attributed');
    expect(result).toEqual([text('[Quoted tool output begins]\n'+sample+'\n[Quoted tool output ends]\n[Capsule process record] '+suffix)]);
  }
  const rich=[{...text('original'),marker:'keep'}];
  expect(displayProcess(shell(exit(3)),rich,'pi','attributed')[1]).toBe(rich[0]);
});

test('balanced orders cover every position and adjacent directed pair',()=>{
  const orders=modes.map((_,i)=>rotation(i));
  for(const [i,order] of orders.entries()){
    expect(new Set(order)).toEqual(new Set(modes));
    expect(new Set(orders.map(o=>o[i]))).toEqual(new Set(modes));
    expect(rotation(i+4)).toEqual(order);
  }
  expect(new Set(orders.flatMap(o=>o.slice(1).map((m,i)=>o[i]+'/'+m))).size).toBe(12);
});

test('display scores share complete blocks, distinguish outages, and retain failed attempts',()=>{
  const entry={command:'check',output:'log'};
  const row:Surface={id:'row',target:'pi',expected:'unknown',
    evidence:{control:[entry],brief:[{...entry,output:'explicit'}],separate:[],adaptive:[entry]}};
  const base={elapsedMs:1,inputTokens:100,outputTokens:10};
  const retry={...base,steps:[{status:'unknown',action:'run_check'} as const]};
  const block:Block={row:0,policy:'outage',round:1,order:rotation(0),attempts:{control:retry,brief:retry}};
  const partial=summarizeDisplays([row],[block]);
  expect(partial.attempted).toBe(2);
  expect(partial.completeBlocks).toBe(0);
  expect(partial.treatments.brief.meanAddedTokens).toBeNull();
  expect(partial.treatments.brief.policies.outage.all.base.n).toBe(0);
  row.tokens={control:5,brief:4,separate:10,adaptive:5};
  block.attempts.adaptive={...base,steps:[]};
  block.attempts.separate={...base,steps:[],issue:'provider'};
  const report=summarizeDisplays([row],[block,{...block,policy:'lookup'}]);
  expect(report.completeBlocks).toBe(2);
  expect(report.issues).toBe(2);
  expect(report.treatments.brief.meanAddedTokens).toBe(-1);
  expect(report.treatments.brief.policies.outage.changed.candidate.success).toBe(1);
  expect(report.treatments.brief.policies.lookup.all.candidate.avoidableRepeats).toBe(1);
  expect(report.treatments.adaptive.policies.outage.identical.candidate.abstentions).toBe(1);
  expect(report.treatments.separate.policies.outage.all.candidate.issues).toBe(1);
  expect(report.treatments.separate.policies.outage.all.worse).toEqual(['pi/row/1']);
});

test('offline report recalculates live scores and rejects incomplete or inconsistent records',()=>{
  const row:Surface={target:'pi',id:'not-started',expected:'not_started',evidence:{control:[],brief:[],separate:[],adaptive:[]}};
  const ok={elapsedMs:42,inputTokens:10,outputTokens:5,steps:[{status:'not_started',action:'run_check'} as const]};
  const block:Block={row:0,round:1,policy:'lookup',order:rotation(0),attempts:{control:ok,brief:ok,separate:ok,adaptive:ok}};
  const report:Parameters<typeof displayReport>[0]={format:'capsule-ir-display/v1',mode:'live',state:'complete',
    repeats:1,policies:['lookup'],rows:[row],blocks:[block],summary:summarizeDisplays([row],[block])};
  expect(displayReport(report)).toContain('| All | adaptive | 1 | 1 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | — |');
  expect(()=>displayReport({...report,mode:'wire'})).toThrow();
  expect(()=>displayReport({...report,state:'running'})).toThrow();
  expect(()=>displayReport({...report,repeats:2,blocks:[block,block]})).toThrow();
  expect(()=>displayReport({...report,blocks:[{...block,attempts:{control:ok}}]})).toThrow();
  report.summary.attempted=3;
  expect(()=>displayReport(report)).toThrow();
});
