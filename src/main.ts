import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { SwaggerModule } from '@nestjs/swagger';
import { buildOpenApi, createApp } from './bootstrap.js';
import { loadConfig } from './common/config.js';

const config = loadConfig();
const app = await createApp(config);
if (config.NODE_ENV !== 'production') SwaggerModule.setup('docs', app, buildOpenApi(app));
await app.listen(config.PORT);
new Logger('Main').log(`ERM API listening on :${config.PORT} (auth: ${config.AUTH_MODE})`);
