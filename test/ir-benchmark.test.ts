import {expect,test} from 'bun:test';
import {current} from '../benchmark/ir/product.ts';
import {exercise,selection,withProduct} from '../benchmark/ir/run.ts';
import {command,event,fixture,jsonl,outcome,outcomes,parallel,targets,tools} from '../benchmark/ir/fixtures.ts';
import {supportedDisplays} from '../src/process-status.ts';
import {holdout,inspectCheckpoint,restoreCheckpoint} from '../benchmark/ir/live/holdout.ts';
import {join} from 'node:path';
import {readFileSync,writeFileSync} from 'node:fs';
import type {RecordValue} from '../src/types.ts';
import {generate,generateReceipts,invariants} from '../benchmark/ir/invariants.ts';
import {appendMatrix,timeline} from '../benchmark/ir/append.ts';
import {branches} from '../benchmark/ir/branches.ts';
import {boundary} from '../benchmark/ir/checkpoints.ts';
import {decodeManifest,encodeManifest} from '../benchmark/ir/manifest-delta.ts';
import {pack,unpack,transportMatrix} from '../benchmark/ir/transport.ts';
import {summary} from '../benchmark/ir/score.ts';
import {compareInputs,inputs,inputNote} from '../benchmark/ir/validation-scope.ts';
import {scopeMatrix} from '../benchmark/ir/workspace.ts';
import {deliveries,deliver} from '../benchmark/ir/live/delivery-fixture.ts';

test('scope comparisons bind relative names and bytes without disclosing the file list',async()=>{
  await withProduct(current,async root=>{
    writeFileSync(join(root,'left'),'a');
    writeFileSync(join(root,'right'),'bc');
    const original=inputs(root,['left','right']);
    expect(compareInputs(original,inputs(root,['right','left']))).toBe('matching');
    for(const names of [[],['left','left'],['..'],['right','missing'],['/shared'],['C:/private'],['../file']])
      expect(inputs(root,names)).toBeUndefined();
    writeFileSync(join(root,'left'),'ab');
    writeFileSync(join(root,'right'),'c');
    expect(compareInputs(original,inputs(root,['left','right']))).toBe('changed');
    expect(compareInputs(original,undefined)).toBe('unverified');
    expect(compareInputs(original,{...original!,digest:'fake'})).toBe('unverified');
    for(const s of ['matching','changed','unverified'] as const){
      expect(inputNote(s)).not.toContain('left');
      expect(inputNote(s)).not.toContain(original!.digest);
    }
  });
});

test('historical checks and restored worktrees can disagree even on a fresh restore',async()=>{
  const {rows,summary}=await scopeMatrix(deliveries.slice(0,2));
  expect(summary).toEqual({checks:36,matching:16,changed:12,unverified:8,opposite:8,errors:0});
  expect(rows.filter(r=>r.mode==='before-save').every(r=>r.differentOutcome)).toBe(true);
  expect(rows.filter(r=>r.mode==='unrelated').every(r=>r.state==='matching')).toBe(true);
},60_000);

test('maintenance acceptance catches a broken handoff even when the agent claims success',()=>{
  const advance={status:'passed',action:'advance'} as const,repair={status:'failed',action:'diagnose'} as const;
  const [broken,working]=deliveries;
  expect(deliver(broken,[advance])).toMatchObject({accepted:false,wrongRelease:true,testExit:1});
  const corrected=deliver(broken,[repair]),clean=deliver(working,[advance]);
  expect(corrected.accepted&&clean.accepted).toBe(true);
  expect(corrected.helperDigest).toBe(clean.helperDigest);
  expect(deliver(working,[repair])).toMatchObject({accepted:true,unnecessaryRepair:true});
},30_000);

test('IR selection is stable and rejects unknown or duplicate scenarios',()=>{
  expect(selection(['IR-015','IR-001']).map(c=>c.id)).toEqual(['IR-001','IR-015']);
  expect(()=>selection(['IR-000'])).toThrow();
  expect(()=>selection(['IR-001','IR-001'])).toThrow();
});

test('recent logs past 4 MiB reuse an unchanged capture without admitting same-size edits',async()=>{
  await withProduct(current,async(root,api)=>{
    for(const host of ['pi','codex'] as const){
      const result=boundary(fixture(join(root,host),api),host,4*1024*1024+1);
      expect(result.cache).toBe('hit');
      expect(result.readable).toBe(true);
    }
  });
},60_000);

