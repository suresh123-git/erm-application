import { Body, Controller, Get, Headers, HttpCode, Module, Param, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { requireIfMatch, setEtag } from '../common/etag.js';
import { ApiZodBody, uuidParam, ZodPipe } from '../common/zod.js';
import { CustomizingModule } from '../customizing/customizing.js';
import { Db } from '../database/db.service.js';
import { CurrentUser, RequirePermission } from '../iam/decorators.js';
import { IamModule } from '../iam/iam.module.js';
import { backtestInput, MODEL_CARD, portfolioCreate, QuantService, runInput, scenarioCreate, scenarioUpdate } from './quant.service.js';

const id = new ZodPipe(uuidParam);
const listQuery = z.object({ riskId: z.string().uuid().optional() });

@ApiTags('Quantification')
@ApiBearerAuth()
@Controller('quant')
export class QuantController {
  constructor(private readonly db: Db, private readonly quant: QuantService) {}

  /** QNT-04: methodology, assumptions and limitations of the engine this server runs. */
  @Get('model')
  @RequirePermission('QUANT', 'DISPLAY', 'any')
  model() {
    return MODEL_CARD;
  }

  @Get('scenarios')
  @RequirePermission('QUANT', 'DISPLAY', 'any')
  list(@CurrentUser() u: string, @Query(new ZodPipe(listQuery)) f: z.infer<typeof listQuery>) {
    return this.db.tx((q) => this.quant.list(q, u, f.riskId));
  }

  @Post('scenarios')
  @ApiZodBody(scenarioCreate)
  @RequirePermission('QUANT', 'CHANGE', 'any')
  create(@CurrentUser() u: string, @Body(new ZodPipe(scenarioCreate)) body: z.infer<typeof scenarioCreate>) {
    return this.db.tx((q) => this.quant.create(q, u, body));
  }

  @Get('scenarios/:id')
  @RequirePermission('QUANT', 'DISPLAY', 'any')
  async get(@CurrentUser() u: string, @Param('id', id) sid: string, @Res({ passthrough: true }) res: Response) {
    const s = await this.db.tx((q) => this.quant.scenario(q, u, sid));
    setEtag(res, s.version);
    return s;
  }

  @Patch('scenarios/:id')
  @ApiZodBody(scenarioUpdate)
  @RequirePermission('QUANT', 'CHANGE', 'any')
  async update(@CurrentUser() u: string, @Param('id', id) sid: string, @Headers('if-match') ifMatch: string | undefined, @Body(new ZodPipe(scenarioUpdate)) body: z.infer<typeof scenarioUpdate>, @Res({ passthrough: true }) res: Response) {
    const s = await this.db.tx((q) => this.quant.update(q, u, sid, requireIfMatch(ifMatch), body));
    setEtag(res, s.version);
    return s;
  }

  @Post('scenarios/:id/approve')
  @HttpCode(200)
  @RequirePermission('QUANT', 'APPROVE', 'any')
  approve(@CurrentUser() u: string, @Param('id', id) sid: string) {
    return this.db.tx((q) => this.quant.approve(q, u, sid));
  }

  @Post('scenarios/:id/retire')
  @HttpCode(200)
  @RequirePermission('QUANT', 'CHANGE', 'any')
  retire(@CurrentUser() u: string, @Param('id', id) sid: string) {
    return this.db.tx((q) => this.quant.retire(q, u, sid));
  }

  @Post('scenarios/:id/runs')
  @ApiZodBody(runInput)
  @RequirePermission('QUANT', 'RUN', 'any')
  run(@CurrentUser() u: string, @Param('id', id) sid: string, @Body(new ZodPipe(runInput)) body: z.infer<typeof runInput>) {
    return this.db.tx((q) => this.quant.run(q, u, sid, body));
  }

  @Get('scenarios/:id/runs')
  @RequirePermission('QUANT', 'DISPLAY', 'any')
  runs(@CurrentUser() u: string, @Param('id', id) sid: string) {
    return this.db.tx((q) => this.quant.runs(q, u, sid));
  }

  @Post('scenarios/:id/backtest')
  @HttpCode(200)
  @ApiZodBody(backtestInput)
  @RequirePermission('QUANT', 'RUN', 'any')
  backtest(@CurrentUser() u: string, @Param('id', id) sid: string, @Body(new ZodPipe(backtestInput)) body: z.infer<typeof backtestInput>) {
    return this.db.tx((q) => this.quant.backtest(q, u, sid, body));
  }

  @Post('runs/:id/reproduce')
  @HttpCode(200)
  @RequirePermission('QUANT', 'RUN', 'any')
  reproduce(@CurrentUser() u: string, @Param('id', id) rid: string) {
    return this.db.tx((q) => this.quant.reproduce(q, u, rid));
  }

  @Get('portfolios')
  @RequirePermission('QUANT', 'DISPLAY', 'any')
  portfolios() {
    return this.db.tx((q) => this.quant.listPortfolios(q));
  }

  @Post('portfolios')
  @ApiZodBody(portfolioCreate)
  @RequirePermission('QUANT', 'CHANGE', 'any')
  createPortfolio(@CurrentUser() u: string, @Body(new ZodPipe(portfolioCreate)) body: z.infer<typeof portfolioCreate>) {
    return this.db.tx((q) => this.quant.createPortfolio(q, u, body));
  }

  @Get('portfolios/:id')
  @RequirePermission('QUANT', 'DISPLAY', 'any')
  portfolio(@CurrentUser() u: string, @Param('id', id) pid: string) {
    return this.db.tx((q) => this.quant.portfolio(q, u, pid));
  }

  @Post('portfolios/:id/runs')
  @ApiZodBody(runInput)
  @RequirePermission('QUANT', 'RUN', 'any')
  runPortfolio(@CurrentUser() u: string, @Param('id', id) pid: string, @Body(new ZodPipe(runInput)) body: z.infer<typeof runInput>) {
    return this.db.tx((q) => this.quant.runPortfolio(q, u, pid, body));
  }
}

@Module({ imports: [IamModule, CustomizingModule], controllers: [QuantController], providers: [QuantService] })
export class QuantModule {}
