// Explicit standalone test command. Never imported by the demo web server.
import {readFile} from 'node:fs/promises';
import {openPhase3} from './model.mjs';
import {createMetaSender,secretFromFile} from './meta-capi.mjs';
import {approvedTestEvent,runApprovedTest} from './meta-approved-test.mjs';
let db;
try{
 if(process.env.META_TEST_SEND!=='authorized-test-only'||!process.env.TRACKER_META_DATA||!process.env.META_EVENT_FILE||!process.env.META_APPROVED_ORDER_ID)throw Error('explicit_test_configuration_required');
 const config={pixelId:process.env.META_PIXEL_ID,version:process.env.META_API_VERSION||'v26.0',testEventCode:process.env.META_TEST_EVENT_CODE,approvedOrderId:process.env.META_APPROVED_ORDER_ID};
 const input=JSON.parse(await readFile(process.env.META_EVENT_FILE,'utf8'));approvedTestEvent(input,config);
 const sender=createMetaSender({...config,enabled:true,resolveSecret:()=>secretFromFile(process.env.META_ACCESS_TOKEN_FILE)});
 db=await openPhase3(process.env.TRACKER_META_DATA);
 const rows=await runApprovedTest(db,sender,input,config);
 console.log(JSON.stringify({metaVerified:false,results:rows}));
 if(rows.length!==1||rows[0].state!=='delivered')process.exitCode=1;
}catch{console.error('Meta test not completed: inspect configuration, approved fixture and safe queue status.');process.exitCode=1;}
finally{if(db)await db.close();}