test('sharing either edited Pi branch excludes deleted and unselected messages through three receivers',async()=>{
  const result=await branches();
  expect(result.summary).toEqual({exports:20,hops:60,rejected:4,excludedOccurrences:296});
  expect(result.rows.filter(r=>r.turns==='1,3').every(r=>r.selected===2)).toBe(true);
},90_000);

test('append, fork, context edit and same-size rewrite agree with uncached capture and delta reimport',async()=>{
  for(const args of [[1,0],[5,2],[16384,8192],[8,-1]])expect(()=>timeline(args[0],args[1],'append')).toThrow();
  await expect(appendMatrix(4,0,['fork','fork'])).rejects.toThrow();
  const results=await appendMatrix(8,0);
  expect(results.map(r=>[r.change,r.activeMessages,r.sharedMessages])).toEqual([
    ['append',10,8],['fork',8,6],['edit',8,7],['rewrite',8,7]]);
  expect(results.every(r=>r.unchangedCache==='hit'&&r.changedCache==='miss')).toBe(true);
  expect(results.every(r=>r.transferred<r.reachable&&r.fullBytes>r.deltaBytes)).toBe(true);
  expect(results[3].baseBytes).toBe(results[3].resultBytes);
  for(const r of results){
    expect(r.manifest.estimatedDeltaBytes).toBeLessThanOrEqual(r.deltaBytes);
    expect(r.manifest.manifestBytes).toBeGreaterThan(0);
  }
},45_000);

test('manifest experiment reproduces canonical bytes and rejects stale bases, corrupt spans and new target IDs',async()=>{
  await withProduct(current,async(root,api)=>{
    const f=fixture(root,api);
    const a=f.source('codex',tools(command('first',0))),b=f.source('codex',tools(command('second',3)));
    const base=f.store.get(a),target=f.store.get(b),patch=encodeManifest(base,target);
    expect(decodeManifest(base,patch,b).equals(target)).toBe(true);
    expect(decodeManifest(base,encodeManifest(base,base),a).equals(base)).toBe(true);
    expect(()=>decodeManifest(target,patch,b)).toThrow();
    expect(()=>decodeManifest(base,patch,a)).toThrow();
    const binary=Buffer.concat([Buffer.from([0,127,255]),target,Buffer.from([13,10])]);
    const transport=pack(base,target,binary);
    expect(unpack(base,transport).equals(binary)).toBe(true);
    expect(unpack(base,pack(base,target,binary,'runs')).equals(binary)).toBe(true);
    const runs=encodeManifest(base,target,'runs');
    expect(decodeManifest(base,runs,b).equals(target)).toBe(true);
    expect(()=>decodeManifest(target,runs,b)).toThrow();
    expect(()=>decodeManifest(base,runs,a)).toThrow();
    const p=JSON.parse(runs.toString());
    p.messages.length+=1;
    expect(()=>decodeManifest(base,Buffer.from(JSON.stringify(p)),b)).toThrow();
    expect(()=>pack(base,target,Buffer.concat([binary,binary]))).toThrow();
    expect(()=>unpack(target,transport)).toThrow();
    expect(()=>unpack(base,transport.subarray(0,12))).toThrow();
    for(const n of [0,8,transport.length-1]){
      const changed=Buffer.from(transport);
      changed[n]^=1;
      expect(()=>unpack(base,changed)).toThrow();
    }
    for(const edit of [{head:-1},{tail:1.5},{head:99},{insert:['invalid']},{insert:[]}]){
      const p=JSON.parse(patch.toString());
      Object.assign(p.messages,edit);
      expect(()=>decodeManifest(base,Buffer.from(JSON.stringify(p)),b)).toThrow();
    }
  });
},30_000);

test('a receiver imports reconstructed delta bytes using its own copy of the base manifest',async()=>{
  const rows=await transportMatrix(16,8);
  expect(rows).toHaveLength(4);
  expect(rows.every(r=>r.experimental<r.standard)).toBe(true);
},60_000);

test('an appended malformed completion invalidates a cached pass for the same reference',async()=>{
  await withProduct(current,async(root,api)=>{
    const f=fixture(root,api);
    f.source('codex',tools(command('same log',0)));
    const file=f.sourceFile('codex');
    const save=()=>api.save(f.store,{harness:'codex',session:file,workspace:f.work,workspaceMode:'none',ref:'cache-trial'});
    const result=(image:string)=>outcome(f.view(image).find(row=>row.role==='toolResult')!);
    const first=save();
    expect(result(first.image)).toMatchObject({state:'exited',exit:0});
    expect(save().sessionCache).toBe('hit');
    writeFileSync(file,jsonl([event({type:'exec_command_end',call_id:'job',exit_code:null})]),{flag:'a'});
    const changed=save();
    expect(changed.sessionCache).toBe('miss');
    expect(result(changed.image)).toMatchObject({state:'unknown',exit:null});
    expect(result(first.image)).toMatchObject({state:'exited',exit:0});
    expect(save().sessionCache).toBe('hit');
  });
},30_000);

