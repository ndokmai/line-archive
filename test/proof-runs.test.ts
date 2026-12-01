import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {ProofRuns} from '../src/proof-runs.js';
test('service restart interrupts active proof and retains confirmations',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'line-proof-'));
 const id='12345678-1234-1234-1234-123456789abc';
 try{
  await mkdir(join(dir,'proof-runs'));
  await writeFile(join(dir,'proof-runs',`${id}.json`),JSON.stringify({id,startedAt:new Date().toISOString(),status:'watching',newMessages:{},gatePassed:false}));
  const proofs=new ProofRuns(dir,'http://127.0.0.1:1');
  assert.equal(proofs.read(id).status,'interrupted');
  assert.equal(proofs.read(id).gatePassed,false);
  assert.ok(proofs.confirm(id,true,true));
  assert.deepEqual(proofs.list().map(r=>r.id),[id]);
  const reopened=new ProofRuns(dir,'http://127.0.0.1:1');
  assert.equal(reopened.read(id).confirmation.senderUnread,true);
  assert.equal(reopened.read(id).status,'interrupted');
  assert.throws(()=>proofs.read('../../outside'));
 }finally{await rm(dir,{recursive:true,force:true});}
});
