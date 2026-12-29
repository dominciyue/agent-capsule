import {expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {command,content,event,fixture,message} from '../benchmark/ir/fixtures.ts';
import {outputBody,outputMatrix} from '../benchmark/ir/outputs.ts';
import {current} from '../benchmark/ir/product.ts';
import {withProduct} from '../benchmark/ir/run.ts';
import type {RecordValue} from '../src/types.ts';

const begin=(text:string)=>[event({type:'user_message',message:text}),message('user',text)];
const job=(id:string,code?:number)=>command('RAW-'+id,code).map(row=>({...row,payload:{...row.payload as RecordValue,call_id:id}}));

test('selected Codex turns keep the observed failure without retaining omitted outputs or unrelated turns',async()=>{
  await withProduct(current,async(root,api)=>{
    const f=fixture(root,api),{store}=f;
    const source=f.source('codex',[...begin('PRIVATE-QUESTION'),...job('private',0),message('assistant','PRIVATE-ANSWER'),
      ...begin('Evaluate the job'),...job('selected'),message('assistant','Done'),
      event({type:'exec_command_end',call_id:'selected',exit_code:17}),
      ...begin('PRIVATE-NEXT'),...job('later',9),message('assistant','PRIVATE-LAST')]);
    for(const chat of ['full','calls','text']){
      const options=api.saveSettings({chat,turns:'2',workspace:'none',skills:'none'});
      const id=(await api.deriveWithReview(store,source,{...options,ref:chat})).image;
      const bytes=Buffer.concat([...store.reachable(id)].map(k=>store.get(k)));
      for(const s of ['PRIVATE-','RAW-private','RAW-later'])expect(bytes.includes(s)).toBe(false);
      expect(bytes.includes('RAW-selected')).toBe(chat==='full');
      const result=f.view(id).filter(m=>m.role==='toolResult');
      expect(result.length).toBe(chat==='text'?0:1);
      if(chat==='text')continue;
      expect(result[0].isError).toBe(true);
      if(chat==='full')expect(result[0].details).toMatchObject({processStatus:{state:'exited',exitCode:17}});
      else{
        expect(content(result[0])).toBe('[omitted]');
        expect(result[0].details).toBeUndefined();
        expect(bytes.includes('capsuleProcessStatus')).toBe(false);
        expect(bytes.includes('exitCode')).toBe(false);
      }
      for(const host of ['pi','claude','codex'] as const){
        const received=f.receive(id,host);
        const native=readFileSync(received.recovery.session,'utf8');
        expect(native.includes('RAW-selected')).toBe(chat==='full');
        const [r]=f.view(received.recapture()).filter(m=>m.role==='toolResult');
        expect(r.isError).toBe(true);
        if(chat==='full')expect(r.details).toMatchObject({processStatus:{state:'exited',exitCode:17}});
        if(host==='codex'&&chat==='calls'){
          expect(r.details).toMatchObject({processStatus:{state:'unknown'}});
          expect(native.includes('capsuleOmittedError')).toBe(true);
          expect(native.includes('exitCode')).toBe(false);
        }
      }
    }
  });
},30_000);

test('an omitted error survives relay through another client without fabricating an exit',async()=>{
  await withProduct(current,async(root,api)=>{
    const f=fixture(root,api);
    const source=f.source('codex',[...begin('Check status'),...job('x',17),...job('y',0),...job('z'),message('assistant','Done')]);
    const options=api.saveSettings({chat:'calls',workspace:'none',skills:'none'});
    const id=(await api.deriveWithReview(f.store,source,{...options,ref:'reduced'})).image;
    for(const client of ['pi','claude'] as const){
      let current=id;
      for(const host of [client,'codex','pi','claude','codex'] as const){
        const receiver=f.receive(current,host);
        current=receiver.recapture();
        const jobs=f.view(current).filter(m=>m.role==='toolResult');
        expect(jobs.map(m=>m.isError)).toEqual([true,false,false]);
        expect(content(jobs[0])).toBe('[Imported codex exec_command failure]\n[omitted]');
        for(const m of jobs){
          expect(content(m)).toContain('[omitted]');
          expect(content(m)).not.toContain('RAW-');
          const status=(m.details as RecordValue|undefined)?.processStatus as RecordValue|undefined;
          expect(status?.exitCode).toBeUndefined();
          if(status)expect(status.state).toBe('unknown');
        }
      }
    }
  });
},30_000);

test('a different turn with a reused call ID cannot certify an unobserved pass',async()=>{
  await withProduct(current,async(root,api)=>{
    const f=fixture(root,api);
    const source=f.source('codex',[...begin('One'),...job('x',0),message('assistant','First'),
      ...begin('Two'),...job('x'),message('assistant','Second')]);
    const options=api.saveSettings({chat:'full',turns:'2',workspace:'none',skills:'none'});
    const id=(await api.deriveWithReview(f.store,source,{...options,ref:'selected'})).image;
    expect(f.view(id).find(m=>m.role==='toolResult')?.details).toEqual({processStatus:{state:'unknown',source:'ambiguous-native-events'}});
  });
});

test('output benchmark tests the exact serialized limit and checks the independent recipient',async()=>{
  for(const shape of ['varied','repeated'] as const)expect(Buffer.byteLength(outputBody(16351,shape,0))).toBe(16351);
  expect(()=>outputBody(-1,'varied',0)).toThrow();
  await expect(outputMatrix([128,128])).rejects.toThrow();
  const report=await outputMatrix([16350,16351],['repeated']);
  expect(report.summary).toMatchObject({images:10,receivers:30,failures:0,limitations:0});
  const [at,over]=report.rows.filter(r=>r.mode==='folded');
  expect(at).toMatchObject({encoded:16384,folded:0,raw:true});
  expect(over).toMatchObject({encoded:16385,folded:4,raw:false});
  expect(over.bytes.bundle).toBeLessThan(at.bytes.bundle);
  expect(over.checks.view.contentBytes).toBeLessThan(2048);
},45_000);