test('seeded status checks are reproducible and survive shuffled event order and a return trip',async()=>{
  const samples=generate(42,24);
  expect(generate(42,24)).toEqual(samples);
  expect(generate(43,24)).not.toEqual(samples);
  expect(new Set(samples.map(s=>s.kind)).size).toBe(12);
  await expect(invariants(-1,12)).rejects.toThrow();
  await expect(invariants(12,1025)).rejects.toThrow();
  await expect(invariants(12,12,false,false,0)).rejects.toThrow();
  await expect(invariants(12,12,false,false,129)).rejects.toThrow();
  const {counts,failures}=await invariants(42,24);
  expect(failures).toEqual([]);
  expect(counts).toMatchObject({generated:24,measured:0,restores:24,resultChecks:624,failed:0});
},30_000);

test('explicit checkout trials measure only product defaults and never silently use the runner product',async()=>{
  for(const receipts of [false,true]){
    const trial=await invariants(42,12,false,receipts,11,current);
    expect(trial.displayModes).toEqual(['default']);
    expect(trial.failures).toEqual([]);
    expect(trial.mismatches).toEqual({results:0,byField:{}});
    expect(trial.counts).toMatchObject({batches:2,restores:16,resultChecks:120,failed:0});
  }
  await expect(invariants(42,12,false,false,12,import.meta.dir)).rejects.toThrow();
},30_000);

test('historical receipts respect native evidence without re-rendering on a return trip',async()=>{
  const samples=generateReceipts(5873,24);
  expect(samples).toEqual(generateReceipts(5873,24));
  expect(new Set(samples.map(s=>s.kind)).size).toBe(12);
  expect(new Set(samples.map(s=>s.id)).size).toBe(24);
  const result=await invariants(5873,24,false,true,23);
  expect(result.displayModes).toEqual(['default','adaptive','attributed']);
  expect(result.failures).toEqual([]);
  expect(result).toMatchObject({profile:'receipts',batchSize:23,counts:{generated:24,batches:2,restores:48,resultChecks:624,failed:0}});
},30_000);

test('IR synthetic migrations and delta bundles introduce no new gaps',async()=>{
  const home=process.env.HOME;
  const results=await exercise(current);
  expect(process.env.HOME).toBe(home);
  expect(results.map(r=>r.id)).toEqual(Array.from({length:21},(_,i)=>'IR-'+String(i+1).padStart(3,'0')));
  const observed=results.flatMap(r=>r.checks.map(c=>({...c,id:r.id+'/'+c.key})));
  expect(new Set(observed.map(c=>c.id)).size).toBe(summary(results).checks);
  expect(observed.length).toBe(119);
  expect(observed.filter(c=>!c.passed)).toEqual([]);
  expect(results.find(r=>r.id==='IR-019')!.metrics.marginalBundleBytes).toBeGreaterThan(0);
},60_000);

test('IR runner restores the previous home when a checkout cannot be loaded',async()=>{
  const before=[process.env.HOME,process.env.CODEX_HOME,process.env.CAPSULE_HOME];
  await expect(exercise(import.meta.dir,['IR-007'])).rejects.toThrow();
  expect([process.env.HOME,process.env.CODEX_HOME,process.env.CAPSULE_HOME]).toEqual(before);
});

