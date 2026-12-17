import {readFile, rename, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {approvedTestEvent} from '../../fase3/src/meta-approved-test.mjs';
import {createMetaSender, secretFromFile} from '../../fase3/src/meta-capi.mjs';

const pixelId = 'SEU_PIXEL_ID';
const endpoint = 'https://graph.facebook.com/v26.0/' + pixelId;
const sourceUrl = 'https://staging-tracker.example.com/';
const platforms = ['hotmart', 'cakto'];

export async function startMetaTest({run, credentialsDirectory, receipts, fetchImpl = fetch}) {
  if (!/^auto-[a-z0-9-]{4,32}$/.test(run) || !credentialsDirectory) throw Error('meta_test_config');
  const token = await secretFromFile(join(credentialsDirectory, 'meta-token'));
  const testEventCode = await secretFromFile(join(credentialsDirectory, 'meta-test-code'));
  if (!token || /[\r\n]/.test(token)) throw Error('meta_test_token');
  const send = createMetaSender({pixelId, testEventCode, resolveSecret: () => token, enabled: true, fetchImpl});
  const probe = await fetchImpl(endpoint + '?fields=id,name,owner_business', {
    headers: {Authorization: 'Bearer ' + token},
    redirect: 'error',
    signal: AbortSignal.timeout(7000)
  });
  if (!probe.ok) throw Error('meta_test_source_unavailable');
  const source = await probe.json();
  if (source.id !== pixelId || source.name !== 'TESTE-RASTREADOR' || source.owner_business?.id !== 'SEU_BUSINESS_ID') {
    throw Error('meta_test_source_mismatch');
  }

  async function read(path) {
    try {
      return JSON.parse(await readFile(path, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }

  let busy = false;
  async function tick() {
    if (busy) return;
    busy = true;
    try {
      for (const platform of platforms) {
        const receipt = await read(join(receipts, platform + '.json'));
        if (!receipt) continue;
        const output = join(receipts, platform + '.meta.json');
        const prior = await read(output);
        if (prior && (prior.state !== 'retry' || prior.attempts >= 3 || prior.retryAfter > Date.now())) continue;
        if (receipt.plataforma !== platform || receipt.rodada !== run ||
            receipt.ambiente !== 'homologacao' || !/^[a-f0-9]{64}$/.test(receipt.id)) throw Error('meta_test_receipt');
        const orderId = 'FIXTURE-' + run + '-' + receipt.id;
        const event = approvedTestEvent({
          order: {platform, platform_order_id: orderId, status: 'approved',
            approved_at: receipt.recebidoEm, amount_minor: receipt.valorCentavos, currency: receipt.moeda},
          sourceUrl,
          matching: {em: 'test+' + platform + '@example.com'},
          consent: true
        }, {approvedOrderId: orderId});
        const response = await send(event);
        const attempts = (prior?.attempts || 0) + 1;
        const result = {
          ...response, attempts, pixelId, eventId: event.event_id, receiptId: receipt.id,
          processedAt: new Date().toISOString(),
          ...(response.state === 'retry' ? {retryAfter: Date.now() + 5000 * attempts} : {})
        };
        await writeFile(output + '.tmp', JSON.stringify(result) + '\n', {mode: 0o600});
        await rename(output + '.tmp', output);
      }
    } finally {
      busy = false;
    }
  }

  const timer = setInterval(() => tick().catch(() => console.error('meta_test_processing_error')), 1000);
  timer.unref();
  return {pixelId, tick, stop: () => clearInterval(timer)};
}
