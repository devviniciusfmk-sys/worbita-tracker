const $=id=>document.getElementById(id);
let registry;
const errors={login_invalido:'E-mail ou senha incorretos.',login_required:'Entre novamente para continuar.',invalid_registration:'Confira os campos e os vínculos selecionados.',invalid_site:'Informe um nome e um domínio público válido.',invalid_campaigns:'Use IDs de campanha numéricos, sem repetição.',vinculo_invalido:'Uma das referências não existe nesta conta.',cadastro_duplicado:'Já existe um cadastro com esse identificador.',formato_invalido:'O formulário enviado está inválido.',tente_mais_tarde:'Muitas tentativas. Aguarde um minuto.'};

function status(id,text,state=''){const el=$(id);el.textContent=text;el.dataset.state=state;}
async function api(path,data){const r=await fetch(path,{method:data===undefined?'GET':'POST',credentials:'same-origin',headers:data===undefined?{}:{'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});const d=await r.json().catch(()=>({}));if(!r.ok)throw Error(errors[d.error]||'Não foi possível concluir o cadastro. Confira os campos e tente novamente.');return d;}
function showLogin(message=''){$('app').hidden=true;$('signin').hidden=false;status('login-message',message,message?'error':'');}
function showApp(user){$('signin').hidden=true;$('app').hidden=false;$('account-email').textContent=user;}
function makeTable(id,headers,rows,empty){const table=$(id),head=document.createElement('thead'),hr=head.insertRow();for(const h of headers){const th=document.createElement('th');th.scope='col';th.textContent=h;hr.append(th);}const body=document.createElement('tbody');if(!rows.length){const tr=body.insertRow(),td=tr.insertCell();td.colSpan=headers.length;td.className='empty-row';td.textContent=empty;}
for(const row of rows){const tr=body.insertRow();for(const value of row){const td=tr.insertCell();td.textContent=value??'—';}}table.replaceChildren(head,body);}
function labelOf(type,id){const row=registry[type].find(x=>x.id===id);return row?.name||row?.platform&&`${row.platform} · ${row.id}`||row?.domain||id||'—';}
function fillSelect(select,type,placeholder){const current=select.value,rows=registry[type]||[];select.replaceChildren(new Option(placeholder,''),...rows.map(row=>new Option(type==='sites'?`${row.name} · ${row.domain}`:type==='pixels'||type==='ad_accounts'?`${row.id} · ${labelOf('bms',row.bm_id)}`:labelOf(type,row.id),row.id)));if(rows.some(x=>x.id===current))select.value=current;}
function setStatus(id,txt){status(id,txt,'success');setTimeout(()=>{if($(id).textContent===txt)status(id,'');},4500);}
function draw(){
 makeTable('sites-table',['Site / LP','Domínio','Eventos'],registry.sites.map(s=>[s.name,s.domain,'Ainda não conectados']), 'Nenhum site cadastrado. Adicione sua primeira LP acima.');
 makeTable('accounts-table',['Tipo','Identificador','Vínculo','Conexão'],[
  ...registry.bms.map(x=>['BM',x.name,x.id,x.credential_pending?'Credencial pendente':'Sem credencial']),
  ...registry.pixels.map(x=>['Pixel',x.id,labelOf('bms',x.bm_id),x.test_event_code?'Código de teste salvo':'Sem código de teste']),
  ...registry.ad_accounts.map(x=>['Conta de anúncios',x.id,labelOf('bms',x.bm_id),'Leitura pendente']),
  ...registry.checkouts.map(x=>['Checkout',x.id,x.platform,x.credential_pending?'Credencial pendente':'Sem credencial'])
 ],'Nenhuma conta cadastrada. Comece pela BM.');
 makeTable('products-table',['Produto','LP','Plataforma / ID do produto','Checkout','Pixel','Conta / BM','Campanhas','Estado'],registry.products.map(p=>[
  p.name+' · '+p.id,labelOf('sites',p.site_id),p.platform_product_id,labelOf('checkouts',p.checkout_id),p.pixel_id,p.ad_account_id+' · '+labelOf('bms',p.bm_id),registry.campaigns.filter(c=>c.product_id===p.id).map(c=>c.campaign_id).join(', ')||'Sem vínculo','Aguardando conexão'
 ]),'Nenhum produto cadastrado. Cadastre os vínculos de site, contas e checkout primeiro.');
 for(const name of ['bm_id'])document.querySelectorAll(`#pixels-form [name="${name}"],#ad_accounts-form [name="${name}"],#products-form [name="${name}"]`).forEach(el=>fillSelect(el,'bms','Selecione a BM'));
 fillSelect($('products-form').elements.site_id,'sites','Cadastre um site primeiro');
 fillSelect($('products-form').elements.checkout_id,'checkouts','Cadastre um checkout');
 fillSelect($('products-form').elements.pixel_id,'pixels','Cadastre um Pixel');
 fillSelect($('products-form').elements.ad_account_id,'ad_accounts','Cadastre uma conta');
 $('bms-path-hint').textContent='O token não é conectado nesta etapa. Após a implantação, o administrador provisiona o arquivo protegido e isolado por conta.';
}
async function load(){registry=await api('/api/registry');draw();}
async function submitForm(event,path,id,transform=x=>x){event.preventDefault();const form=event.currentTarget,button=event.submitter;button.disabled=true;status(id,'Salvando…');try{await api(path,transform(Object.fromEntries(new FormData(form))));await load();form.reset();setStatus(id,'Cadastro salvo.');}catch(e){status(id,e.message,'error');}finally{button.disabled=false;}}

$('login-form').addEventListener('submit',async event=>{event.preventDefault();const button=event.submitter;button.disabled=true;status('login-message','Entrando…');try{const d=Object.fromEntries(new FormData(event.currentTarget));await api('/login',d);const me=await api('/api/me');showApp(me.user);await load();}catch(e){status('login-message',e.message,'error');}finally{button.disabled=false;}});
$('logout').addEventListener('click',async()=>{try{await api('/logout',{});}finally{showLogin();}});
$('site-form').addEventListener('submit',e=>submitForm(e,'/api/registry/sites','site-message'));
$('bms-form').addEventListener('submit',e=>submitForm(e,'/api/registry/bms','bms-message'));
$('pixels-form').addEventListener('submit',e=>submitForm(e,'/api/registry/pixels','pixels-message'));
$('ad_accounts-form').addEventListener('submit',e=>submitForm(e,'/api/registry/ad_accounts','ad_accounts-message'));
$('checkouts-form').addEventListener('submit',e=>submitForm(e,'/api/registry/checkouts','checkouts-message'));
$('products-form').addEventListener('submit',e=>submitForm(e,'/api/registry/products','products-message',x=>({...x,campaign_ids:x.campaign_ids.split(',').map(v=>v.trim()).filter(Boolean)})));
$('bms-form').elements.id.addEventListener('input',()=>{$('bms-path-hint').textContent='O token não é conectado nesta etapa. Após a implantação, o administrador provisiona o arquivo protegido e isolado por conta.';});
$('checkouts-form').addEventListener('input',()=>{$('checkouts-path-hint').textContent='O segredo não é conectado nesta etapa. Após a implantação, o administrador provisiona o arquivo protegido e isolado por conta. Não cole a credencial aqui.';});
(async()=>{try{const me=await api('/api/me');showApp(me.user);await load();}catch{showLogin();}})();
