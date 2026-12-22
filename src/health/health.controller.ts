import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Db } from '../database/db.service.js';
import { Public } from '../iam/decorators.js';

@ApiTags('Health')
@Public()
@Controller('health')
export class HealthController {
  constructor(private readonly db: Db) {}

  @Get()
  async health(@Res({ passthrough: true }) res: Response) {
    const db = await this.db.ping().catch(() => false);
    if (!db) res.status(HttpStatus.SERVICE_UNAVAILABLE);
    return { status: db ? 'ok' : 'degraded', db };
  }
}
