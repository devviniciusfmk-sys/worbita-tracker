import {createWebhookHandler} from '../../fase2/src/handler.mjs';
// Registry lookup is injected by server code (e.g. Vault + integration table).
// No fallback to demo credentials. Normalization still accepts FIXTURE orders only.
export function createScopedWebhookHandler(db,{resolveIntegration}={}){
 if(typeof resolveIntegration!=='function')throw Error('integration_resolver_required');
 return createWebhookHandler(db,{resolveIntegration});
}
