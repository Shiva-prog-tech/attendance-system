import mongoose from 'mongoose';

import { createApp } from './app.js';
import { config } from './config.js';
import { phoneAccess } from './lib/phoneAccess.js';

// A real server, or one reachable from the internet (PUBLIC_URL), must not run with the documented demo password.
if ((config.isProduction || config.publicUrl) && config.adminPassword === 'admin123') {
  console.error('Refusing to start: set ADMIN_PASSWORD to your own password (in server/.env, or in the host\'s settings). See docs/08-deploy.md.');
  process.exit(1);
}

await mongoose.connect(config.mongoUrl, { serverSelectionTimeoutMS: 5000 });
await mongoose.connection.syncIndexes();

const app = createApp();
app.listen(config.port, config.host, () => {
  console.log(`IMS Attendance POC server on http://localhost:${config.port}`);
  console.log(`  dashboard   http://localhost:${config.port}/   (sign in: ${config.adminEmail})`);
  console.log(`  database    ${config.mongoUrl.replace(/\/\/[^@]*@/, '//***@')}`);
  console.log(`  demo mode   ${config.demoMode ? 'on (simulate arrivals from the dashboard)' : 'off (real check-ins only)'}`);
  // The address students type into the app, and anything that still blocks phones (Windows + WSL).
  void phoneAccess(config, true).then((a) => {
    console.log(`  phone app   server address ${a.address ?? '(no Wi-Fi address found)'}${a.ready === false ? '  - phones cannot connect yet:' : ''}`);
    for (const c of a.checks.filter((x) => !x.ok)) console.log(`                - ${c.detail}`);
  });
});
