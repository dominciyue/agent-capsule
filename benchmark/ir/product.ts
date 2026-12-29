import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {readFileSync,realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

export const current=resolve(import.meta.dir,'../..');
type Modules={
  image:typeof import('../../src/image.ts');
  store:typeof import('../../src/store.ts');
  bundle:typeof import('../../src/bundle.ts');
  'share-review':typeof import('../../src/share-review.ts');
  'save-options':typeof import('../../src/save-options.ts');
};

// Load the product from one trusted, already built checkout. Fixtures, target
// readers and scoring always come from the checkout running this benchmark.
export async function product(directory:string) {
  const root=realpathSync(directory);
  const loadModule=<K extends keyof Modules>(key:K):Promise<Modules[K]>=>
    import(pathToFileURL(join(root,'src',key+'.ts')).href);
  const {load,save,saveCaptureRecords}=await loadModule('image');
  const {Store}=await loadModule('store');
  const {createBundle,unbundle}=await loadModule('bundle');
  const {deriveWithReview}=await loadModule('share-review');
  const {saveSettings}=await loadModule('save-options');
  return {load,save,saveCaptureRecords,Store,createBundle,unbundle,deriveWithReview,saveSettings};
}
export type Product=Awaited<ReturnType<typeof product>>;

function digest(root:string,paths:string[]) {
  const hash=createHash('sha256');
  for(const path of paths){
    const data=readFileSync(join(root,path),'utf8').replaceAll('\r\n','\n');
    hash.update(path).update('\0').update(data).update('\0');
  }
  return hash.digest('hex');
}
export function provenance(directory:string) {
  const root=realpathSync(directory);
  const env={...process.env};
  for(const k of ['GIT_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_COMMON_DIR'])delete env[k];
  const git=(...args:string[])=>execFileSync('git',['-C',root,...args],{encoding:'utf8',env}).trim();
  const suite=digest(current,['benchmark/ir/cases.ts','benchmark/ir/fixtures.ts','benchmark/ir/product.ts',
    'benchmark/ir/score.ts','benchmark/ir/run.ts','test/regression-corpus/native-surface.ts']);
  const revision=git('rev-parse','HEAD');
  const paths=['src','integrations','runtime-pins.json','bun.lock','package.json','scripts'];
  const dirty=!!git('status','--porcelain','--',...paths);
  const files=git('ls-files','--cached','--others','--exclude-standard','-z','--','src','integrations').split('\0');
  const sources=digest(root,files.filter(f=>/\.(ts|js|tsx|mjs|cjs)$/.test(f)).sort());
  const workers=digest(root,['lib/capture-worker.js','lib/projection-pi.js']);
  const pins=digest(root,['runtime-pins.json']);
  return {revision,dirty,sources,suite,workers,pins,platform:process.platform,arch:process.arch,bun:Bun.version};
}
