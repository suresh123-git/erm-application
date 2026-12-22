import { Body, Controller, Delete, Get, Module, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { ApiZodBody, uuidParam, ZodPipe } from '../common/zod.js';
import { Db } from '../database/db.service.js';
import { CurrentUser, RequirePermission } from '../iam/decorators.js';
import { IamModule } from '../iam/iam.module.js';
import { bowtieItemInput, bowtieItemUpdate, relationInput, relationKey, RiskGraphService } from './graph.service.js';

const id = new ZodPipe(uuidParam);
const depthQuery = z.object({ depth: z.coerce.number().int().min(1).max(5).default(2) });

@ApiTags('Risk graph')
@ApiBearerAuth()
@Controller()
export class RiskGraphController {
  constructor(private readonly db: Db, private readonly graph: RiskGraphService) {}

  @Put('risk-relations')
  @ApiZodBody(relationInput)
  @RequirePermission('RISK', 'CHANGE', 'any')
  relate(@CurrentUser() u: string, @Body(new ZodPipe(relationInput)) body: z.infer<typeof relationInput>) {
    return this.db.tx((q) => this.graph.relate(q, u, body));
  }

  @Delete('risk-relations')
  @ApiZodBody(relationKey)
  @RequirePermission('RISK', 'CHANGE', 'any')
  unrelate(@CurrentUser() u: string, @Body(new ZodPipe(relationKey)) body: z.infer<typeof relationKey>) {
    return this.db.tx((q) => this.graph.unrelate(q, u, body));
  }

  @Get('risk-graph')
  @RequirePermission('RISK', 'DISPLAY', 'any')
  full(@CurrentUser() u: string) {
    return this.db.tx((q) => this.graph.fullGraph(q, u));
  }

  @Get('risk-graph/correlations')
  @RequirePermission('RISK', 'DISPLAY', 'any')
  correlations(@CurrentUser() u: string) {
    return this.db.tx((q) => this.graph.correlated(q, u));
  }

  @Get('risk-graph/concentration')
  @RequirePermission('RISK', 'DISPLAY', 'any')
  concentration(@CurrentUser() u: string) {
    return this.db.tx((q) => this.graph.concentration(q, u));
  }

  @Get('risks/:id/graph')
  @RequirePermission('RISK', 'DISPLAY', 'any')
  neighbourhood(@CurrentUser() u: string, @Param('id', id) rid: string, @Query(new ZodPipe(depthQuery)) f: z.infer<typeof depthQuery>) {
    return this.db.tx((q) => this.graph.graph(q, u, rid, f.depth));
  }

  @Get('risks/:id/bowtie')
  @RequirePermission('RISK', 'DISPLAY', 'any')
  bowtie(@CurrentUser() u: string, @Param('id', id) rid: string) {
    return this.db.tx((q) => this.graph.bowtie(q, u, rid));
  }

  @Post('risks/:id/bowtie/items')
  @ApiZodBody(bowtieItemInput)
  @RequirePermission('RISK', 'CHANGE', 'any')
  addItem(@CurrentUser() u: string, @Param('id', id) rid: string, @Body(new ZodPipe(bowtieItemInput)) body: z.infer<typeof bowtieItemInput>) {
    return this.db.tx((q) => this.graph.addItem(q, u, rid, body));
  }

  @Patch('bowtie-items/:id')
  @ApiZodBody(bowtieItemUpdate)
  @RequirePermission('RISK', 'CHANGE', 'any')
  updateItem(@CurrentUser() u: string, @Param('id', id) iid: string, @Body(new ZodPipe(bowtieItemUpdate)) body: z.infer<typeof bowtieItemUpdate>) {
    return this.db.tx((q) => this.graph.updateItem(q, u, iid, body));
  }

  @Delete('bowtie-items/:id')
  @RequirePermission('RISK', 'CHANGE', 'any')
  removeItem(@CurrentUser() u: string, @Param('id', id) iid: string) {
    return this.db.tx((q) => this.graph.removeItem(q, u, iid));
  }
}

@Module({ imports: [IamModule], controllers: [RiskGraphController], providers: [RiskGraphService] })
export class RiskGraphModule {}
