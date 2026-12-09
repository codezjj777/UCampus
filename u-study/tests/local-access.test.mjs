import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createAccessToken,publishLocalAccess,readLocalAccess} from '../local-access.mjs';

test('local access round trips and rejects other instances, missing and malformed records',async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),'U Study 凭据 '));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const port=4173,file=path.join(directory,'local-access-4173.json'),token=createAccessToken();
  await assert.rejects(readLocalAccess(directory,port,'instance-a'),{code:'LOCAL_ACCESS_MISSING'});
  await publishLocalAccess(directory,port,'instance-a',token);
  assert.equal(await readLocalAccess(directory,port,'instance-a'),token);
  if(process.platform==='win32')assert.equal((await readFile(file,'utf8')).includes(token),false);
  await assert.rejects(readLocalAccess(directory,port,'instance-b'),{code:'LOCAL_ACCESS_INSTANCE'});
  await writeFile(file,'{invalid JSON');
  await assert.rejects(readLocalAccess(directory,port,'instance-a'),{code:'LOCAL_ACCESS_FORMAT'});
  await writeFile(file,JSON.stringify(process.platform==='win32'?{protected:'dGFtcGVyZWQ='}:{instanceId:'instance-a',token:'invalid'}));
  await assert.rejects(readLocalAccess(directory,port,'instance-a'),{code:process.platform==='win32'?'LOCAL_ACCESS_DPAPI':'LOCAL_ACCESS_FORMAT'});
  const replacement=createAccessToken();
  await publishLocalAccess(directory,port,'instance-c',replacement);
  assert.equal(await readLocalAccess(directory,port,'instance-c'),replacement);
});
