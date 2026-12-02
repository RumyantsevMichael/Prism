import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,realpath,writeFile,readFile,mkdir,rm,symlink,lstat,utimes} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {conservationStore as store,canonical,digest} from '../../dist/server/conservation/conservation-store.mjs';
import {privateDirectory,regularBytes} from '../../dist/server/repository-intelligence/native-semantic-runtime.mjs';
import {updateReview,getReview,checkReviewGate} from '../../dist/server/review/review-ledger.mjs';
import {callConservationTool} from '../../dist/server/conservation/conservation-tools.mjs';
import {applyActiveOperations} from '../../dist/server/workflow/active-operations.mjs';
import {writeAtomically} from '../../dist/server/workflow/artifact-store.mjs';

const home=await realpath(await mkdtemp(path.join(os.tmpdir(),'prism-conservation-test-')));
store.directory=path.join(home,'evidence');
test.after(()=>rm(home,{recursive:true,force:true}));
async function fixture(files={}) {
 const root=await mkdtemp(path.join(home,'project-'));
 for(const [file,body] of Object.entries(files)) {await mkdir(path.dirname(path.join(root,file)),{recursive:true});await writeFile(path.join(root,file),body);}
 const key={initiative:'plan',slice:'slice'},reviewPath='.prism/initiatives/plan/slices/slice/review.json';
 const b=await store.capture(root,key);
 return {root,key,reviewPath,b};
}

test('force-adding an ignored file leaves the snapshot unchanged',async()=>{
 const f=await fixture({'.gitignore':'plans/\n','src.js':'void 0;\n','plans/state.json':'{}'});
 const git=(...args)=>promisify(execFile)('git',args,{cwd:f.root});
 await git('init','-q');await git('add','.gitignore','src.js');
 const before=await store.capture(f.root);
 assert.ok(!before.snapshot.files.some(x=>x.file==='plans/state.json'));
 await git('add','-f','plans/state.json');
 await store.assertCurrent(f.root,before.snapshotId);
 assert.equal((await store.capture(f.root)).snapshot.fingerprint,before.snapshot.fingerprint);
});

