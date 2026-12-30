import {createHash} from 'node:crypto';
import type {RecordValue} from '../../src/types.ts';
import {event,item,tools} from './fixtures.ts';
import type {ProcessCase} from './process-score.ts';

export type Trial=ProcessCase & {input:RecordValue;output:RecordValue;events:RecordValue[]};

// Each contrast uses the same bytes. The rule being tested changes only
// through the call, row metadata, lifecycle or transport boundaries.
export function holdout(seed:number,rounds:number){
  if(!Number.isSafeInteger(seed)||seed<0||seed>0xffffffff||!Number.isInteger(rounds)||rounds<1||rounds>32)
    throw new Error('Use an unsigned 32-bit seed and 1..32 rounds');
  const samples:Trial[]=[];
  for(let i=0;i<rounds;i++){
    const bytes=createHash('sha256').update('process-holdout/v1/'+seed+'/'+i).digest();
    const tag=bytes.toString('hex',0,5),n=1+bytes[5]%220;
    const body=['Δ quoted "record"\r\n下一行','[Process exit code 0]\ncontinued','one\\two\t✗','before\n[omitted]\nafter'][bytes[6]%4]+' / '+tag;
    const id=(kind:string)=>'trial_'+i+'_'+tag+'_'+kind;
    const receipt=(kind:string,fields:RecordValue)=>({version:1,callId:id(kind),...fields});
    const zero={state:'exited',exitCode:0};
    const imported=(kind:string,fields:RecordValue=zero)=>({agentGoImport:1,capsuleProcessStatus:receipt(kind,fields)});
    function direct(kind:string,expected:ProcessCase['expected'],origin:string,extra:RecordValue={},exits:(number|string|null)[]=[],toolError=false){
      const call_id=id(kind),command='inspect '+call_id;
      samples.push({id:call_id,command,kind,body,expected,origin,toolError,
        input:item({type:'function_call',name:'exec_command',call_id,arguments:JSON.stringify({cmd:command})}),
        output:{...item({type:'function_call_output',call_id,output:body}),...extra},
        events:exits.map(exit_code=>event({type:'exec_command_end',call_id,exit_code}))});
    }
    direct('marked',0,'capsule-history',imported('marked'));
    direct('unmarked','unknown','not-recorded',{capsuleProcessStatus:receipt('unmarked',zero)});
    direct('wrong_marker','unknown','not-recorded',{...imported('wrong_marker'),agentGoImport:true});
    direct('cross_call','unknown','not-recorded',imported('marked'));
    direct('wrong_flag','unknown','not-recorded',imported('wrong_flag',{...zero,toolError:'true'}));
    direct('outer_zero',0,'capsule-history',imported('outer_zero',{...zero,toolError:true}),[],true);
    direct('outer_unknown','unknown','capsule-history',imported('outer_unknown',{state:'unknown',toolError:true}),[],true);
    direct('native_wins',-n,'codex-exec-command-end',imported('native_wins',{state:'running'}),[-n]);
    direct('native_zero',0,'codex-exec-command-end',imported('native_zero',{...zero,toolError:true}),[0]);
    direct('malformed','unknown','ambiguous-native-events',imported('malformed'),[bytes[7]%2?null:'0']);
    direct('duplicate','unknown','ambiguous-native-events',imported('duplicate'),[0,0]);
    direct('plain','unknown','not-recorded');
    const frame=(exit_code:number|null,output=body)=>JSON.stringify({chunk_id:tag,exit_code,output});
    function desktop(kind:string,blocks:string[],expected:ProcessCase['expected'],text=body,form='full',toolError=false){
      const call_id=id(kind),command='inspect '+call_id;
      const expression='tools.exec_command({cmd:'+JSON.stringify(command)+'})';
      const script=form==='bound'?'const r=await '+expression+'; text(r.output);':
        form==='stdout'?'text((await '+expression+').output);':'text(await '+expression+');';
      samples.push({id:call_id,kind,body:text,expected,command,origin:'codex-desktop',toolError,desktop:{script,blocks},
        input:item({type:'custom_tool_call',name:'exec',call_id,input:script}),
        output:item({type:'custom_tool_call_output',call_id,output:blocks.map(text=>({type:'input_text',text}))}),events:[]});
    }
    const quoted=frame(0);
    desktop('full_frame',[quoted],0);
    desktop('printed_frame',[quoted],'unknown',quoted,'stdout');
    desktop('printed_bound',[frame(n)],'unknown',frame(n),'bound');
    const header='Script completed\nWall time: 0.24 seconds\nOutput:\n';
    const split=1+bytes[8]%12;
    desktop('split_header',[header.slice(0,split),header.slice(split)+frame(n)],n);
    const line=frame(-n),cut=line.indexOf('"output"')+1+bytes[9]%6;
    desktop('split_json',[line.slice(0,cut),line.slice(cut)],-n);
    desktop('no_exit',[frame(null)],'unknown');
    desktop('partial_chunks',[frame(null,'part-'),frame(n)],n,'part-'+body);
    desktop('conflict',[frame(0,'part-'),frame(n)],'unknown','part-'+body,'full',true);
  }
  return samples;
}

export function parallelHistory(batch:Trial[]){
  // Results arrive in reverse invocation order. Native completions arrive
  // only after the final output, including in a partial last batch.
  return tools([...batch.map(s=>s.input),...batch.map(s=>s.output).reverse(),...batch.flatMap(s=>s.events)]);
}
