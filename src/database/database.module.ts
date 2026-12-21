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
        new pg.Pool({
          connectionString: c.DATABASE_URL,
          max: c.DB_POOL_MAX,
          application_name: 'erm-api',
          // Server-side limits: a runaway query, a lock wait or a forgotten open transaction is cut off
          // instead of holding a connection and starving everyone else.
          statement_timeout: c.DB_STATEMENT_TIMEOUT_MS,
          lock_timeout: c.DB_LOCK_TIMEOUT_MS,
          idle_in_transaction_session_timeout: c.DB_IDLE_TX_TIMEOUT_MS,
          // Waiting longer than this for a free connection means overload: fail fast with 503.
          connectionTimeoutMillis: c.DB_CONNECT_TIMEOUT_MS,
        }),
    },
    Db,
  ],
  exports: [Db, PG_POOL],
})
export class DatabaseModule {}
