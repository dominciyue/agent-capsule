import type {RecordValue} from './types.ts';

const object=(v:unknown):v is RecordValue=>!!v && typeof v==='object' && !Array.isArray(v);
// Each decoder can produce only a subset of the process states. In
// particular, missing or conflicting evidence cannot certify a zero.
const statesBySource=new Map<string,readonly string[]>([
  ['codex-exec-command-end',['exited']],
  ['codex-frame',['exited','running']],
  ['codex-desktop',['exited','unknown']],
  ['not-recorded',['unknown']],
  ['ambiguous-native-events',['unknown']],
  ['capsule-history',['exited','unknown','running']],
]);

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
  if(!object(status) || typeof status.source!=='string')return;
  const outcome=facts(status);
  if(outcome&&statesBySource.get(status.source)?.includes(outcome.state))return {...outcome,source:status.source};
}

export const processDisplays=['brief','separate','adaptive'] as const;
// Preserve the original three-arm experiment for comparable replays.
export const supportedDisplays=[...processDisplays,'attributed'] as const;
export type ProcessDisplay=typeof supportedDisplays[number];

// Only render facts already associated with this shell result. Imported
// display text never becomes process evidence on the next capture.
export function displayProcess(message:RecordValue,content:RecordValue[],target:'pi'|'claude',mode?:ProcessDisplay):RecordValue[]{
  if(message.role!=='toolResult'||message.toolName!==(target==='pi'?'bash':'Bash'))return content;
  const status=recordedProcess(message.details);
  if(!status || status.source==='capsule-history')return content;
  const text=(value:string)=>({type:'text',text:value});
  if(!mode){
    if(target==='claude'){
      if(status.source==='codex-exec-command-end' && status.state==='exited')
        return [text('[Codex recorded process exit code '+status.exitCode+'.]\n'),...content];
      if(status.source==='codex-desktop' && status.state==='unknown')
        return [text('[Codex did not establish a final process exit code.]\n'),...content];
    }
    return content;
  }
  if(!content.every(b=>b.type==='text' && typeof b.text==='string'))return content;
  if(mode==='attributed'){
    // Keep the process record after the complete output. A single plain
    // block avoids per-block failure prefixes on an additional migration.
    const fact=status.state==='exited'?'Process '+(status.exitCode===0?'succeeded':'failed')+' with exit code '+status.exitCode+'.':
      status.state==='running'?'Process still running. No final exit yet.':
      'No final exit was recorded. Process status is unknown.';
    const toolError=message.isError===true&&(status.state!=='exited'||status.exitCode===0);
    const begin='[Quoted tool output begins]\n',end='\n[Quoted tool output ends]\n[Capsule process record] '+fact+
      (toolError?' The enclosing tool reported an error.':'');
    if(content.length===1&&Object.keys(content[0]).every(k=>k==='type'||k==='text'))
      return [text(begin+content[0].text+end)];
    return [text(begin),...content,text(end)];
  }
  const {source,...outcome}=status;
  const brief=status.state==='exited'?'exit code '+status.exitCode:status.state==='running'?'still running':'exit unknown';
  // An apparent second receipt printed by a command stays inside a JSON string.
  const separate=mode==='separate'||(mode==='adaptive' && (source==='codex-frame' ||
    content.some(b=>/[\r\n]/.test(String(b.text)))));
  // Bound escape expansion and never flatten annotated text blocks to strings.
  if(separate && content.every(b=>Object.keys(b).every(k=>k==='type'||k==='text')) &&
    content.reduce((n,b)=>n+String(b.text).length,0)<=128*1024)
    return [text(JSON.stringify({historicalOutput:content.map(b=>b.text),recordedProcess:outcome}))];
  // Messages already carries an explicit error bit. Pi's Chat Completions
  // serialization drops it, so even simple nonzero results need a label.
  if(mode==='adaptive' && target==='claude' && status.state==='exited' && status.exitCode!==0 && message.isError===true)
    return content;
  return [text('[Process '+brief+']\n'),...content];
}

// Only a shape check for a separately supplied, bound failure flag. Neither
// the placeholder nor an imported label establishes a failure on its own.
export function omittedShellBody(value:unknown):boolean{
  return typeof value==='string'&&/^(?:\[Imported (?:codex exec_command|pi bash|claude Bash) failure\]\n)*\[omitted\]$/.test(value);
}

// Keep Capsule's provenance on the transcript row, outside provider payloads.
// A receiver may discard it. Do not simulate a native process completion.
export function processReceipt(message:RecordValue):RecordValue {
  const status=recordedProcess(message.details);
  if(!status || typeof message.toolCallId!=='string'||!message.toolCallId)return {};
  const {source,...outcome}=status;
  return {capsuleProcessStatus:{version:1,callId:message.toolCallId,...outcome}};
}

export function receiptDetails(value:unknown,id:string):RecordValue{
  if(!id || !object(value) || value.version!==1 || value.callId!==id ||
    Object.keys(value).some(k=>!['version','callId','state','exitCode'].includes(k)))return {};
  const status=facts(value);
  if(!status)return {};
  return {details:{processStatus:{...status,source:'capsule-history'}}};
}
