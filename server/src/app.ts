import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import express, { type NextFunction, type Request, type Response } from 'express';
import mongoose from 'mongoose';

import { config } from './config.js';
import { HttpError, asyncHandler, reply } from './lib/http.js';
import { adminRouter } from './routes/admin.js';
import { beaconRouter } from './routes/beacon.js';
import { getSettings } from './services/settings.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', false);
  app.use(express.json({ limit: '16kb' }));

  app.get('/api/health', (_req, res) => {
    reply(res, 200, 'ok', { db: mongoose.connection.readyState === 1 ? 'up' : 'down', time: new Date().toISOString() });
  });
  // What the sign-in screen may show before anyone signs in.
  app.get(
    '/api/public/info',
    asyncHandler(async (_req, res) => {
      const usingDefaults = config.adminPassword === 'admin123';
      reply(res, 200, 'ok', {
        schoolName: (await getSettings()).schoolName,
        demoMode: config.demoMode,
        demoLogin: config.demoMode && usingDefaults ? { email: config.adminEmail, password: config.adminPassword } : null,
      });
    }),
  );
  app.use('/api/v1/beacon', beaconRouter); // phone app
  app.use('/api/v1/admin', adminRouter); // staff dashboard
  app.use('/api', (_req, res) => reply(res, 404, 'Not found'));

  // The built dashboard (dashboard/dist), when present: one port serves everything.
  const dist = fileURLToPath(new URL('../../dashboard/dist', import.meta.url));
  if (existsSync(dist)) {
    app.use(express.static(dist, { index: false, maxAge: '1h' }));
    app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile('index.html', { root: dist, maxAge: 0 }));
  } else {
    // API-only deployment (e.g. Render, with the dashboard on Vercel): say what this is instead of "Cannot GET /".
    app.get('/', (_req, res) =>
      reply(res, 200, 'IMS Attendance API is running. The staff dashboard is deployed separately.', { health: '/api/health', phoneApi: '/api/v1/beacon' }),
    );
  }

  // Errors: validation and known failures keep the envelope; anything else is a 500 without details.
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) return reply(res, err.status, err.message, err.data);
    if (err instanceof SyntaxError && 'body' in err) return reply(res, 400, 'Body must be valid JSON');
    console.error(err);
    reply(res, 500, 'Something went wrong on the server');
  });
  return app;
}
