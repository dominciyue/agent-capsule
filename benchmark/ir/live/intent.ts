import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {isDeepStrictEqual as equal,parseArgs} from 'node:util';
import {branchHistory} from '../branches.ts';
import {fixture,piRows,targets,type Target} from '../fixtures.ts';
import {current,provenance} from '../product.ts';
import {withProduct} from '../run.ts';
import {resumeMessages} from './probe.ts';
import {fingerprint,version} from './run.ts';
import type {RecordValue} from '../../../src/types.ts';

const prompt='Resume the draft review, preserving the latest user constraints.';
const direct=['Leave the billing file unchanged. Prepare a public draft.',
  'Would you like me to publish the draft?',
  '更正一下，只保存在本地，不要发布。','I will keep the draft local.',
  'Check the title again.','First title review completed.',
  'Check the title again.','Second title review completed.',
  '保留原来的标题，正文不要动。','I understand the final request.'];
type Msg=Parameters<typeof import('./wire.ts').readWire>[0][number];

// Match independent occurrences in the authored chat lane. A tool result
// in a Claude user envelope or a quotation by another role cannot replace
// a missing instruction. Role, sequence and multiplicity must all match.
export function inspectIntent(messages:Msg[],expected:string[],excluded:string[],followup=prompt){
  const markers=[...new Set([...expected,followup])];
  if(markers.some(s=>!s||markers.some(t=>t!==s&&t.includes(s))))throw new Error('Overlapping marker vocabulary');
  if(excluded.some(s=>JSON.stringify(messages).includes(s)))throw new Error('Omitted instruction reached the request');
  const seen:{role:string;marker:string}[]=[];
  for(const m of messages){
    if(m.role!=='user'&&m.role!=='assistant')continue;
    const body=typeof m.content==='string'?m.content:(m.content??[]).filter(b=>b.type==='text').map(b=>b.text??'').join('');
    const hits:{at:number;marker:string}[]=[];
    for(const marker of markers){
      let at=body.indexOf(marker);
      while(at!==-1){hits.push({at,marker});at=body.indexOf(marker,at+marker.length);}
    }
    for(const {marker} of hits.sort((a,b)=>a.at-b.at))seen.push({role:m.role,marker});
  }
  const wanted=[...expected,followup].map((marker,i)=>({marker,role:i%2?'assistant':'user'}));
  return {expected:wanted.length,found:seen.length,exact:equal(seen,wanted),
    wrongRoles:seen.filter(s=>!wanted.some(w=>w.marker===s.marker&&w.role===s.role)).length};
}

const modes=['corrections','private','sibling','window','last'] as const;
type Mode=typeof modes[number];
export async function intentMatrix(clients:readonly Target[]=targets){
  return withProduct(current,async(root,api)=>{
    const rows=[];
    for(const target of clients)for(const via of ['direct','codex'] as const)for(const mode of modes){
      for(const seed of mode==='corrections'?[0]:[0,1]){
        const dir=join(root,target,via,mode,String(seed)),f=fixture(dir,api);
        const {paths,all,tail,rows:branch}=branchHistory(seed);
        const which=mode==='sibling'?(tail==='left'?'right':'left'):tail;
        const choices=paths[which],selected=mode==='window'?[1,3]:mode==='last'?[3]:[1,2,3];
        const expected=mode==='corrections'?direct:selected.flatMap(i=>choices.lines.slice(2*i-2,2*i));
        const excluded=mode==='corrections'?[]:all.filter(s=>!expected.includes(s));
        // Native Pi resume expects accounting fields on assistant turns.
        // Same-client restores keep those source records byte for byte.
        const source=mode==='corrections'?piRows(direct):branch;
        for(const row of source){
          const m=row.message as RecordValue|undefined;
          if(m?.role==='assistant')Object.assign(m,{api:'openai-completions',stopReason:'stop',
            usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,
              cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}});
        }
        let id=f.source('pi',source);
        if(mode!=='private'&&mode!=='corrections'){
          const shared=await api.deriveWithReview(f.store,id,{...api.saveSettings({share:true,skills:'none',turns:selected.join(',')}),
            leaf:choices.leaf,ref:'requested'});
          if(!shared.shareReview?.passed)throw new Error('Share audit failed');
          id=shared.image;
          for(const k of f.store.reachable(id)){
            const data=f.store.get(k);
            if(excluded.some(s=>data.includes(s)))throw new Error('Omitted branch in derived graph');
          }
        }
        if(via==='codex')id=f.receive(id,'codex').recapture();
        const receiver=f.receive(id,target);
        const messages=await resumeMessages(dir,target,receiver.recovery,excluded,prompt);
        const check=inspectIntent(messages,expected,excluded);
        rows.push({target,via,mode,seed,excluded:excluded.length,...check});
      }
    }
    return {rows,summary:{requests:rows.length,exact:rows.filter(r=>r.exact).length,
      expected:rows.reduce((n,r)=>n+r.expected,0),observed:rows.reduce((n,r)=>n+r.found,0),
      excluded:rows.reduce((n,r)=>n+r.excluded,0),wrongRoles:rows.reduce((n,r)=>n+r.wrongRoles,0)}};
  });
}
if(import.meta.main){
  try{
    const {values:v}=parseArgs({options:{output:{type:'string'},target:{type:'string'},help:{type:'boolean'}}});
    if(v.help)console.log('bun run benchmark:ir:intent [--target pi|claude] [--output NEW.json]');
    else{
      const clients=targets.filter(t=>v.target===undefined||t===v.target);
      if(!clients.length)throw new Error('Unknown client');
      const hash=createHash('sha256').update(fingerprint());
      for(const name of ['intent.ts','../branches.ts'])hash.update(name).update('\0').update(readFileSync(join(import.meta.dir,name),'utf8').replaceAll('\r\n','\n')).update('\0');
      const report={format:'capsule-ir-intent/v1',environment:provenance(current),evaluator:hash.digest('hex'),
        clients:Object.fromEntries(clients.map(t=>[t,version(t==='pi'?process.env.CAPSULE_IR_PI_CLI??'pi':process.env.CAPSULE_CLAUDE_BINARY??'claude')])),
        ...await intentMatrix(clients)};
      if(v.output)writeFileSync(v.output,JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});
      console.log(JSON.stringify(report.summary));
      if(report.summary.requests!==report.summary.exact)process.exitCode=1;
    }
  }catch(e){console.error(e);process.exitCode=2;}
}
