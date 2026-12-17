// Manual entry point for the isolated Phase B source. The receiver never imports it.
import {secretFromFile} from '../../fase3/src/meta-capi.mjs';

const businessId = 'SEU_BUSINESS_ID';
const dedicatedName = 'TESTE-RASTREADOR';
const pixelId = process.env.META_PIXEL_ID;
const testCode = process.env.META_TEST_EVENT_CODE;

try {
  if (process.env.META_TEST_SEND !== 'authorized-test-only' ||
      !/^\d{5,30}$/.test(pixelId || '') ||
      !/^TEST[A-Za-z0-9_-]+$/.test(testCode || '') ||
      !process.env.TRACKER_META_DATA || !process.env.META_EVENT_FILE || !process.env.META_APPROVED_ORDER_ID) {
    throw Error('configuracao_de_teste_incompleta');
  }
  const version = process.env.META_API_VERSION || 'v26.0';
  if (!/^v\d+\.0$/.test(version)) throw Error('versao_meta_invalida');

  const token = await secretFromFile(process.env.META_ACCESS_TOKEN_FILE);
  if (!token || /[\r\n]/.test(token)) throw Error('credencial_meta_invalida');
  const url = new URL(`https://graph.facebook.com/${version}/${pixelId}`);
  url.searchParams.set('fields', 'id,name,owner_business');
  const response = await fetch(url, {
    headers: {Authorization:`Bearer ${token}`},
    redirect: 'error',
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw Error('fonte_meta_inacessivel');
  const pixel = await response.json();
  if (pixel.id !== pixelId || pixel.name !== dedicatedName || pixel.owner_business?.id !== businessId) {
    throw Error('fonte_fora_da_homologacao');
  }

  await import('../../fase3/src/meta-test-runner.mjs');
} catch (error) {
  const expected = new Set([
    'configuracao_de_teste_incompleta', 'versao_meta_invalida', 'credencial_meta_invalida',
    'fonte_meta_inacessivel', 'fonte_fora_da_homologacao'
  ]);
  console.error(expected.has(error.message) ? error.message : 'pre_validacao_meta_indisponivel');
  process.exitCode = 1;
}
