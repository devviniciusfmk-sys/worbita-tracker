import {test} from 'node:test';import assert from 'node:assert/strict';import {spawn} from 'node:child_process';import {mkdtemp} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';import {once} from 'node:events';
import {example,signedRequest,FIXTURE} from '../src/fixtures.mjs';
await test('HTTP: falha de processamento é exposta como 503 em base isolada',async()=>{
 const data=await mkdtemp(join(tmpdir(),'rastreador-fase-a-http-failure-'));
 const child=spawn(process.execPath,[new URL('../src/server.mjs',import.meta.url).pathname],{env:{TRACKER_A_DATA:data,TRACKER_A_PORT:'19461'},stdio:['ignore','pipe','pipe']});
 const ready=new Promise((resolve,reject)=>{child.stdout.on('data',d=>{if(String(d).includes('pronta'))resolve();});child.on('exit',()=>reject(Error('server_not_ready')));child.on('error',reject);});
 try{await ready;
 const p=example('hotmart',{id:'FIXTURE-A-a-hotmart',bump:false});p.id='FIXTURE-OTHER-NOTIFICATION';
 const request=signedRequest('hotmart',p,{site:FIXTURE.a.key});const response=await fetch('http://127.0.0.1:19461/wh-hotmart',{method:'POST',headers:request.headers,body:await request.text()});
 assert.equal(response.status,503);const b=await response.json();assert.equal(b.status,'failed');assert.equal(b.error,'processing_failed_review_required');
 }finally{child.kill('SIGTERM');await once(child,'exit');}
});
