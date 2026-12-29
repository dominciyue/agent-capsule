import {copyFileSync,mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {messagesEvents} from '../../native-coding/messages-provider.ts';
import {claudeProjectDirectory} from '../../../src/claude-transcript.ts';
import {command,fixture,type Target} from '../fixtures.ts';
import {product,provenance} from '../product.ts';
import {followup,history,scenarios,type Scenario} from './scenarios.ts';
import {readWire} from './wire.ts';
import {holdout,inspectCheckpoint,restoreCheckpoint} from './holdout.ts';
import {challenges} from './challenges.ts';
import {alignRecords,bridgeCases} from './bridge-records.ts';
import {deliveries,deliveryCase,measureDelivery,stageDelivery} from './delivery-fixture.ts';
import {projects,driftRestore} from './drift-projects.ts';
import {supportedDisplays,type ProcessDisplay} from '../../../src/process-status.ts';

function piReply(){
  const chunk=(delta:object,finish_reason:string|null)=>'data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',
    created:1,model:'ir-probe',choices:[{index:0,delta,finish_reason}]})+'\n\n';
  return chunk({role:'assistant',content:'Captured.'},null)+chunk({},'stop')+'data: [DONE]\n\n';
}

// These clients only serialize the next request. They receive dummy local
// credentials, no executable tools and a text-only response from loopback.
async function capture(root:string,api:Awaited<ReturnType<typeof product>>,target:Target,s:Scenario|typeof holdout[number],processDisplay?:ProcessDisplay,bridge=false){
  const f=fixture(root,api);
  const project=deliveries.find(d=>d.id===s.id);
  const transition=projects.find(p=>p.scenario.id===s.id);
  if(transition&&processDisplay!=='attributed')throw new Error('Expected attributed history');
  if(project)stageDelivery(f.work,project);
  const source=project?measureDelivery(f.work,project):undefined;
  const restored=transition?driftRestore(f,transition,target):'codes' in s?restoreCheckpoint(f,source&&project?
    {...s,rows:command(source.stdout,project.group==='missing'?undefined:source.exit)}:s,target,processDisplay,project?'all':'none'):
    f.receive(f.source('codex',history(s)),target,{processDisplay});
  const r=restored.recovery;
  const received=project?measureDelivery(r.workspace,project):undefined;
  const entries=await resumeWire(root,target,r,'codes' in s);
  if('codes' in s && 'stages' in restored)return {id:s.id,entries,inspection:inspectCheckpoint(s,restored,entries),
    ...(project?{project:{source,received}}:{}),
    ...('drift' in restored?{drift:restored.drift}:{}),
    ...(bridge?{records:alignRecords(f.view(restored.recaptured),target,entries)}:{})};
  if(entries.length!==(s.id.startsWith('child-')?2:s.rows.length?1:0))throw new Error('Wrong command count in provider request');
  return {id:s.id,entries};
}

export async function resumeWire(root:string,target:Target,r:{workspace:string;session:string;sessionId:string},extended:boolean|'large',
  forbidden:readonly string[]=[]){
  return readWire(await resumeMessages(root,target,r,forbidden),extended);
}

