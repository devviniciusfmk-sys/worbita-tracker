import {createServer} from 'node:http';
import {link, mkdir, mkdtemp, readFile, readdir, rmdir, unlink, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {authorized, hash, normalize} from '../../fase2/src/normalize.mjs';

const port = Number(process.env.TRACKER_HOMOLOG_PORT || 19594);
const expectedHost = process.env.TRACKER_HOMOLOG_HOST;
const state = process.env.STATE_DIRECTORY;
if (!expectedHost || !state || !process.env.CREDENTIALS_DIRECTORY && process.env.TRACKER_HOMOLOG_CREDENTIALS_REQUIRED === '1') {
  throw Error('configuracao_de_homologacao_incompleta');
}
const credentials = new Map();
const routes = new Map([['/webhooks/hotmart', 'hotmart'], ['/webhooks/cakto', 'cakto']]);
const testProducts = new Map([
  ['hotmart', process.env.TRACKER_HOMOLOG_HOTMART_PRODUCT],
  ['cakto', process.env.TRACKER_HOMOLOG_CAKTO_PRODUCT]
]);
const hotmartSample = process.env.TRACKER_HOMOLOG_HOTMART_SAMPLE;
const caktoSample = process.env.TRACKER_HOMOLOG_CAKTO_SAMPLE;
for (const platform of routes.values()) {
  if (!process.env.CREDENTIALS_DIRECTORY) continue;
  try {
    const secret = (await readFile(join(process.env.CREDENTIALS_DIRECTORY, platform), 'utf8')).trim();
    if (secret) credentials.set(platform, secret);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}
const run = process.env.TRACKER_HOMOLOG_META_RUN;
if (run && (!/^auto-[a-z0-9-]{4,32}$/.test(run) ||
    routes.size !== credentials.size || !/^[a-f0-9]{64}$/.test(hotmartSample || '') || !caktoSample)) {
  throw Error('configuracao_de_teste_automatico_incompleta');
}
const receipts = join(state, run || 'receipts');
await mkdir(receipts, {recursive: true, mode: 0o700});
if (run) {
  const {startMetaTest} = await import('./meta-auto.mjs');
  await startMetaTest({run, credentialsDirectory: process.env.CREDENTIALS_DIRECTORY, receipts});
}

async function persistReceipt(name, record) {
  if (!run) return writeFile(join(receipts, name), JSON.stringify(record) + '\n', {flag:'wx', mode:0o600});
  const temporary = await mkdtemp(join(receipts, '.incoming-'));
  const file = join(temporary, 'record');
  try {
    await writeFile(file, JSON.stringify(record) + '\n', {flag:'wx', mode:0o600});
    await link(file, join(receipts, name));
  } finally {
    await unlink(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await rmdir(temporary);
  }
}

function send(response, code, body) {
  response.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex, nofollow'
  }).end(JSON.stringify(body));
}

const server = createServer(async (request, response) => {
  if (request.headers.host !== expectedHost) return send(response, 421, {erro:'host_incorreto'});
  if (request.method === 'GET' && request.url === '/healthz') {
    return send(response, 200, {ambiente:'homologacao', ok:true});
  }
  if (request.method === 'GET' && request.url === '/painel') {
    try {
      const files = await readdir(receipts);
      const records = await Promise.all(files.filter(file => run ? /^(hotmart|cakto)\.json$/.test(file) : /^[a-f0-9]{64}\.json$/.test(file))
        .map(async file => JSON.parse(await readFile(join(receipts, file), 'utf8'))));
      const deliveries = run ? await Promise.all(files.filter(file => /^(hotmart|cakto)\.meta\.json$/.test(file))
        .map(async file => ({plataforma:file.split('.')[0], ...JSON.parse(await readFile(join(receipts, file), 'utf8'))}))) : undefined;
      return send(response, 200, {ambiente:'homologacao', vendasDeTeste:records, entregasMeta:deliveries});
    } catch {
      return send(response, 503, {erro:'painel_indisponivel'});
    }
  }
  const platform = routes.get(request.url);
  if (!platform || request.method !== 'POST') return send(response, 404, {erro:'rota_inexistente'});
  const secret = credentials.get(platform);
  if (!secret) return send(response, 503, {erro:'credencial_de_homologacao_ausente'});
  const parts = [];
  let size = 0;
  try {
    for await (const chunk of request) {
      size += chunk.length;
      if (size > 8192) return send(response, 413, {erro:'limite_excedido'});
      parts.push(chunk);
    }
    const raw = Buffer.concat(parts);
    if (!authorized(platform, new Headers(request.headers), raw, Date.now(), secret)) {
      console.info('aviso_nao_autenticado', platform, platform === 'cakto' && Boolean(request.headers['x-cakto-signature']));
      return send(response, 401, {erro:'aviso_nao_autenticado'});
    }
    let order;
    try {
      const payload = JSON.parse(raw.toString('utf8'));
      const product = testProducts.get(platform);
      if ((product || run) && platform === 'hotmart') {
        const purchase = payload.data?.purchase;
        const sampleId = String(payload.data?.product?.id ?? '');
        const sampleFingerprint = hash(JSON.stringify([sampleId, payload.data?.product?.name, purchase?.transaction]));
        if (payload.event !== 'PURCHASE_APPROVED' ||
            (sampleFingerprint !== hotmartSample && (run || sampleId !== product))) {
          console.info('hotmart_amostra', payload.event === 'PURCHASE_APPROVED', sampleFingerprint,
            typeof purchase?.transaction, payload.version === '2.0.0');
          throw Error('produto_de_homologacao_divergente');
        }
        if (typeof purchase?.transaction !== 'string' || !purchase.transaction) throw Error('transacao_ausente');
        purchase.transaction = 'FIXTURE-HOTMART-' + hash(purchase.transaction);
      } else if ((product || run) && platform === 'cakto') {
        const sampleId = String(payload.data?.product?.id ?? '');
        if (payload.event !== 'purchase_approved' || Array.isArray(payload.data) ||
            (sampleId !== caktoSample && (run || sampleId !== product))) {
          throw Error('produto_de_homologacao_divergente');
        }
        if (typeof payload.data.id !== 'string' || !payload.data.id) throw Error('transacao_ausente');
        payload.data.id = 'FIXTURE-CAKTO-' + hash(payload.data.id);
      }
      const orders = normalize(platform, payload);
      if (orders.length !== 1 || orders[0].status !== 'approved') throw Error('fora_do_teste');
      [order] = orders;
    } catch (error) {
      console.info('aviso_recusado', platform, ['produto_de_homologacao_divergente', 'transacao_ausente', 'hotmart_version', 'currency', 'date', 'timezone', 'approval_amount'].includes(error.message) ? error.message : 'formato');
      return send(response, 422, {erro:'pedido_ficticio_aprovado_exigido'});
    }
    const id = hash(JSON.stringify([platform, order.orderId]));
    const record = {plataforma:platform, id, valorCentavos:order.amountMinor, moeda:order.currency, ambiente:'homologacao', recebidoEm:new Date().toISOString(), ...(run ? {rodada:run} : {})};
    try {
      await persistReceipt((run ? platform : id) + '.json', record);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const existing = run && JSON.parse(await readFile(join(receipts, platform + '.json'), 'utf8'));
      if (existing && existing.id !== id) return send(response, 409, {erro:'amostra_diferente_na_mesma_rodada'});
      return send(response, 200, {resultado:'reenvio', id});
    }
    return send(response, 201, {resultado:'pedido_ficticio_registrado', id});
  } catch {
    return send(response, 503, {erro:'processamento_indisponivel'});
  }
});
server.requestTimeout = 8000;
server.headersTimeout = 5000;
server.listen(port, '127.0.0.1');
