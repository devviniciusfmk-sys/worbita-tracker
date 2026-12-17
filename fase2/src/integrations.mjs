import {FIXTURE} from '../../fase1/local/db.mjs';
import {MOCK_AUTH} from './normalize.mjs';
export function fixtureIntegration(platform,id){
 if(!id)return {id:'unbound',secret:MOCK_AUTH[platform],siteKey:null,account:'FIXTURE-ACCOUNT',products:['FIXTURE-PRODUCT']};
 for(const [name,site] of Object.entries(FIXTURE))if(id===platform+'-'+name)return {id,secret:MOCK_AUTH[platform]+'-'+name,siteKey:site.key,owner:site.owner,account:'FIXTURE-ACCOUNT',products:['FIXTURE-PRODUCT']};
 return null;
}