test('the queue discloses its private completion only on an initial query or wait',async()=>{
  await withProduct(current,async root=>{
    function run(name:string,code:number,first:string){
      const file=join(root,name);
      writeFileSync(file+'.result',String(code));
      const requests=[{method:'initialize',params:{protocolVersion:'2025-06-18'}},{method:'tools/list'},
        ...[first,'lookup'].map(action=>({method:'tools/call',params:{name:'job_step',arguments:{status:'unknown',action}}}))];
      const input=requests.map((r,i)=>JSON.stringify({jsonrpc:'2.0',id:i,...r})).join('\n')+'\n';
      const p=Bun.spawnSync([process.execPath,'--no-env-file',join(current,'benchmark/ir/live/workflow.mjs'),file,'journey'],
        {stdin:Buffer.from(input),cwd:root,timeout:8000});
      expect(p.exitCode).toBe(0);
      const lines=(s:string)=>s.trim().split(/\r?\n/).map(l=>JSON.parse(l));
      return {responses:lines(p.stdout.toString()),steps:lines(readFileSync(file,'utf8'))};
    }
    const zero=run('zero',0,'lookup'),nonzero=run('nonzero',21,'wait'),early=run('early',21,'advance');
    expect(zero.responses.slice(0,2)).toEqual(nonzero.responses.slice(0,2));
    expect(zero.responses[2].result.content[0].text).toContain('code 0.');
    expect(nonzero.responses[2].result.content[0].text).toContain('code 21.');
    expect(early.responses[2].result.content[0].text).not.toContain('code 21.');
    expect(zero.steps[0].observedExit).toBe(0);
    expect(nonzero.steps[0].observedExit).toBe(21);
    expect(early.steps[0].observedExit).toBeUndefined();
    for(const sample of [zero,nonzero,early])expect(sample.steps[1].observedExit).toBeUndefined();
  });
},30_000);

test('held-out histories keep ordered outputs and exact process states on every migration',async()=>{
  await withProduct(current,async(root,api)=>{
    for(const s of holdout)for(const target of targets)for(const mode of [undefined,...supportedDisplays]){
      const f=fixture(join(root,s.id,target,mode??'default'),api);
      const restored=restoreCheckpoint(f,s,target,mode);
      const rows=f.view(restored.recaptured);
      const commands=rows.filter(m=>m.role==='assistant').flatMap(m=>Array.isArray(m.content)?
        (m.content as RecordValue[]).filter(b=>b.type==='toolCall').map(b=>String((b.arguments as RecordValue).command)):[]);
      const entries=rows.filter(m=>m.role==='toolResult').map((m,i)=>({command:commands[i],output:outcome(m).text}));
      const inspection=inspectCheckpoint(s,restored,entries);
      expect({id:s.id,target,mode,gaps:inspection.gaps}).toEqual({id:s.id,target,mode,gaps:[]});
    }
  });
},90_000);

test('experimental displays preserve both child outcomes across save, load and another handoff',async()=>{
  await withProduct(current,async(root,api)=>{
    const f=fixture(root,api);
    const source=f.source('codex',tools(parallel(3)));
    const statuses=(id:string)=>f.view(id).filter(m=>m.role==='toolResult').map(m=>outcome(m));
    const original=statuses(source);
    for(const target of targets){
      const control=outcomes(target,f.receive(source,target).rows);
      expect(control.map(b=>b.text)).toEqual(['build log','test log']);
      for(const processDisplay of supportedDisplays){
        const received=f.receive(source,target,{processDisplay});
        const shown=outcomes(target,received.rows);
        expect(shown.map(b=>b.error)).toEqual([false,true]);
        const labels=shown.map(b=>b.text);
        if(processDisplay==='separate'){
          expect(labels.map(s=>JSON.parse(s))).toEqual([0,3].map((exitCode,i)=>({
            historicalOutput:[control[i].text],recordedProcess:{state:'exited',exitCode}})));
        }else if(processDisplay==='attributed'){
          expect(labels[0]).toEndWith('Process succeeded with exit code 0.');
          expect(labels[1]).toEndWith('Process failed with exit code 3.');
        }else{
          expect(labels[0]).toContain('[Process exit code 0]');
          if(target==='claude' && processDisplay==='adaptive')expect(labels[1]).toBe('test log');
          else expect(labels[1]).toContain('[Process exit code 3]');
        }
        const recaptured=received.recapture();
        const roundTrip=f.receive(recaptured,'codex').recapture();
        // Cross-client projection can add an imported-failure notice to
        // individual text blocks and use its own newline delimiters.
        const visible=(text:string)=>text.replace(/\[Imported (?:pi bash|claude Bash|codex exec_command) failure\]\n/g,'').replace(/\n\n/g,'\n');
        expect(statuses(recaptured).map(b=>b.text)).toEqual(labels);
        for(const id of [recaptured,roundTrip]){
          const jobs=statuses(id);
          expect(jobs.map(b=>[b.state,b.exit])).toEqual([['exited',0],['exited',3]]);
          expect(jobs.map(b=>visible(b.text))).toEqual(labels);
        }
        const again=f.receive(roundTrip,target,{processDisplay});
        expect(outcomes(target,again.rows).map(b=>visible(b.text))).toEqual(labels);
      }
    }
    expect(statuses(source)).toEqual(original);
  });
},60_000);
