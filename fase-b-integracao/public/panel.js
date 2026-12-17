const $=id=>document.getElementById(id);
let registry;
let insightStates = new Map();
let insightsRequest = 0;
const errors={login_invalido:'E-mail ou senha incorretos.',login_required:'Entre novamente para continuar.',invalid_registration:'Confira os campos e os vínculos selecionados.',invalid_site:'Informe um nome e um domínio público válido.',invalid_campaigns:'Use IDs de campanha numéricos, sem repetição.',vinculo_invalido:'Uma das referências não existe nesta conta.',cadastro_duplicado:'Já existe um cadastro com esse identificador.',formato_invalido:'O formulário enviado está inválido.',tente_mais_tarde:'Muitas tentativas. Aguarde um minuto.'};

function status(id,text,state=''){const el=$(id);el.textContent=text;el.dataset.state=state;}
async function api(path,data){const r=await fetch(path,{method:data===undefined?'GET':'POST',credentials:'same-origin',headers:data===undefined?{}:{'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});const d=await r.json().catch(()=>({}));if(!r.ok)throw Error(errors[d.error]||'Não foi possível concluir o cadastro. Confira os campos e tente novamente.');return d;}
function showLogin(message=''){insightsRequest++;overviewRequest++;clearOverview();insightStates.clear();$('insights-totals').replaceChildren();$('insights-table').replaceChildren();$('app').hidden=true;$('signin').hidden=false;status('login-message',message,message?'error':'');}
function showApp(user){$('signin').hidden=true;$('app').hidden=false;$('account-email').textContent=user;}
function makeTable(id,headers,rows,empty){const table=$(id),head=document.createElement('thead'),hr=head.insertRow();for(const h of headers){const th=document.createElement('th');th.scope='col';th.textContent=h;hr.append(th);}const body=document.createElement('tbody');if(!rows.length){const tr=body.insertRow(),td=tr.insertCell();td.colSpan=headers.length;td.className='empty-row';td.textContent=empty;}
for(const row of rows){const tr=body.insertRow();for(const value of row){const td=tr.insertCell();td.textContent=value??'—';}}table.replaceChildren(head,body);}
function labelOf(type,id){const row=registry[type].find(x=>x.id===id);return row?.name||row?.platform&&`${row.platform} · ${row.id}`||row?.domain||id||'—';}
function fillSelect(select,type,placeholder){const current=select.value,rows=registry[type]||[];select.replaceChildren(new Option(placeholder,''),...rows.map(row=>new Option(type==='sites'?`${row.name} · ${row.domain}`:type==='pixels'||type==='ad_accounts'?`${row.name || row.id} · ${labelOf('bms',row.bm_id)}`:labelOf(type,row.id),row.id)));if(rows.some(x=>x.id===current))select.value=current;}
function setStatus(id,txt){status(id,txt,'success');setTimeout(()=>{if($(id).textContent===txt)status(id,'');},4500);}
function draw(){
 makeTable('sites-table',['Site / LP','Domínio','Eventos'],registry.sites.map(s=>[s.name,s.domain,'Ainda não conectados']), 'Nenhum site cadastrado. Adicione sua primeira LP acima.');
 makeTable('accounts-table',['Tipo','Identificador','Vínculo','Conexão'],[
  ...registry.bms.map(x=>['BM',x.name,x.id,x.credential_pending?'Credencial pendente':'Sem credencial']),
  ...registry.pixels.map(x=>['Pixel',x.id,labelOf('bms',x.bm_id),x.has_test_event_code?'Código de teste salvo':'Sem código de teste']),
  ...registry.ad_accounts.map(x=>['Conta de anúncios',x.name||x.id,labelOf('bms',x.bm_id),insightStates.get(x.id)??'Leitura pendente']),
  ...registry.checkouts.map(x=>['Checkout',x.id,x.platform,x.credential_pending?'Credencial pendente':'Sem credencial'])
 ],'Nenhuma conta cadastrada. Comece pela BM.');
 makeTable('products-table',['Produto','LP','Plataforma / ID do produto','Checkout','Pixel','Conta / BM','Campanhas','Estado'],registry.products.map(p=>[
  p.name+' · '+p.id,labelOf('sites',p.site_id),p.platform_product_id,labelOf('checkouts',p.checkout_id),p.pixel_id,labelOf('ad_accounts',p.ad_account_id)+' · '+labelOf('bms',p.bm_id),registry.campaigns.filter(c=>c.product_id===p.id).map(c=>c.campaign_id).join(', ')||'Sem vínculo','Aguardando conexão'
 ]),'Nenhum produto cadastrado. Cadastre os vínculos de site, contas e checkout primeiro.');
 for(const name of ['bm_id'])document.querySelectorAll(`#pixels-form [name="${name}"],#ad_accounts-form [name="${name}"],#products-form [name="${name}"]`).forEach(el=>fillSelect(el,'bms','Selecione a BM'));
 fillSelect($('products-form').elements.site_id,'sites','Cadastre um site primeiro');
 fillSelect($('products-form').elements.checkout_id,'checkouts','Cadastre um checkout');
 fillSelect($('products-form').elements.pixel_id,'pixels','Cadastre um Pixel');
 fillSelect($('products-form').elements.ad_account_id,'ad_accounts','Cadastre uma conta');
 $('bms-path-hint').textContent='O acesso à Meta é configurado no servidor. Este cadastro não recebe tokens.';
}
const navigation = $('main-nav');
const navToggle = $('nav-toggle');
navToggle.addEventListener('click',()=>{
 const expanded = navToggle.getAttribute('aria-expanded') === 'true';
 navToggle.setAttribute('aria-expanded',String(!expanded));
});
for (const link of navigation.querySelectorAll('a')) {
 link.addEventListener('click',()=>{
  navigation.querySelector('[aria-current]')?.removeAttribute('aria-current');
  link.setAttribute('aria-current','location');
  navToggle.setAttribute('aria-expanded','false');
  if(link.id==='meta-contas-link')$('meta-contas-title').focus({preventScroll:true});
 });
}

function renderSpendAccounts(rows) {
 const list=$('insights-table');
 if(!rows.length){
  const empty=document.createElement('li');
  empty.textContent='Nenhuma conta de anúncios cadastrada.';
  list.replaceChildren(empty);
  return;
 }
 const ordered=[...rows].sort((a,b)=>Number(b.spendMinor>0)-Number(a.spendMinor>0)||
  (a.name||a.id).localeCompare(b.name||b.id,'pt-BR'));
 list.replaceChildren(...ordered.map(row=>{
  const item=document.createElement('li');
  const account=document.createElement('strong');
  account.textContent=row.name||row.id;
  item.append(account);
  const fields=document.createElement('dl');
  const state=row.state==='ok'?(row.campaignDays?'Sincronizada':'Sem linhas no período'):
   row.state==='pending'?'Aguardando sincronização':'Indisponível';
  for(const [label,value] of [['Gasto',row.spendMinor===null?'—':money(row.spendMinor,row.currency)],
    ['Fuso da conta',row.timezone||'—'],['Leitura',state]]){
   const field=document.createElement('div');
   const term=document.createElement('dt');
   const description=document.createElement('dd');
   term.textContent=label;
   description.textContent=value;
   field.append(term,description);
   fields.append(field);
  }
  item.append(fields);
  return item;
 }));
}

const money=(cents,currency)=>new Intl.NumberFormat('pt-BR',{style:'currency',currency}).format(cents/100);
const filters=$('insights-form');
filters.elements.from.value='2026-12-01';
filters.elements.to.value='2026-12-07';
async function loadInsights(){
 const request=++insightsRequest;
 const query=new URLSearchParams(new FormData(filters));
 $('insights-totals').replaceChildren();
 $('insights-table').replaceChildren();
 $('insights-read-at').textContent='';
 status('insights-message','Consultando gastos…');
 try{
  const {from,to,rows}=await api('/api/insights?'+query);
  if(request!==insightsRequest)return;
  const totals=new Map(), successful=rows.filter(r=>r.state==='ok');
  for(const r of successful)totals.set(r.currency,(totals.get(r.currency)??0)+r.spendMinor);
  for(const [currency,amount] of [...totals].sort(([a],[b])=>a.localeCompare(b))){
   const card=document.createElement('div');
   card.className='spend-total';
   const label=document.createElement('span');
   const value=document.createElement('strong');
   label.textContent='Gasto · '+currency;
   value.textContent=money(amount,currency);
   card.append(label,value);
   $('insights-totals').append(card);
  }
  const missing=rows.length-successful.length;
  const shortDate=value=>value.split('-').reverse().join('/');
  insightStates=new Map(rows.map(r=>[r.id,r.state==='ok'?'Leitura sincronizada':r.state==='pending'?'Leitura pendente':'Leitura indisponível']));
  draw();
  $('source-state').textContent=successful.length?'Meta Insights sincronizado':'Meta Insights pendente';
  status('insights-message',successful.length?`${successful.length} de ${rows.length} contas consultadas · ${shortDate(from)} a ${shortDate(to)}${missing?' · total parcial':''}`:'Sem leitura disponível para o período.');
  const checkedAt=successful.map(r=>r.checkedAt).filter(Boolean).sort().at(-1);
  $('insights-read-at').textContent=checkedAt?'Última leitura · '+new Intl.DateTimeFormat('pt-BR',{
   dateStyle:'short',timeStyle:'medium',timeZone:'America/Sao_Paulo'
  }).format(new Date(checkedAt))+' (São Paulo)':'';
  renderSpendAccounts(rows);
 }catch{
  if(request===insightsRequest)status('insights-message','Não foi possível consultar. Confira o período e tente novamente.','error');
 }
}
filters.addEventListener('submit',event=>{event.preventDefault();void loadInsights();});
let overviewRequest=0;
const asDate=value=>value?value.split('-').reverse().join('/'):'—';
const asDateTime=value=>{
 if(!value)return 'Não informado pela Meta';
 const date=new Date(/^\d{10}$/.test(value)?Number(value)*1000:value);
 return Number.isNaN(date.getTime())?'Não informado pela Meta':new Intl.DateTimeFormat('pt-BR',{
  dateStyle:'short',timeStyle:'medium',timeZone:'America/Sao_Paulo'
 }).format(date);
};
function makeElement(tag,contents,className){
 const element=document.createElement(tag);
 if(contents!==undefined)element.textContent=contents;
 if(className)element.className=className;
 return element;
}
function clearOverview(){
 $('meta-contas').hidden=true;
 $('meta-contas-link').hidden=true;
 $('meta-account-groups').replaceChildren();
 $('meta-contas-reading').textContent='';
}
function detailsList(entries){
 const list=makeElement('dl',undefined,'meta-fields');
 for(const [label,value] of entries){
  const field=makeElement('div');
  field.append(makeElement('dt',label),makeElement('dd',value));
  list.append(field);
 }
 return list;
}
function renderPixel(pixel){
 const item=makeElement('li',undefined,'meta-pixel');
 item.append(makeElement('strong',pixel.name||pixel.id));
 const availability=pixel.available===null?'Não informada':pixel.available?'Disponível':'Indisponível';
 const activity=pixel.inactive_7d===null?'Histórico não informado':pixel.inactive_7d?'Sem disparo há mais de 7 dias':'Disparou nos últimos 7 dias';
 const businesses=[...new Set(pixel.businesses.map(bm=>bm.name||bm.id))];
 item.append(detailsList([
  ['ID do Pixel',pixel.id],['BM proprietária',pixel.owner_business?.name||'Não informada'],
  ['BMs com acesso',businesses.join(', ')||'Não informadas'],
  ['Último disparo · São Paulo',asDateTime(pixel.last_fired_time)],['Disponibilidade',availability],['Atividade',activity]
 ]));
 if(pixel.candidate_for_test)item.append(makeElement('span','Candidato a teste · requer confirmação','meta-tag'));
 return item;
}
function renderMetaAccount(account,pixels){
 const card=makeElement('details',undefined,'meta-account');
 const summary=makeElement('summary');
 const label=makeElement('div');
 label.append(makeElement('strong',account.name||account.act_id),makeElement('span',account.business?.name||'BM não informada','muted'));
 const amount=value=>value===null||!account.currency?'—':money(Number(value),account.currency);
 const lastSpend=account.last_spend_date?asDate(account.last_spend_date):account.group==='parada'?account.last_spend_check:'—';
 const reason=account.disable_reason>0?account.disable_reason_label:account.account_status_label;
 const state=account.group==='bloqueada'?reason+' · saldo '+amount(account.balance):
  account.group==='parada'?'Último gasto: '+lastSpend:
  account.group==='rodando'?!account.active_ads?'Com gasto recente':account.active_ads+' '+(account.active_ads===1?'anúncio ativo':'anúncios ativos'):'Classificação indisponível';
 summary.append(label,makeElement('span',state,'meta-account-state'));
 card.append(summary,detailsList([
  ['ID da conta',account.act_id],['BM dona',account.business?.name||'—'],['Moeda',account.currency||'—'],
  ['Fuso',account.timezone||'—'],['Status Meta',account.account_status_label+' ('+account.account_status+')'],
  ['Motivo da desativação',account.disable_reason_label+(account.disable_reason===null?'':' ('+account.disable_reason+')')],
  ['Saldo a pagar',amount(account.balance)],['Gasto acumulado',amount(account.amount_spent)],
  ['Limite de gasto',account.spend_cap==='0'?'Sem limite definido':amount(account.spend_cap)],
  ['Anúncios ativos',account.active_ads??'—'],['Gasto · 01 a 07/12',amount(account.spend_2026_12_01_to_07_minor)],
  ['Último gasto identificado',lastSpend]
 ]));
 card.append(makeElement('h4','Pixels vinculados'));
 const linked=account.pixel_ids?.map(id=>pixels.get(id)).filter(Boolean)??[];
 if(linked.length){
  const list=makeElement('ul',undefined,'meta-pixels');
  list.append(...linked.map(renderPixel));
  card.append(list);
 }else card.append(makeElement('p',account.pixel_ids===null?'Consulta de Pixels indisponível.':'Nenhum Pixel retornado para a conta.','muted'));
 return card;
}
function renderMetaOverview(report){
 const section=$('meta-account-groups');
 const pixels=new Map(report.pixels.map(pixel=>[pixel.id,pixel]));
 const groups=[['rodando','Rodando anúncios'],['parada','Ativa, mas parada'],['bloqueada','Devendo ou bloqueada']];
 if(report.accounts.some(account=>account.group==='indeterminado'))groups.push(['indeterminado','Classificação indisponível']);
 section.replaceChildren();
 for(const [group,label] of groups){
  const groupSection=makeElement('section',undefined,'meta-group');
  groupSection.dataset.group=group;
  const accounts=report.accounts.filter(account=>account.group===group);
  const heading=makeElement('h3',label);
  heading.append(makeElement('span',String(accounts.length),'meta-count'));
  groupSection.append(heading);
  if(!accounts.length)groupSection.append(makeElement('p','Nenhuma conta neste grupo.','muted'));
  for(const account of accounts)groupSection.append(renderMetaAccount(account,pixels));
  section.append(groupSection);
 }
 const businessOnly=report.pixels.filter(pixel=>!pixel.account_ids.length);
 if(businessOnly.length){
  const details=makeElement('details',undefined,'meta-business-pixels');
  details.append(makeElement('summary','Pixels encontrados apenas nas BMs ('+businessOnly.length+')'));
  const list=makeElement('ul',undefined,'meta-pixels');
  list.append(...businessOnly.map(renderPixel));
  details.append(list);
  section.append(details);
 }
 $('meta-contas-reading').textContent=report.accounts.length+' contas · '+report.pixels.length+
  ' Pixels únicos · leitura de '+asDateTime(report.checked_at)+' (São Paulo)';
 $('meta-contas').hidden=false;
 $('meta-contas-link').hidden=false;
 if(location.hash==='#meta-contas')$('meta-contas').scrollIntoView({behavior:'instant'});
}
async function loadOverview(){
 const request=++overviewRequest;
 try{
  const response=await fetch('/api/meta-overview',{credentials:'same-origin'});
  if(!response.ok)return;
  const report=await response.json();
  if(request===overviewRequest)renderMetaOverview(report);
 }catch{
  if(request===overviewRequest)clearOverview();
 }
}
async function load(){registry=await api('/api/registry');draw();await Promise.all([loadInsights(),loadOverview()]);}
async function submitForm(event,path,id,transform=x=>x){event.preventDefault();const form=event.currentTarget,button=event.submitter;button.disabled=true;status(id,'Salvando…');try{await api(path,transform(Object.fromEntries(new FormData(form))));await load();form.reset();setStatus(id,'Cadastro salvo.');}catch(e){status(id,e.message,'error');}finally{button.disabled=false;}}

$('login-form').addEventListener('submit',async event=>{event.preventDefault();const button=event.submitter;button.disabled=true;status('login-message','Entrando…');try{const d=Object.fromEntries(new FormData(event.currentTarget));await api('/login',d);const me=await api('/api/me');showApp(me.user);await load();}catch(e){status('login-message',e.message,'error');}finally{button.disabled=false;}});
$('logout').addEventListener('click',async()=>{try{await api('/logout',{});}finally{showLogin();}});
$('site-form').addEventListener('submit',e=>submitForm(e,'/api/registry/sites','site-message'));
$('bms-form').addEventListener('submit',e=>submitForm(e,'/api/registry/bms','bms-message'));
$('pixels-form').addEventListener('submit',e=>submitForm(e,'/api/registry/pixels','pixels-message'));
$('ad_accounts-form').addEventListener('submit',e=>submitForm(e,'/api/registry/ad_accounts','ad_accounts-message'));
$('checkouts-form').addEventListener('submit',e=>submitForm(e,'/api/registry/checkouts','checkouts-message'));
$('products-form').addEventListener('submit',e=>submitForm(e,'/api/registry/products','products-message',x=>({...x,campaign_ids:x.campaign_ids.split(',').map(v=>v.trim()).filter(Boolean)})));
$('bms-form').elements.id.addEventListener('input',()=>{$('bms-path-hint').textContent='O acesso à Meta é configurado no servidor. Este cadastro não recebe tokens.';});
$('checkouts-form').addEventListener('input',()=>{$('checkouts-path-hint').textContent='O segredo não é conectado nesta etapa. Após a implantação, o administrador provisiona o arquivo protegido e isolado por conta. Não cole a credencial aqui.';});
(async()=>{try{const me=await api('/api/me');showApp(me.user);await load();}catch{showLogin();}})();
