import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { SwaggerModule } from '@nestjs/swagger';
import type { Server } from 'node:http';
import { buildOpenApi, createApp } from './bootstrap.js';
import { loadConfig } from './common/config.js';

const config = loadConfig();
const app = await createApp(config);
if (config.NODE_ENV !== 'production') SwaggerModule.setup('docs', app, buildOpenApi(app));
await app.listen(config.PORT);
const server = app.getHttpServer() as Server;
// Slow clients cannot hold sockets open forever; keep-alive outlives typical load-balancer idle
// timeouts (60 s), so the balancer, not the API, closes idle connections.
server.requestTimeout = config.HTTP_REQUEST_TIMEOUT_MS;
server.headersTimeout = 30_000;
server.keepAliveTimeout = 65_000;
const log = new Logger('Main');
log.log(`ERM API listening on :${config.PORT} (auth: ${config.AUTH_MODE}, jobs: ${config.JOBS_ENABLED ? 'on' : 'off'})`);
// Last-resort handlers: log, then exit so the orchestrator restarts a clean process.
process.on('unhandledRejection', (err) => log.error({ msg: 'unhandled rejection', err: err instanceof Error ? err.stack : String(err) }));
process.on('uncaughtException', (err) => {
  log.error({ msg: 'uncaught exception, exiting', err: err.stack });
  process.exit(1);
});
