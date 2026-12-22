import { Global, Module } from '@nestjs/common';
import pg from 'pg';
import { APP_CONFIG, AppConfig, clusterUrls } from '../common/config.js';
import { ClusterPools, Db, PG_CLUSTERS, PG_POOL } from './db.service.js';

const poolFor = (c: AppConfig, url: string, name: string) =>
  new pg.Pool({
    connectionString: url,
    max: c.DB_POOL_MAX,
    application_name: name === 'shared' ? 'erm-api' : `erm-api:${name}`,
    // Server-side limits: a runaway query, a lock wait or a forgotten open transaction is cut off
    // instead of holding a connection and starving everyone else.
    statement_timeout: c.DB_STATEMENT_TIMEOUT_MS,
    lock_timeout: c.DB_LOCK_TIMEOUT_MS,
    idle_in_transaction_session_timeout: c.DB_IDLE_TX_TIMEOUT_MS,
    // Waiting longer than this for a free connection means overload: fail fast with 503.
    connectionTimeoutMillis: c.DB_CONNECT_TIMEOUT_MS,
  });

@Global()
@Module({
  providers: [
    { provide: PG_POOL, inject: [APP_CONFIG], useFactory: (c: AppConfig) => poolFor(c, c.DATABASE_URL, 'shared') },
    // Dedicated databases (ENT-01): DB_CLUSTERS names them, DATABASE_URL__<NAME> holds each address.
    {
      provide: PG_CLUSTERS,
      inject: [APP_CONFIG],
      useFactory: (c: AppConfig): ClusterPools => new Map(Object.entries(clusterUrls(c)).map(([n, url]) => [n, poolFor(c, url, n)])),
    },
    Db,
  ],
  exports: [Db, PG_POOL, PG_CLUSTERS],
})
export class DatabaseModule {}
