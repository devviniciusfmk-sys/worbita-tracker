import {createServer} from 'node:http';
import {authorized, normalize, summarize} from './contracts.mjs';
import {record} from './store.mjs';

export const maxBytes = 256 * 1024;

export function makeReceiver({routes, db, now = Date.now}) {
  return function receive(path, headers, raw) {
    const route = routes.get(path);
    if (!route) return {status:404, state:'rota_inexistente'};
    if (raw.length > maxBytes) return {status:413, state:'limite_excedido'};
    const received = now();
    if (!authorized(route.platform, headers, raw, route.secret, received)) {
      return {status:401, state:'webhook_nao_autenticado'};
    }
    let notice;
    try {
      notice = normalize(route.platform, JSON.parse(raw.toString('utf8')));
    } catch {
      return {status:422, state:'contrato_invalido'};
    }
    if (!notice) return {status:200, state:'evento_ignorado'};
    try {
      const summary = summarize(route.platform, notice, route.offers);
      return {status:200, state:record(db, route, notice, summary, received)};
    } catch {
      return {status:503, state:'persistencia_indisponivel'};
    }
  };
}

function send(response, status, body) {
  response.writeHead(status, {'Content-Type':'application/json', 'Cache-Control':'no-store',
    'X-Content-Type-Options':'nosniff', 'X-Robots-Tag':'noindex, nofollow'}).end(JSON.stringify(body));
}

export function createReceiverServer(context) {
  const receive = makeReceiver(context);
  return createServer({requestTimeout:8000, headersTimeout:5000}, async (request, response) => {
    if (request.method === 'GET' && request.url === '/healthz') {
      return send(response, 200, {ok:true, stage:'isolated-candidate', metaSend:false, routes:context.routes.size});
    }
    if (request.method !== 'POST' || !context.routes.has(request.url)) {
      return send(response, 404, {state:'rota_inexistente'});
    }
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] || '')) {
      return send(response, 415, {state:'tipo_invalido'});
    }
    const chunks = [];
    let size = 0;
    try {
      for await (const chunk of request) {
        size += chunk.length;
        if (size > maxBytes) {
          response.setHeader('Connection', 'close');
          return send(response, 413, {state:'limite_excedido'});
        }
        chunks.push(chunk);
      }
      const {status, state} = receive(request.url, new Headers(request.headers), Buffer.concat(chunks));
      return send(response, status, {state});
    } catch {
      if (!response.destroyed) return send(response, 400, {state:'requisicao_invalida'});
    }
  });
}
