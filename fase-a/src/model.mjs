import {openDB} from './store.mjs';
import {interval} from '../../fase3/src/model.mjs';
import {awaitingConnection} from './spend.mjs';
export {openDB};
// The authenticated identity comes from the server session, never query/body.
export async function asOwner(db,owner,fn){
 if(!/^[0-9a-f-]{36}$/.test(owner))throw Error('identity');
 return db.transaction(async tx=>{await tx.query("select set_config('request.jwt.claim.sub',$1,true)",[owner]);await tx.exec('set local role authenticated');return fn(tx);});
}
export async function snapshot(db,owner,{site='all',from='2026-12-07',to='2026-12-07'}={}){
 const [start,end]=interval(from,to);
 return asOwner(db,owner,async tx=>{
 const sites=(await tx.query('select id,name,domain from sites order by id')).rows;
 if(site!=='all'&&!sites.some(s=>s.id===site))throw Error('site_forbidden');
 const match=o=>site==='all'||o.site_id===site;
 const all=(await tx.query('select * from orders order by approved_at desc nulls last,platform_order_id')).rows.filter(match);
 const orders=all.filter(o=>o.approved_at&&new Date(o.approved_at)>=new Date(start)&&new Date(o.approved_at)<new Date(end));
 const events=(await tx.query('select site_id,session_id,name,ts from events where ts >= $1 and ts < $2 order by ts',[start,end])).rows.filter(match);
 const sessions=(await tx.query('select site_id,id,utm from sessions where started_at >= $1 and started_at < $2',[start,end])).rows.filter(match);
 const refundEvents=(await tx.query('select o.site_id,o.session_id,o.currency,e.refund_minor,e.occurred_at from order_events e join orders o on o.id=e.order_id where e.review_reason is null and e.refund_minor is not null and e.occurred_at >= $1 and e.occurred_at < $2',[start,end])).rows.filter(match);
 const currencies=[...new Set([...orders.map(o=>o.currency),...refundEvents.map(o=>o.currency)])];
 const money=currencies.map(currency=>{const rows=orders.filter(o=>o.currency===currency),gross=rows.reduce((n,o)=>n+Number(o.amount_minor),0),refund=refundEvents.filter(o=>o.currency===currency).reduce((n,o)=>n+Number(o.refund_minor),0);return {currency,approvedOrders:rows.length,grossMinor:gross,knownGrossMinor:gross,refundMinor:refund,netFlowMinor:gross-refund,cohortNetMinor:rows.reduce((n,o)=>n+Number(o.amount_minor)-Number(o.refunded_minor),0),missingValues:0};});
 return {fictional:true,simulation:true,mode:'fase-a-live',tick:0,from,to,range:{start,end},timezone:'America/Sao_Paulo',updatedAt:new Date().toISOString(),cutoff:new Date().toISOString(),site,sites,orders,money,events,sessions:sessions.length,onlineNow:0,presence:[],countries:[],refundEvents,log:[],receiptCount:0,simulatedPurchases:[],unassociatedOrders:orders.filter(o=>!o.session_id).length,spend:awaitingConnection(),definitions:{money:'Aprovações no período menos restituições no período; moedas separadas, sem taxas.',conversion:'Indisponível: janela de atribuição não homologada.',orders:'Pedidos únicos; estorno mantém histórico e desconta receita.',spend:'CPA = gasto/compras aprovadas; ROAS = receita líquida da coorte/gasto. UTMs usam ID exato de campanha; fuso São Paulo. Sem conexão, valores nulos.'}};
 });
}
