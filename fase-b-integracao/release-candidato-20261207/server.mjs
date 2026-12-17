import {readFile, realpath, stat} from 'node:fs/promises';
import {join} from 'node:path';
import {loadConfig} from './config.mjs';
import {openStore} from './store.mjs';
import {createReceiverServer} from './receiver.mjs';

if (process.env.META_SEND && process.env.META_SEND !== 'false') throw Error('envio_meta_desligado');
process.umask(0o077);
const state = await realpath(process.env.TRACKER_CANDIDATE_STATE);
if ((await stat(state)).mode & 0o077) throw Error('diretorio_de_estado_deve_ser_privado');
const routes = loadConfig(JSON.parse(await readFile(process.env.TRACKER_CANDIDATE_CONFIG, 'utf8')));
for (const route of routes.values()) {
  const path = join(process.env.CREDENTIALS_DIRECTORY, route.credential);
  if ((await stat(path)).mode & 0o077) throw Error('credencial_deve_ser_privada');
  route.secret = (await readFile(path, 'utf8')).trim();
  if (!route.secret) throw Error('credencial_ausente');
}
const db = openStore(join(state, 'candidate.sqlite'));
const port = Number(process.env.TRACKER_CANDIDATE_PORT ?? 19596);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('porta_invalida');
const server = createReceiverServer({routes, db});
server.listen(port, '127.0.0.1');
process.on('SIGTERM', () => server.close(() => db.close()));
