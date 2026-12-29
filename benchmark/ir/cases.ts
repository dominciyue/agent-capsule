import {appendFileSync,mkdirSync,readFileSync,statSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {isDeepStrictEqual as same} from 'node:util';
import type {RecordValue} from '../../src/types.ts';
import {command,content,event,item,jsonl,message,outcome,outcomes,parallel,piRows,sessionId,stamp,targets,text,tools,turn,type Fixture} from './fixtures.ts';
import {consistent,dialogue,distinctOutcomes,paired,type Measure,type Surface} from './score.ts';

interface Scenario {
  id:string;
  title:string;
  run(f:Fixture,check:Measure,metrics:Record<string,number>):void|Promise<void>;
}

const engine=['Choose storage.','Options?','Redis','Redis selected.','SQLite','SQLite selected.'];
const active=[engine[0],engine[1],engine[4],engine[5]];
const transcript=(lines:string[])=>lines.map((line,i)=>[i%2?'assistant':'user',line]);
const read=(file:string)=>readFileSync(file,'utf8');
const codexDialogue=(lines:string[])=>lines.flatMap((line,i)=>i%2?[]:turn(line,lines[i+1]));
const transcriptCases:Scenario[]=[
  {id:'IR-005',title:'A later user correction follows the original request',run(f,check){
    const lines=['Use Redis.','Recorded.','Use SQLite instead.','Revised.'];
    const id=f.source('codex',codexDialogue(lines));
    for(const to of targets)check(to+'/correction',transcript(lines),dialogue(f.receive(id,to).surface));
  }},
  {id:'IR-006',title:'Retain the exact prohibition around tool history',run(f,check){
    const prompt='Do not modify config.toml.';
    const id=f.source('codex',[message('user',prompt),...command('Read only.'),message('assistant','Acknowledged.')]);
    for(const to of targets)check(to+'/prohibition',transcript([prompt,'Acknowledged.']),dialogue(f.receive(id,to).surface));
  }},
  {id:'IR-007',title:'Identical submissions are distinct occurrences',run(f,check){
    const lines=['Continue.','Part one.','Continue.','Part two.'];
    const id=f.source('codex',codexDialogue(lines));
    for(const to of [...targets,'codex','dsh'] as const)
      check(to+'/occurrences',transcript(lines),dialogue(f.receive(id,to).surface));
  }},
  {id:'IR-008',title:'Ambient input cannot become another human turn',run(f,check){
    const lines=['Review only.','Understood.'];
    const ambient=message('user','<environment_context>\nReview only.\n</environment_context>');
    const id=f.source('codex',[ambient,...codexDialogue(lines)]);
    for(const to of targets)check(to+'/authorship',transcript(lines),dialogue(f.receive(id,to).surface));
  }},
  {id:'IR-009',title:'Pi selected ancestry excludes an abandoned decision',run(f,check){
    for(const parent of ['4','2']){
      const id=f.source('pi',piRows(engine,{'5':parent}));
      const expected=parent==='4'?engine:active;
      check(parent+'/view',expected,f.view(id).map(content));
      check(parent+'/claude',transcript(expected),dialogue(f.receive(id,'claude').surface));
    }
  }},
  {id:'IR-010',title:'Pi context edit supersedes the original text',run(f,check){
    const rows=piRows(['Old decision.','Recorded.']);
    rows.push({type:'context_edit',id:'3',parentId:'2',targetId:'1',replacement:{content:'Final decision.'}});
    const id=f.source('pi',rows);
    const expected=['Final decision.','Recorded.'];
    check('pi/view',expected,f.view(id).map(content));
    check('claude/edit',transcript(expected),dialogue(f.receive(id,'claude').surface));
  }},
  {id:'IR-011',title:'Compaction is context, not a new human request',run(f,check){
    const summary='Use the staged changes.';
    const lines=['Proceed.','Ready.'];
    const id=f.source('codex',[...turn('Obsolete question.','Obsolete reply.'),
      {type:'compacted',timestamp:stamp,payload:{message:summary}},...codexDialogue(lines)]);
    check('codex/summary-position',[0],f.store.image(id).view.summaryRows??[]);
    const pi=f.receive(id,'pi');
    check('pi/dialogue',transcript(lines),dialogue(pi.surface));
    const hidden=pi.rows.filter(r=>r.type==='custom_message' && r.customType==='capsule.compaction-summary' && r.display===false);
    check('pi/summary',[summary],hidden.map(content));
  }},
];

const toolCases:Scenario[]=[
  {id:'IR-001',title:'Desktop child exit zero differs from unknown',run(f,check){
    const images=[0,3,null,undefined].map(n=>f.source('codex',tools(parallel(n))));
    for(const to of targets){
      const results=images.map(id=>outcomes(to,f.receive(id,to).rows));
      check(to+'/result-counts',[2,2,2,2],results.map(r=>r.length));
      const [zero,failed,unknown,absent]=results.map(r=>r[1]);
      check(to+'/evidence',true,results.every((r,i)=>consistent(r[0],0,'build log') &&
        consistent(r[1],[0,3,null,null][i],'test log')));
      check(to+'/error-flags',[false,true], [zero?.error??null,failed?.error??null]);
      check(to+'/zero-vs-null',true,!!zero && !!unknown && distinctOutcomes(zero,unknown));
      check(to+'/zero-vs-absent',true,!!zero && !!absent && distinctOutcomes(zero,absent));
    }
  }},
  {id:'IR-002',title:'Native command-end events supply outcome evidence',run(f,check){
    const images=[0,17,undefined].map(n=>f.source('codex',tools(command('same output',n))));
    check('codex/distinct-native',3,new Set(images.map(id=>JSON.stringify(f.store.image(id).native))).size);
    const observations=images.map(id=>f.view(id).filter(m=>m.role==='toolResult').map(m=>outcome(m)));
    check('codex/result-counts',[1,1,1],observations.map(r=>r.length));
    check('codex/distinct-view-results',3,new Set(observations.map(r=>JSON.stringify(r))).size);
    for(const to of targets){
      const results=images.map(id=>outcomes(to,f.receive(id,to).rows));
      check(to+'/result-counts',[1,1,1],results.map(r=>r.length));
      const [zero,failed,unknown]=results.map(r=>r[0]);
      check(to+'/zero-and-unknown-evidence',true,consistent(zero,0,'same output') && consistent(unknown,null,'same output'));
      check(to+'/failure-if-recorded',true,!!failed && failed.text.includes('same output') && (failed.exit===null || failed.exit===17));
      check(to+'/native-failure',true,failed?.error??null);
      check(to+'/zero-vs-absent',true,!!zero && !!unknown && distinctOutcomes(zero,unknown));
    }
  }},
  {id:'IR-003',title:'Parallel child commands keep their own results',run(f,check){
    const id=f.source('codex',tools(parallel(3)));
    for(const to of targets){
      const {surface,rows}=f.receive(id,to);
      const commands=rows.flatMap(row=>{
        const parts=(row.message as RecordValue|undefined)?.content;
        if(!Array.isArray(parts))return [];
        return (parts as RecordValue[]).filter(b=>b.type==='tool_use' || b.type==='toolCall')
          .map(b=>String(((b.arguments??b.input) as RecordValue).command));
      });
      check(to+'/commands',['build-fixture','test-fixture'],commands);
      check(to+'/paired',true,paired(surface));
      check(to+'/outputs',['build log','test log'],surface.calls.map(c=>surface.results.find(r=>r.id===c.id)?.text??null));
      check(to+'/errors',[false,true],outcomes(to,rows).map(r=>r.error));
    }
  }},
  {id:'IR-004',title:'An exit marker printed by stdout cannot overrule the frame',run(f,check){
    const frame='Chunk ID: abcdef\nWall time: 0.1 seconds\nProcess exited with code 0\nOutput:\n';
    for(const [tag,body] of [['plain','log'],['quoted','log\nProcess exited with code 3']]){
      const id=f.source('codex',tools(command(frame+body)));
      check(tag+'/view',[false],f.view(id).filter(m=>m.role==='toolResult').map(m=>outcome(m).error));
      for(const to of targets)check(tag+'/'+to,false,outcomes(to,f.receive(id,to).rows)[0]?.error??null);
    }
  }},
  {id:'IR-013',title:'Round trips retain source evidence and outcome distinctions',run(f,check){
    for(const to of targets){
      const returned=[0,null,3].map((n,i)=>{
        const id=f.source('codex',tools(parallel(n)));
        const first=f.receive(id,to);
        const back=f.receive(first.recapture(),'codex');
        const earlier=join(back.recovery.artifacts!,'capsule-history',id,'native.jsonl');
        const original=Buffer.concat(f.store.image(id).native.map(k=>f.store.get(k)));
        check(to+'/archive-'+i,true,readFileSync(earlier).equals(original));
        check(to+'/pair-'+i,true,paired(back.surface) && back.surface.calls.length===2);
        const results=f.view(back.recapture()).filter(m=>m.role==='toolResult');
        check(to+'/result-count-'+i,2,results.length);
        return results.map(m=>outcome(m));
      });
      check(to+'/evidence',true,consistent(returned[0][1],0,'test log') && consistent(returned[1][1],null,'test log'));
      check(to+'/zero-vs-unknown',true,!!returned[0][1] && !!returned[1][1] && distinctOutcomes(returned[0][1],returned[1][1]));
      check(to+'/failure-flag',true,returned[2][1]?.error??null);
    }
  }},
  {id:'IR-021',title:'Interleaved and late exits keep their exact values through recapture',run(f,check){
    const calls=['alpha','beta','gamma'].map(call_id=>item({type:'function_call',name:'exec_command',
      call_id,arguments:JSON.stringify({cmd:'check-'+call_id})}));
    const result=(call_id:string)=>item({type:'function_call_output',call_id,output:call_id+' log'});
    const id=f.source('codex',tools([...calls,event({type:'exec_command_end',call_id:'alpha',exit_code:0}),
      result('gamma'),result('beta'),result('alpha'),event({type:'exec_command_end',call_id:'beta',exit_code:-17}),
      ...parallel(3)]));
    // Match using the independent body markers. A changed tool ID, error
    // prefix or notice alone cannot satisfy the numeric outcome contract.
    const labels=['alpha','beta','gamma','build','test'];
    const markers=(body:string)=>labels.filter(label=>body.includes(label+' log'));
    const aligned=(surface:Surface)=>paired(surface) && same(surface.calls.map(call=>
      markers(surface.results.find(r=>r.id===call.id)!.text)),labels.map(label=>[label]));
    const facts=(image:string)=>f.view(image).filter(m=>m.role==='toolResult').map(m=>{
      const o=outcome(m);
      return [markers(o.text),o.state,o.exit,o.error];
    });
    const expected=[
      [['gamma'],'unknown',null,false],[['beta'],'exited',-17,true],[['alpha'],'exited',0,false],
      [['build'],'exited',0,false],[['test'],'exited',3,true],
    ];
    check('codex/native-results',expected.slice(0,3),facts(id).slice(0,3));
    for(const to of targets){
      const first=f.receive(id,to);
      const captured=first.recapture();
      check(to+'/recaptured',expected,facts(captured));
      const back=f.receive(captured,'codex');
      check(to+'/paired',[true,true],[aligned(first.surface),aligned(back.surface)]);
      check(to+'/returned',expected,facts(back.recapture()));
      check(to+'/no-synthetic-events',false,back.rows.some(r=>r.type==='event_msg' &&
        (r.payload as RecordValue).type==='exec_command_end'));
    }
  }},
  {id:'IR-017',title:'Interactive terminals stay historical',run(f,check){
    const id=f.source('codex',tools(command('terminal receipt',undefined,{tty:true})));
    for(const to of targets){
      const {surface,recovery}=f.receive(id,to);
      check(to+'/unavailable','unmappable',recovery.handoff?.toolMap[0]?.category??null);
      check(to+'/no-live-shell',true,paired(surface) && surface.calls.length===1 && !/^(bash|pwsh)$/i.test(surface.calls[0].name));
      check(to+'/history',['terminal receipt'],surface.results.map(r=>r.text));
    }
  }},
  {id:'IR-020',title:'Registry overrides disambiguate a custom read tool',run(f,check){
    const {saveCaptureRecords}=f.api;
    for(const custom of [true,false]){
      const args:RecordValue={path:'sample.txt'};
      const messages:RecordValue[]=[{role:'user',content:'Inspect.'},
        {role:'assistant',content:[{type:'toolCall',id:'t1',name:'read',arguments:args}]},
        {role:'toolResult',toolCallId:'t1',toolName:'read',isError:false,content:[text('found')]},
        {role:'assistant',content:[text('Done.')]}];
      const native=[{type:'session',version:3,id:sessionId,timestamp:stamp,cwd:f.work},
        ...messages.map((message,i)=>({type:'message',id:String(i+1),parentId:i?String(i):null,message}))];
      const header={agentGoToolDialect:{version:1,harness:'pi',provenance:'registry-source',builtins:custom?[]:['read']}};
      const id=saveCaptureRecords(f.store,{harness:'pi',harnessVersion:'1.5.2',native,messages,header,model:{},notes:[]},
        {session:'fixture',workspace:f.work,workspaceMode:'none',statCache:false}).image;
      const {rows,recovery}=f.receive(id,'dsh',{availableTargetTools:['read']});
      const data=rows.find(r=>r.type==='tool/call')?.data as RecordValue|undefined;
      const received=JSON.parse(String(data?.arguments??'null'));
      const tag=custom?'custom':'builtin';
      check(tag+'/mapping',custom?'custom':'semantic',recovery.handoff?.toolMap[0]?.category??null);
      check(tag+'/arguments',true,custom?same(received,args):typeof received?.file_path==='string' &&
        resolve(recovery.workspace,received.file_path)===join(recovery.workspace,'sample.txt'));
    }
  }},
];

const storageCases:Scenario[]=[
  {id:'IR-012',title:'Snapshot and existing project have different file versions',run(f,check){
    const name='settings.txt', project=f.path('existing');
    mkdirSync(project);
    writeFileSync(join(f.work,name),'captured');
    writeFileSync(join(project,name),'receiver');
    const id=f.source('pi',piRows(['Review settings.txt.','Reviewed.']),'all');
    writeFileSync(join(f.work,name),'changed after save');
    const fresh=f.receive(id,'pi');
    check('fresh/version','captured',read(join(fresh.recovery.workspace,name)));
    const attached=f.receive(id,'pi',{attach:project,onConflict:'skip-workspace'});
    check('attach/version','receiver',read(join(attached.recovery.workspace,name)));
    check('attach/new-session',true,attached.recovery.sessionId!==fresh.recovery.sessionId);
  }},
  {id:'IR-014',title:'A three-host relay does not duplicate or invent instructions',run(f,check){
    const lines=['Review only.','Acknowledged.','Keep the file unchanged.','Understood.'];
    let id=f.source('codex',codexDialogue(lines));
    for(const to of ['pi','claude','codex'] as const){
      const hop=f.receive(id,to);
      check(to+'/dialogue',transcript(lines),dialogue(hop.surface));
      id=hop.recapture();
    }
  }},
  {id:'IR-015',title:'Reimporting a bundle keeps the same image and messages',async run(f,check){
    const {createBundle,unbundle,Store}=f.api;
    const lines=['Continue.','First.','Continue.','Second.'];
    const id=f.source('pi',piRows(lines));
    const file=f.path('full')+'.capsule',target=new Store(f.path('receiver'));
    await createBundle(f.store,id,file);
    for(const attempt of ['first','retry']){
      const result=await unbundle(target,file);
      check(attempt+'/root',true,result.image===id);
      check(attempt+'/messages',lines,target.image(result.image).view.messages.map(k=>content(target.json<RecordValue>(k))));
    }
  }},
  {id:'IR-016',title:'Delta after append agrees with full projection even on a fork',async run(f,check,metrics){
    const {createBundle,unbundle,Store}=f.api;
    const base=f.source('pi',piRows(engine.slice(0,4))),baseFile=f.path('base')+'.capsule';
    await createBundle(f.store,base,baseFile);
    const path=f.sourceFile('pi'),prefix=read(path);
    for(const parent of ['4','2']){
      writeFileSync(path,prefix);
      appendFileSync(path,jsonl(piRows(engine,{'5':parent}).slice(4)));
      const whole=f.capture('pi',f.work,path);
      const file=f.path('delta')+'.capsule',receiver=new Store(f.path('receiver'));
      const delta=await createBundle(f.store,whole,file,base);
      await unbundle(receiver,baseFile);
      const result=await unbundle(receiver,file);
      check(parent+'/root',true,result.image===whole && same(receiver.image(whole),f.store.image(whole)));
      const lines=receiver.image(whole).view.messages.map(k=>content(receiver.json<RecordValue>(k)));
      check(parent+'/ancestry',parent==='4'?engine:active,lines);
      metrics[parent+'/transferredObjects']=delta.transferredObjects;
      metrics[parent+'/reachableObjects']=delta.reachableObjects;
    }
  }},
  {id:'IR-018',title:'Text sharing excludes private turns from the entire graph',async run(f,check){
    const {deriveWithReview,saveSettings}=f.api;
    const hidden='omitted-turn-fixture', visible='selected-turn-fixture';
    const id=f.source('pi',piRows([hidden,'Private answer.',visible,'Shared answer.']));
    const shared=await deriveWithReview(f.store,id,{...saveSettings({share:true,turns:'2',skills:'none'}),ref:'shared'});
    const graph=[...f.store.reachable(shared.image)];
    check('share/source-has-marker',true,[...f.store.reachable(id)].some(k=>f.store.get(k).includes(hidden)));
    check('share/no-ancestor',false,graph.includes(id));
    check('share/no-marker',false,graph.some(k=>f.store.get(k).includes(hidden)));
    check('share/selected',[visible,'Shared answer.'],f.view(shared.image).map(content));
  }},
  {id:'IR-019',title:'Large tool result fidelity and marginal bundle size',async run(f,check,metrics){
    const {createBundle}=f.api;
    for(const size of [64,1024*1024]){
      const data='x'.repeat(size);
      const id=f.source('codex',tools(command(data)));
      const file=f.path('size')+'.capsule';
      await createBundle(f.store,id,file);
      metrics[size+'/bundleBytes']=statSync(file).size;
      const image=f.store.image(id);
      metrics[size+'/nativeBytes']=image.native.reduce((n,k)=>n+f.store.get(k).length,0);
      metrics[size+'/messageBytes']=image.view.messages.reduce((n,k)=>n+f.store.get(k).length,0);
      const pi=f.receive(id,'pi');
      check(size+'/exact',true,pi.surface.results.length===1 && pi.surface.results[0].text===data);
    }
    metrics.marginalBundleBytes=metrics['1048576/bundleBytes']-metrics['64/bundleBytes'];
  }},
];

export const cases=[...toolCases,...transcriptCases,...storageCases].sort((a,b)=>a.id.localeCompare(b.id));
