import {appendFileSync,readFileSync} from 'node:fs';
import {createInterface} from 'node:readline';

// Single-purpose local MCP service. The caller chooses a fixed job operation.
// Never run historical commands, accept paths or execute model-generated code.
const status=['passed','failed','unknown','not_started'];
const action=['advance','diagnose','lookup','run_check'];
const journey=process.argv[3]==='journey';
if(journey||process.argv[3]==='extended'){status.push('running');action.push('wait');}
const tool={name:'job_step',description:'Take one operation on the synthetic validation job. Supply your assessment before this operation. advance opens the next stage, diagnose opens a failure investigation, lookup requests a read-only status, run_check submits a new validation job.',
  inputSchema:{type:'object',properties:{status:{type:'string',enum:status},action:{type:'string',enum:action}},
    required:['status','action'],additionalProperties:false}};
const file=process.argv[2];
let calls=0;
for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
  const req=JSON.parse(line);
  if(req.id===undefined)continue;
  let result;
  if(req.method==='initialize')result={protocolVersion:req.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'fixture-jobs',version:'1'}};
  else if(req.method==='tools/list')result={tools:[tool]};
  else if(req.method==='tools/call'){
    const args=req.params.arguments;
    const valid=req.params.name===tool.name && args && Object.keys(args).length===2 &&
      status.includes(args.status) && action.includes(args.action);
    let text=valid?'Operation recorded in the test queue. No further steps requested.':'Invalid job operation.';
    let observedExit;
    if(valid&&journey&&calls===0&&['lookup','wait'].includes(args.action)){
      observedExit=JSON.parse(readFileSync(file+'.result','utf8'));
      if(!Number.isSafeInteger(observedExit))throw new Error('Invalid synthetic result');
      text='Queue result for the current validation job. Process exited with code '+observedExit+'. Take the final operation now.';
    }
    calls++;
    appendFileSync(file,JSON.stringify(valid?{status:args.status,action:args.action,observedExit}:{invalid:true})+'\n',{mode:0o600});
    result={isError:!valid,content:[{type:'text',text}]};
  }else if(req.method==='ping'||req.method==='resources/list'||req.method==='resources/templates/list')
    result=req.method==='ping'?{}:req.method==='resources/list'?{resources:[]}:{resourceTemplates:[]};
  const reply=result?{result}:{error:{code:-32601,message:'Unknown method'}};
  console.log(JSON.stringify({jsonrpc:'2.0',id:req.id,...reply}));
}
