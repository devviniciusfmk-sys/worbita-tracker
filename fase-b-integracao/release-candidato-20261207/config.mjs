import {identifier} from './contracts.mjs';

export function loadConfig(config) {
  if (config.metaSend !== false || !Array.isArray(config.integrations)) throw Error('config_insegura');
  const routes = new Map();
  for (const data of config.integrations) {
    const {account, platform, credential, offers} = data;
    const integration = identifier(data.integration);
    const route = '/webhooks/' + platform + '/' + integration;
    identifier(account);
    identifier(credential);
    if (!['hotmart','cakto'].includes(platform) || routes.has(route) ||
        !/^[A-Za-z0-9_-]+$/.test(credential) || !Array.isArray(offers) || !offers.length) {
      throw Error('integracao_invalida');
    }
    const mapped = new Map();
    for (const offer of offers) {
      const offerId = identifier(offer.id);
      const product = identifier(offer.product);
      const url = new URL(offer.sourceUrl);
      if (mapped.has(offerId) || typeof offer.pixel !== 'string' || !/^\d{5,32}$/.test(offer.pixel) ||
          !['single','combined','review'].includes(offer.mode) || url.protocol !== 'https:' ||
          url.username || url.password || url.search || url.hash) throw Error('oferta_invalida');
      mapped.set(offerId, {product, pixel:offer.pixel, sourceUrl:url.href, mode:offer.mode});
    }
    routes.set(route, {account, integration, platform, credential, offers:mapped});
  }
  return routes;
}
