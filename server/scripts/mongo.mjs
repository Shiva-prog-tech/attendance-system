// npm run mongo: start the POC's private MongoDB (server/.data/db) on 127.0.0.1:27017,
// or say so if one is already running there. Stop it with: npm run mongo -- --stop
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { connect } from 'node:net';

const HOST = '127.0.0.1';
const PORT = 27017;
const DB = '.data/db';

const portOpen = () =>
  new Promise((resolve) => {
    const s = connect({ host: HOST, port: PORT });
    s.setTimeout(1000);
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('timeout', () => { s.destroy(); resolve(false); });
    s.once('error', () => resolve(false));
  });

if (process.argv.includes('--stop')) {
  const r = spawnSync('mongod', ['--dbpath', DB, '--shutdown'], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}

if (await portOpen()) {
  console.log(`MongoDB is already running on ${HOST}:${PORT}. Nothing to do.`);
  process.exit(0);
}

mkdirSync(DB, { recursive: true });
const r = spawnSync('mongod', ['--dbpath', DB, '--bind_ip', HOST, '--port', String(PORT), '--logpath', '.data/mongod.log', '--fork'], { stdio: 'inherit' });
if (r.error) {
  console.error(r.error.code === 'ENOENT' ? 'mongod was not found. Install MongoDB 8 and put mongod on the PATH.' : r.error.message);
  process.exit(1);
}
if (r.status !== 0) console.error('MongoDB did not start. The reason is at the end of server/.data/mongod.log');
process.exit(r.status ?? 1);
