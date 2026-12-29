import type {RecordValue} from './types.ts';

const object=(v:unknown):v is RecordValue=>!!v && typeof v==='object' && !Array.isArray(v);
const sources=new Set(['codex-exec-command-end','codex-frame','codex-desktop','not-recorded','ambiguous-native-events','capsule-history']);

// Copy only the process facts that can be represented without host-specific
// handles or arbitrary tool metadata. Never infer a code from an error flag.
type ProcessFacts={state:'exited';exitCode:number}|{state:'unknown'|'running'};
function facts(value:RecordValue):ProcessFacts|undefined{
  if(value.state==='exited' && typeof value.exitCode==='number' && Number.isSafeInteger(value.exitCode))
    return {state:'exited',exitCode:value.exitCode};
  if((value.state==='unknown'||value.state==='running') && value.exitCode===undefined)
    return {state:value.state};
}

export function recordedProcess(details:unknown):(ProcessFacts & {source:string})|undefined{
  const status=object(details)?details.processStatus:undefined;
  if(!object(status) || typeof status.source!=='string' || !sources.has(status.source))return;
  const outcome=facts(status);
  if(outcome)return {...outcome,source:status.source};
}

// Keep Capsule's provenance on the transcript row, outside provider payloads.
// A receiver may discard it. Do not simulate a native process completion.
export function processReceipt(message:RecordValue):RecordValue {
  const status=recordedProcess(message.details);
  if(!status || typeof message.toolCallId!=='string')return {};
  const {source,...outcome}=status;
  return {capsuleProcessStatus:{version:1,callId:message.toolCallId,...outcome}};
}

export function receiptDetails(value:unknown,id:string):RecordValue{
  if(!object(value) || value.version!==1 || value.callId!==id ||
    Object.keys(value).some(k=>!['version','callId','state','exitCode'].includes(k)))return {};
  const status=facts(value);
  if(!status)return {};
  return {details:{processStatus:{...status,source:'capsule-history'}}};
}
