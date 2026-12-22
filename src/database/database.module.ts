import { Global, Module } from '@nestjs/common';
import pg from 'pg';
import { APP_CONFIG, AppConfig } from '../common/config.js';
import { Db, PG_POOL } from './db.service.js';

@Global()
@Module({
  providers: [
    {
      provide: PG_POOL,
      inject: [APP_CONFIG],
      useFactory: (c: AppConfig) =>
        new pg.Pool({ connectionString: c.DATABASE_URL, max: c.DB_POOL_MAX, application_name: 'erm-api' }),
    },
    Db,
  ],
  exports: [Db],
})
export class DatabaseModule {}