test('retains dirty source, binary identity and symlinks without following them; corrupt blobs block reads',async()=>{
 const f=await fixture({'a.txt':'dirty untracked','opaque':Buffer.from([0,1,2])});
 await symlink('/does/not/exist',path.join(f.root,'link'));
 const b=await store.capture(f.root);
 assert.equal(b.snapshot.files.find(x=>x.file==='opaque').kind,'opaque');
 assert.equal(b.snapshot.files.find(x=>x.file==='link').kind,'symlink');
 await writeFile(path.join(f.root,'a.txt'),'changed');
 const old=b.snapshot.files.find(x=>x.file==='a.txt');
 assert.equal((await store.bytes(f.root,old)).toString(),'dirty untracked');
 await assert.rejects(store.assertCurrent(f.root,b.snapshotId),error=>error.code==='stale_snapshot'&&error.problems.some(item=>item.code==='file_changed'&&item.file==='a.txt'));
 await writeFile(await store.blobPath(f.root,old.hash),'corrupt');
 await assert.rejects(store.bytes(f.root,old),{code:'evidence_missing'});
});
test('immutable records and source blobs preserve existing bytes under repeated and concurrent publication', async t => {
 for (const kind of ['record','blob']) await t.test(kind, async () => {
  const f=await fixture(), contents='Retain immutable source bytes.\n';
  const evidence={...f.b.snapshot,diagnostics:[{code:'characterization',message:'Retain immutable evidence.'}]};
  const bytes=kind==='record'?canonical(evidence):contents, hash=digest(bytes);
  const {directory}=await store.location(f.root);
  const target=kind==='record'?path.join(directory,'records',`${hash}.json`):await store.blobPath(f.root,hash);
  if (kind==='blob') await writeFile(path.join(f.root,'source.txt'),contents);
  const publish=kind==='record'?()=>store.put(f.root,evidence):async()=>(await store.capture(f.root)).snapshotId;
  const identities=await Promise.all(Array.from({length:8},publish));
  assert.equal(new Set(identities).size,1);
  assert.equal(await readFile(target,'utf8'),bytes);
  if (process.platform!=='win32') assert.equal((await lstat(target)).mode&0o777,0o600);
  await utimes(target,new Date(100000),new Date(100000));
  const before=await lstat(target);
  assert.equal(await publish(),identities[0]);
  const after=await lstat(target);
  assert.equal(after.ino,before.ino);
  assert.equal(after.mtimeMs,before.mtimeMs);
  await writeFile(target,'corrupt bytes');
  await assert.rejects(publish(),{code:'evidence_missing',message:kind==='record'?'Existing immutable evidence is corrupt.':'A retained source blob is corrupt.'});
  assert.equal(await readFile(target,'utf8'),'corrupt bytes');
  await rm(target);
  const other=`${target}.other`;
  await writeFile(other,'Do not replace this source.');
  await symlink(other,target);
  await assert.rejects(publish(),{code:'invalid_path'});
  assert.equal(await readFile(other,'utf8'),'Do not replace this source.');
  await assert.rejects(lstat(`${target}.lock`),{code:'ENOENT'});
 });
});
test('rejects symlink storage ancestors before creating or reading a child',async()=>{
 const outside=await mkdtemp(path.join(home,'outside-')),link=path.join(home,'alias'); await mkdir(path.join(outside,'parent'));await symlink(outside,link);
 await assert.rejects(privateDirectory(path.join(link,'parent','new')),{code:'invalid_path'});
 await assert.rejects(readFile(path.join(outside,'parent','new')),{code:'ENOENT'});
 await writeFile(path.join(outside,'parent','bytes'),'secret');await assert.rejects(regularBytes(path.join(link,'parent','bytes')),{code:'invalid_path'});
});
test('source outputs cannot be claimed retroactively and evidence pages are bounded',async()=>{
 const f=await fixture({'x.txt':'x'}); const target=path.join(f.root,'other/review.md');await mkdir(path.dirname(target));await writeFile(target,'ordinary source');
 await assert.rejects(store.registerSlice(f.root,'other/change-map.json'),{code:'invalid_path'});
 const page=await callConservationTool('get_conservation_evidence',{projectRoot:f.root,evidenceId:f.b.snapshotId,limit:1});assert.equal(page.entries.length,1);
 await assert.rejects(callConservationTool('get_conservation_evidence',{projectRoot:f.root,evidenceId:f.b.snapshotId,limit:101}),{code:'validation_failed'});
});
test('legacy active labels cannot bypass gates and post-commit cleanup cannot roll back publication',async()=>{
 const active=[{slice:'slice',activity:'implementing',workers:['dev'],workspace:home}];
 await assert.rejects(applyActiveOperations(home,'plan',active,[{op:'update',slice:'slice',set:{workers:['replacement']}}]),{code:'gate_blocked'});
 assert.deepEqual((await applyActiveOperations(home,'plan',active,[{op:'release',slice:'slice'}])).active,[]);
 const file=path.join(home,'atomic-test');await writeFile(file,'old');
 await writeAtomically(file,'new',{afterTemporary:async()=>{throw new Error('cleanup failed');}});assert.equal(await readFile(file,'utf8'),'new');
 await assert.rejects(writeAtomically(file,'lost',{renameFile:async()=>{throw new Error('publication failed');}}),/publication failed/);assert.equal(await readFile(file,'utf8'),'new');
});

// An earlier Prism reviewed a change map in design-audit and comparison waves; such a stored review stays readable.
// The fixture holds an accepted design-audit wave and an implementation-review wave of a change map with a CLEAN lane that was never accepted.
test('a review stored before change maps were retired keeps its accepted wave and cannot accept a change map wave',async()=>{
 const f=await fixture({'script.js':'let x=0;\n'});
 await mkdir(path.join(f.root,path.dirname(f.reviewPath)),{recursive:true});
 await writeFile(path.join(f.root,f.reviewPath),await readFile(new URL('./fixtures/legacy-change-map-review.json',import.meta.url)));
 const read=await getReview({projectRoot:f.root,...f.key,section:'waves'});
 assert.deepEqual(read.entries.map(wave=>[wave.id,wave.mode,Boolean(wave.accepted)]),[['audit','design-audit',true],['implementation','implementation-review',false]]);
 assert.equal(read.deltaPath,'.prism/initiatives/plan/slices/slice/change-map.json');
 assert.equal((await checkReviewGate({projectRoot:f.root,...f.key,gate:'implementation'})).ready,true);
 const completion=await checkReviewGate({projectRoot:f.root,...f.key,gate:'completion'});
 assert.equal(completion.ready,false);
 assert.match(completion.problems[0].message,/change_map_wave/);
 const act=(id,operations)=>updateReview({projectRoot:f.root,...f.key,expectedRevision:read.revision,actor:{id,role:id==='coord'?'coordinator':'reviewer'},operations});
 await assert.rejects(act('coord',[{op:'accept_wave'}]),error=>error.code==='gate_blocked'&&error.problems.some(item=>item.code==='change_map_wave'));
 await assert.rejects(act('reviewer',[{op:'submit_lane',lane:'main',status:'CLEAN'}]),{code:'validation_failed'});
 await assert.rejects(act('coord',[{op:'start_wave',id:'audit-2',mode:'design-audit',lanes:[{id:'main',reviewer:'reviewer',coverage:['script.js']}]}]),{code:'validation_failed'});
});
