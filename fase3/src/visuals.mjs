// Values supplied in the approved mockup; isolated from SQL filters and live data.
export const demo=Object.freeze({
 funnel:[['Visitas',1000],['Oferta vista',400],['Checkout iniciado',120],['Compras',6]],
 pageViews:[100,120,130,150,140,160,200],
 journeys:{br:['Brasil','Chegou à página da campanha','Visualizou a oferta','Iniciou o checkout','Compra aprovada'],pt:['Portugal','Chegou à página de conteúdo','Visualizou a oferta','Saiu antes do checkout'],us:['Estados Unidos','Chegou por origem não identificada','Visualizou a oferta','Iniciou o checkout']}
});
export function seriesPoints(series){const max=Math.max(1,...series.map(p=>p.pageViews));return series.map((p,i)=>({x:series.length===1?326:42+i*568/(series.length-1),y:180-p.pageViews/max*150}));}
export async function pageViewsDaily(db,{site,start,end}){
 const rows=(await db.query("select site_id,event_id,ts from events where name='page_view' and ts >= $1 and ts < $2",[start,end])).rows;
 const seen=new Set(),days=new Map();
 for(const row of rows){if(site==='unknown'||(site!=='all'&&row.site_id!==site))continue;const key=row.site_id+':'+row.event_id;if(seen.has(key))continue;seen.add(key);const day=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(row.ts));days.set(day,(days.get(day)||0)+1);}
 return [...days].sort(([a],[b])=>a.localeCompare(b)).map(([day,pageViews])=>({day,pageViews}));
}
