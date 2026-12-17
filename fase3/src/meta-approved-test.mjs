import {purchaseEvent,validateEvent,initMetaQueue,enqueueMeta,drainMeta} from './meta-capi.mjs';
// The operator reviews this small synthetic order envelope, never an arbitrary Meta event.
export function approvedTestEvent(input,{approvedOrderId,now=Date.now()}={}){
 if(!input||Array.isArray(input)||Object.keys(input).some(k=>!['order','sourceUrl','matching','consent'].includes(k)))throw Error('invalid_fixture');
 const o=input.order;
 if(!o||!/^FIXTURE-[A-Za-z0-9_.-]{1,120}$/.test(o.platform_order_id||'')||o.platform_order_id!==approvedOrderId)throw Error('approved_fixture_required');
 if(Object.keys(o).some(k=>!['platform','platform_order_id','status','approved_at','amount_minor','currency'].includes(k)))throw Error('invalid_fixture_order');
 if(input.consent!==true)throw Error('consent_required');
 // Only a reserved synthetic email can leave this test runner. No real customer matching data.
 if(!input.matching||Object.keys(input.matching).length!==1||typeof input.matching.em!=='string'||!/^test[+a-z0-9_.-]*@example\.com$/.test(input.matching.em))throw Error('synthetic_matching_required');
 const event=purchaseEvent(o,input);validateEvent(event,now);return event;
}
export async function runApprovedTest(db,sender,input,config){
 const event=approvedTestEvent(input,config);await initMetaQueue(db);
 // Retry may not silently replace the previously reviewed payload.
 const prior=(await db.query('select payload from tracker_private.meta_test_queue where pixel_id=$1 and test_code=$2 and event_id=$3',[config.pixelId,config.testEventCode,event.event_id])).rows[0];
 const canonical=v=>JSON.stringify(v,(_,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.entries(x).sort(([a],[b])=>a.localeCompare(b))):x);
 if(prior&&canonical(prior.payload)!==canonical(event))throw Error('immutable_approved_payload');
 await enqueueMeta(db,event,config);await drainMeta(db,sender,{...config,eventId:event.event_id});
 return (await db.query('select event_id,state,attempts,response from tracker_private.meta_test_queue where pixel_id=$1 and test_code=$2 and event_id=$3',[config.pixelId,config.testEventCode,event.event_id])).rows;
}