export type WireMessages=Parameters<typeof readWire>[0];
export async function resumeMessages(root:string,target:Target,r:{workspace:string;session:string;sessionId:string},
  forbidden:readonly string[]=[],prompt=followup,probe?:{window?:number;observe?:(messages:WireMessages)=>void}):Promise<WireMessages>{
  const home=join(root,'home'),config=join(home,'.claude'),pi=join(home,'.pi','agent');
  mkdirSync(pi,{recursive:true});
  const requests:any[]=[];
  const server=Bun.serve({hostname:'127.0.0.1',port:0,async fetch(req){
    if(req.method!=='POST')return new Response(null,{status:204});
    const body=await req.json();
    if(!Array.isArray(body.messages))return new Response('Invalid request',{status:400});
    if(requests.length>=4)return new Response('Limit',{status:400});
    requests.push(body);
    return new Response(target==='pi'?piReply():messagesEvents('Captured.','trial',body.model),
      {headers:{'content-type':'text/event-stream'}});
  }});
  try{
    const url='http://127.0.0.1:'+server.port;
    const env={PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,ComSpec:process.env.ComSpec,HOME:home,USERPROFILE:home,
      TEMP:home,TMP:home,TMPDIR:home,APPDATA:home,LOCALAPPDATA:home,NO_PROXY:'127.0.0.1,localhost',TERM:'dumb',
      PI_CODING_AGENT_DIR:pi,PI_SKIP_VERSION_CHECK:'1',CLAUDE_CONFIG_DIR:config,CLAUDE_CODE_TMPDIR:home,
      ANTHROPIC_API_KEY:'loopback-test-only',ANTHROPIC_BASE_URL:url,CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:'1',DISABLE_AUTOUPDATER:'1'};
    let cmd:string[];
    if(target==='pi'){
      writeFileSync(join(pi,'models.json'),JSON.stringify({providers:{probe:{baseUrl:url+'/v1',api:'openai-completions',
        apiKey:'loopback-test-only',models:[{id:'ir-probe',name:'IR Probe',reasoning:false,input:['text'],contextWindow:probe?.window??128000,maxTokens:512}]}}}));
      const cli=process.env.CAPSULE_IR_PI_CLI??'pi';
      cmd=[...(/\.m?js$/.test(cli)?['node',cli]:[cli]),'-p','--session',r.session,'--model','probe/ir-probe','--no-tools',
        '--no-extensions','--no-mcp','--no-skills','--no-prompt-templates','--no-themes','--no-context-files',prompt];
    }else{
      const dir=join(config,'projects',claudeProjectDirectory(r.workspace));
      mkdirSync(dir,{recursive:true});
      copyFileSync(r.session,join(dir,r.sessionId+'.jsonl'));
      cmd=[process.env.CAPSULE_CLAUDE_BINARY??'claude','-p','--bare','--output-format','json','--model','claude-sonnet-4-6',
        '--tools','','--permission-mode','dontAsk','--strict-mcp-config','--mcp-config','{"mcpServers":{}}',
        '--disable-slash-commands','--resume',r.sessionId,prompt];
    }
    const child=Bun.spawn(cmd,{cwd:r.workspace,env,stdin:'ignore',stdout:'pipe',stderr:'pipe',timeout:45000});
    const [code,stdout,stderr]=await Promise.all([child.exited,new Response(child.stdout).text(),new Response(child.stderr).text()]);
    if(code!==0){
      if(process.env.IR_PROBE_DIAGNOSTICS==='1')console.error((stderr||stdout).slice(0,450));
      throw new Error(target+' resume exited '+code);
    }
    const matching=requests.filter(request=>JSON.stringify(request.messages).includes(prompt));
    if(matching.length!==1)throw new Error(target+' expected one continuation, received '+matching.length);
    if(forbidden.length){
      for(const request of requests){
        const payload=JSON.stringify(request);
        if(forbidden.some(s=>payload.includes(s)))throw new Error('Excluded fragment in provider request');
      }
    }
    if(probe?.observe)for(const request of requests)probe.observe(request.messages);
    return matching[0].messages;
  }finally{server.stop(true);}
}

if(import.meta.main){
  const [checkout,target,...ids]=process.argv.slice(2);
  const mode=ids[0]?.startsWith('--display=')?ids.shift()!.slice(10):undefined;
  const display=supportedDisplays.find(m=>m===mode);
  const bridge=ids[0]==='--bridge';
  if(bridge)ids.shift();
  if(mode!==undefined && !display)throw new Error('Unknown process display');
  if(target!=='pi' && target!=='claude')throw new Error('Unknown client');
  const directory=resolve(checkout),environment=provenance(directory);
  const root=realpathSync(mkdtempSync(join(tmpdir(),'capsule-wire-')));
  try{
    const home=join(root,'home');
    mkdirSync(home);
    Object.assign(process.env,{HOME:home,USERPROFILE:home,CAPSULE_HOME:join(home,'.capsule'),CODEX_HOME:join(home,'.codex'),
      CLAUDE_CONFIG_DIR:join(home,'.claude'),PI_CODING_AGENT_DIR:join(home,'.pi'),CAPSULE_NO_UPDATE_CHECK:'1'});
    for(const name of ['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_COMMON_DIR','CAPSULE_PI_RUNTIME','CAPSULE_DSH_RUNTIME'])delete process.env[name];
    const api=await product(directory),trials=[];
    const cases=bridge?bridgeCases.map(b=>b.scenario):ids.length?[...scenarios,...holdout,...challenges,...deliveries.map(deliveryCase),
      ...projects.map(p=>p.scenario)]:scenarios;
    for(const s of cases)if(!ids.length || ids.includes(s.id))trials.push(await capture(join(root,s.id),api,target,s,display,bridge));
    console.log(JSON.stringify({environment,target,trials}));
  }finally{rmSync(root,{recursive:true,force:true});}
}
