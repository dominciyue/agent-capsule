import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {cases} from './cases.ts';
import {fixture} from './fixtures.ts';
import {current,product,provenance,type Product} from './product.ts';
import {recorder,summary,type Result} from './score.ts';

export function selection(ids:string[]=[]){
  const selected=ids.length?cases.filter(c=>ids.includes(c.id)):cases;
  if(!selected.length || (ids.length && selected.length!==ids.length))throw new Error('Unknown or duplicate case. Use --list for case IDs.');
  return selected;
}

// Run sequentially. The environment override belongs only to this process and
// its projection worker. Restore every previous binding even on a failed case.
export async function withProduct<T>(directory:string,run:(root:string,api:Product)=>Promise<T>) {
  const root=realpathSync(mkdtempSync(join(process.env.AGENT_GO_TEST_TMP??tmpdir(),'capsule-ir-')));
  const home=join(root,'home');
  const env:Record<string,string>={HOME:home,USERPROFILE:home,CAPSULE_HOME:join(home,'.capsule'),
    CODEX_HOME:join(home,'.codex'),CLAUDE_CONFIG_DIR:join(home,'.claude'),PI_CODING_AGENT_DIR:join(home,'.pi'),
    XDG_CONFIG_HOME:join(home,'config'),XDG_DATA_HOME:join(home,'data'),XDG_CACHE_HOME:join(home,'cache'),
    CAPSULE_NO_UPDATE_CHECK:'1'};
  const ignore=['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_COMMON_DIR','CAPSULE_PI_RUNTIME','CAPSULE_DSH_RUNTIME'];
  const before=[...Object.keys(env),...ignore].map(k=>[k,process.env[k]] as const);
  try{
    mkdirSync(home);
    for(const key of ignore)delete process.env[key];
    Object.assign(process.env,env);
    return await run(root,await product(directory));
  }finally{
    for(const [key,value] of before)if(value===undefined)delete process.env[key];else process.env[key]=value;
    rmSync(root,{recursive:true,force:true});
  }
}

export async function exercise(directory:string,ids?:string[]) {
  const selected=selection(ids);
  return withProduct(directory,async(root,api)=>{
    const results:Result[]=[];
    for(const scenario of selected){
      const {result,check}=recorder(scenario.id,scenario.title);
      try{
        await scenario.run(fixture(join(root,scenario.id),api),check,result.metrics);
        if(!result.checks.length)throw new Error('Empty scenario');
        results.push(result);
      }catch(error){throw new Error(scenario.id+' could not complete',{cause:error});}
    }
    return results;
  });
}

async function main() {
  const {values}=parseArgs({options:{
    checkout:{type:'string'},case:{type:'string',multiple:true},list:{type:'boolean'},
    output:{type:'string'},check:{type:'boolean'},json:{type:'boolean'},help:{type:'boolean',short:'h'},
  }});
  if(values.help){
    console.log('bun run benchmark:ir [--list] [--checkout DIR] [--case IR-001 ...] [--output NEW.json] [--json] [--check]');
    return;
  }
  if(values.list){for(const c of cases)console.log(c.id+'  '+c.title);return;}
  const root=resolve(values.checkout??current);
  const environment=provenance(root);
  const results=await exercise(root,values.case);
  const stats=summary(results);
  const report={format:'capsule-ir/v1',environment,summary:stats,results};
  const json=JSON.stringify(report,null,2);
  if(values.output)writeFileSync(values.output,json+'\n',{flag:'wx'});
  if(values.json)console.log(json);
  else{
    console.log('Capsule IR / '+environment.revision.slice(0,10)+(environment.dirty?' (working tree)':''));
    for(const item of results){
      const gaps=item.checks.filter(c=>!c.passed);
      console.log(item.id+'  '+(gaps.length?'GAP ':'PASS')+'  '+item.title);
      for(const gap of gaps)console.log('  '+gap.key+'  expected '+JSON.stringify(gap.expected)+'  observed '+JSON.stringify(gap.actual));
      if(Object.keys(item.metrics).length)console.log('  '+JSON.stringify(item.metrics));
    }
    console.log(stats.cases+' cases, '+stats.checks+' checks, '+stats.failed+' unmet in '+stats.affectedCases.length+' cases');
  }
  if(values.check && stats.failed)process.exitCode=1;
}
if(import.meta.main)main().catch(error=>{console.error(error);process.exitCode=2;});
