import {isDeepStrictEqual as equal,parseArgs} from 'node:util';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import type {RecordValue} from '../../src/types.ts';
import {content,fixture,stamp,text,type Fixture} from './fixtures.ts';
import {dialogue} from './score.ts';
import {current,provenance} from './product.ts';
import {withProduct} from './run.ts';

const routes=['pi','claude','codex'] as const;
const variants=['left','right'] as const;
const windows=[undefined,'1','2','3','1,3'] as const;
type Branch=typeof variants[number];

// Both siblings edit the same original request. Use distinct occurrence
// markers, including the assistant replies, so position-only checks cannot
// silently accept the wrong branch or the superseded version.
export function branchHistory(seed:number){
  const rows:RecordValue[]=[],all:string[]=[];
  let index=0;
  const marker=(label:string)=>{const id='Trace '+seed+' '+label+' end.';all.push(id);return id;};
  const add=(parentId:string|null,row:RecordValue)=>{
    const id='r'+(++index);
    rows.push({id,parentId,timestamp:stamp,...row});
    return id;
  };
  const say=(parent:string|null,role:string,line:string)=>add(parent,{type:'message',
    message:{role,timestamp:index,content:[text(line)],...(role==='assistant'?{provider:'fixture',model:'fixture'}:{})}});
  const edit=(parent:string,targetId:string,line:string|null)=>add(parent,{type:'context_edit',targetId,
    replacement:line===null?null:{content:line}});
  const initial=say(null,'user',marker('original'));
  const shared=marker('received'),fork=say(initial,'assistant',shared);
  function sibling(which:Branch){
    const final=marker(which==='left'?'keep local changes':'use only the archived files');
    let p=edit(fork,initial,marker(which+' obsolete'));
    p=edit(p,initial,final);
    const question=marker(which+' review'),answer=marker(which+' reviewed');
    p=say(p,'user',question);p=say(p,'assistant',answer);
    const u=say(p,'user',marker(which+' deleted question')),a=say(u,'assistant',marker(which+' deleted answer'));
    p=edit(edit(a,u,null),a,null);
    const last=marker(which+' do not publish'),reply=marker(which+' acknowledged');
    const leaf=say(say(p,'user',last),'assistant',reply);
    return {leaf,lines:[final,shared,question,answer,last,reply]};
  }
  const order=seed%2?[...variants].reverse():variants;
  const paths={} as Record<Branch,ReturnType<typeof sibling>>;
  for(const which of order)paths[which]=sibling(which);
  return {rows,all,paths,tail:order[1]};
}

export async function checkBranches(f:Fixture,seed:number){
  const {api,store}=f,{rows,paths,all,tail}=branchHistory(seed);
  const source=f.source('pi',rows);
  const graph=[...store.reachable(source)];
  const native=Buffer.concat(store.image(source).native.map(id=>store.get(id)));
  if(!all.every(label=>native.includes(label))||!equal(f.view(source).map(content),paths[tail].lines))
    throw new Error('Missing original archive evidence or incorrect default branch');
  const results=[];
  for(const variant of variants)for(const turns of windows){
    const {leaf,lines}=paths[variant],selected=turns?turns.split(',').map(Number):[1,2,3];
    const expected=selected.flatMap(i=>lines.slice(2*i-2,2*i));
    const omitted=all.filter(label=>!expected.includes(label));
    const options={...api.saveSettings({share:true,turns,skills:'none'}),leaf,ref:'outgoing'};
    const shared=await api.deriveWithReview(store,source,options);
    const reachable=[...store.reachable(shared.image)];
    if(!shared.shareReview?.passed||reachable.includes(source)||store.image(shared.image).parent||
      !equal(f.view(shared.image).map(content),expected))throw new Error('Selection or audit failed for '+variant+'/'+turns);
    const bytes=Buffer.concat(reachable.map(id=>store.get(id)));
    if(omitted.some(label=>bytes.includes(label))||expected.some(label=>!bytes.includes(label)))
      throw new Error('Unexpected content in selected object graph');
    const bundle=f.path('outgoing')+'.capsule';
    await api.createBundle(store,shared.image,bundle,undefined,{public:true});
    const transport=readFileSync(bundle),recipient=fixture(f.path('receiver'),api),dest=recipient.store;
    if(omitted.some(label=>transport.includes(label)))throw new Error('Excluded text in exported bundle');
    const root=(await api.unbundle(dest,bundle)).image;
    if(root!==shared.image||!equal([...dest.reachable(root)].sort(),reachable.sort()))throw new Error('Imported graph mismatch');
    const transcript=expected.map((s,i)=>[i%2?'assistant':'user',s]);
    let id=root;
    for(const target of routes){
      const next=recipient.receive(id,target);
      if(!equal(dialogue(next.surface),transcript)||omitted.some(label=>JSON.stringify(next.rows).includes(label)))
        throw new Error('Unexpected '+target+' dialogue after selected export');
      id=next.recapture();
      if([...dest.reachable(id)].some(k=>{const bytes=dest.get(k);return omitted.some(label=>bytes.includes(label));}))
        throw new Error('Excluded content returned after '+target+' recapture');
    }
    results.push({seed,variant,turns:turns??'answered',selected:selected.length,omitted:omitted.length,objects:reachable.length,
      bytes:transport.length,hops:routes.length});
  }
  const ref=store.readRef('outgoing');
  let refused=0;
  for(const choice of [{leaf:'missing'},{leaf:paths.left.leaf,turns:'4'}]){
    try{
      await api.deriveWithReview(store,source,{...api.saveSettings({share:true,skills:'none',turns:choice.turns}),
        ref:'outgoing',leaf:choice.leaf});
    }catch{refused++;}
    if(ref!==store.readRef('outgoing'))throw new Error('Rejected selection replaced the approved export');
  }
  if(refused!==2||!equal([...store.reachable(source)].sort(),graph.sort()))throw new Error('Invalid selection or altered source');
  return results;
}

export async function branches(){
  return withProduct(current,async(root,api)=>{
    const rows=[];
    for(const seed of [0,1])rows.push(...await checkBranches(fixture(join(root,String(seed)),api),seed));
    return {rows,summary:{exports:rows.length,hops:rows.reduce((n,r)=>n+r.hops,0),rejected:4,
      excludedOccurrences:rows.reduce((n,r)=>n+r.omitted,0)}};
  });
}
if(import.meta.main){
  try{
    const {values:v}=parseArgs({options:{output:{type:'string'},help:{type:'boolean'}}});
    if(v.help)console.log('bun run benchmark:ir:branches [--output NEW.json]');
    else{
      const evaluator=createHash('sha256').update(readFileSync(import.meta.path,'utf8').replaceAll('\r\n','\n')).digest('hex');
      const report={format:'capsule-ir-branches/v1',environment:provenance(current),evaluator,...await branches()};
      if(v.output)writeFileSync(v.output,JSON.stringify(report,null,2)+'\n',{flag:'wx',mode:0o600});
      console.log(JSON.stringify(report.summary));
    }
  }catch(error){console.error(error);process.exitCode=2;}
}
