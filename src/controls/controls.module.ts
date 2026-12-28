import { Body, Controller, Delete, Get, Headers, HttpCode, Module, Param, Patch, Post, Put, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiQuery, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { requireIfMatch, setEtag } from '../common/etag.js';
import { ApiZodBody, uuidParam, ZodPipe } from '../common/zod.js';
import { applicabilityInput, ComplianceService, mapInput, textInput } from '../compliance/compliance.service.js';
import { CustomizingModule } from '../customizing/customizing.js';
import { Db } from '../database/db.service.js';
import { CurrentUser, RequirePermission } from '../iam/decorators.js';
import { IamModule } from '../iam/iam.module.js';
import { IssuesModule } from '../issues/issues.js';
import { NotificationsModule } from '../notifications/notifications.js';
import { RiskModule } from '../risk/risk.module.js';
import { attestationRequest, attestInput, controlCreate, controlListQuery, ControlService, controlUpdate, mappingInput } from './controls.service.js';
import { ControlTestService, signOff, testCreate, testPlan, testWork } from './tests.service.js';

const testList = z.object({ period: z.string().optional(), status: z.enum(['planned', 'in_progress', 'in_review', 'signed_off']).optional(), controlId: z.string().uuid().optional() });
const coverageQuery = z.object({ frameworkId: z.string().uuid(), orgUnitId: z.string().uuid() });

@ApiTags('Controls and compliance')
@ApiBearerAuth()
@Controller()
export class ControlsController {
  constructor(
    private readonly db: Db,
    private readonly controls: ControlService,
    private readonly tests: ControlTestService,
    private readonly compliance: ComplianceService,
  ) {}

  // ----- controls -----
  @Get('controls')
  list(@CurrentUser() u: string, @Query(new ZodPipe(controlListQuery)) f: z.infer<typeof controlListQuery>) {
    return this.db.tx((q) => this.controls.list(q, u, f));
  }

  @Post('controls')
  @ApiZodBody(controlCreate)
  create(@CurrentUser() u: string, @Body(new ZodPipe(controlCreate)) body: z.infer<typeof controlCreate>) {
    return this.db.tx((q) => this.controls.create(q, u, body));
  }

  @Post('controls/attestation-requests')
  @HttpCode(200)
  @ApiZodBody(attestationRequest)
  requestAttestations(@CurrentUser() u: string, @Body(new ZodPipe(attestationRequest)) body: z.infer<typeof attestationRequest>) {
    return this.db.tx((q) => this.controls.requestAttestations(q, u, body));
  }

  @Get('controls/:id')
  async get(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Res({ passthrough: true }) res: Response) {
    const c = await this.db.tx((q) => this.controls.get(q, u, id));
    setEtag(res, c.version);
    return c;
  }

  @Get('controls/:id/links')
  links(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.controls.links(q, u, id));
  }

  @Patch('controls/:id')
  @ApiZodBody(controlUpdate)
  update(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Headers('if-match') ifMatch: string | undefined, @Body(new ZodPipe(controlUpdate)) body: z.infer<typeof controlUpdate>) {
    return this.db.tx((q) => this.controls.update(q, u, id, requireIfMatch(ifMatch), body));
  }

  @Post('controls/:id/attestations')
  @ApiZodBody(attestInput)
  attest(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(attestInput)) body: z.infer<typeof attestInput>) {
    return this.db.tx((q) => this.controls.attest(q, u, id, body));
  }

  @Put('controls/:controlId/requirements/:requirementId')
  @ApiZodBody(mapInput)
  mapRequirement(@CurrentUser() u: string, @Param('controlId', new ZodPipe(uuidParam)) c: string, @Param('requirementId', new ZodPipe(uuidParam)) r: string, @Body(new ZodPipe(mapInput)) body: z.infer<typeof mapInput>) {
    return this.db.tx((q) => this.compliance.map(q, u, c, r, body));
  }

  @Delete('controls/:controlId/requirements/:requirementId')
  @HttpCode(204)
  async unmapRequirement(@CurrentUser() u: string, @Param('controlId', new ZodPipe(uuidParam)) c: string, @Param('requirementId', new ZodPipe(uuidParam)) r: string) {
    await this.db.tx((q) => this.compliance.unmap(q, u, c, r));
  }

  // ----- risk mapping -----
  @Put('risks/:riskId/controls/:controlId')
  @ApiZodBody(mappingInput)
  mapControl(@CurrentUser() u: string, @Param('riskId', new ZodPipe(uuidParam)) r: string, @Param('controlId', new ZodPipe(uuidParam)) c: string, @Body(new ZodPipe(mappingInput)) body: z.infer<typeof mappingInput>) {
    return this.db.tx((q) => this.controls.map(q, u, r, c, body));
  }

  @Delete('risks/:riskId/controls/:controlId')
  @HttpCode(204)
  async unmapControl(@CurrentUser() u: string, @Param('riskId', new ZodPipe(uuidParam)) r: string, @Param('controlId', new ZodPipe(uuidParam)) c: string) {
    await this.db.tx((q) => this.controls.unmap(q, u, r, c));
  }

  @Get('risks/:id/control-effectiveness')
  effectiveness(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.controls.riskEffectiveness(q, u, id));
  }

  @Get('control-matrix')
  @ApiQuery({ name: 'orgUnitId', required: false })
  matrix(@CurrentUser() u: string, @Query('orgUnitId', new ZodPipe(uuidParam.optional())) orgUnitId?: string) {
    return this.db.tx((q) => this.controls.matrix(q, u, orgUnitId));
  }

  // ----- control testing -----
  @Get('control-tests')
  listTests(@CurrentUser() u: string, @Query(new ZodPipe(testList)) f: z.infer<typeof testList>) {
    return this.db.tx((q) => this.tests.list(q, u, f));
  }

  @Post('control-tests')
  @ApiZodBody(testCreate)
  createTest(@CurrentUser() u: string, @Body(new ZodPipe(testCreate)) body: z.infer<typeof testCreate>) {
    return this.db.tx((q) => this.tests.create(q, u, body));
  }

  @Post('control-test-plans')
  @HttpCode(200)
  @ApiZodBody(testPlan)
  plan(@CurrentUser() u: string, @Body(new ZodPipe(testPlan)) body: z.infer<typeof testPlan>) {
    return this.db.tx((q) => this.tests.plan(q, u, body));
  }

  @Get('control-tests/:id')
  getTest(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.tests.get(q, u, id));
  }

  @Patch('control-tests/:id')
  @ApiZodBody(testWork)
  work(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(testWork)) body: z.infer<typeof testWork>) {
    return this.db.tx((q) => this.tests.work(q, u, id, body));
  }

  @Post('control-tests/:id/submit')
  @HttpCode(200)
  submitTest(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.tests.submit(q, u, id));
  }

  @Post('control-tests/:id/review')
  @HttpCode(200)
  @ApiZodBody(signOff)
  review(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(signOff)) body: z.infer<typeof signOff>) {
    return this.db.tx((q) => this.tests.review(q, u, id, body));
  }

  // ----- compliance -----
  @Get('frameworks')
  @RequirePermission('COMPLIANCE', 'DISPLAY', 'any')
  frameworks() {
    return this.db.tx((q) => this.compliance.frameworks(q));
  }

  @Get('frameworks/:id/requirements')
  @RequirePermission('COMPLIANCE', 'DISPLAY', 'any')
  requirements(@Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.compliance.requirements(q, id));
  }

  /** This organisation's licensed wording for a framework (ISO, COSO, AICPA), from its own copy. */
  @Put('frameworks/:id/texts')
  @ApiZodBody(textInput)
  @RequirePermission('COMPLIANCE', 'TEXT', 'tenant')
  loadText(@CurrentUser() u: string, @Param('id', new ZodPipe(uuidParam)) id: string, @Body(new ZodPipe(textInput)) body: z.infer<typeof textInput>) {
    return this.db.tx((q) => this.compliance.loadText(q, u, id, body));
  }

  @Put('applicability')
  @ApiZodBody(applicabilityInput)
  decide(@CurrentUser() u: string, @Body(new ZodPipe(applicabilityInput)) body: z.infer<typeof applicabilityInput>) {
    return this.db.tx((q) => this.compliance.decide(q, u, body));
  }

  @Get('compliance/coverage')
  @ApiQuery({ name: 'frameworkId', required: true })
  @ApiQuery({ name: 'orgUnitId', required: true })
  @RequirePermission('COMPLIANCE', 'DISPLAY', 'any')
  coverage(@Query(new ZodPipe(coverageQuery)) f: z.infer<typeof coverageQuery>) {
    return this.db.tx((q) => this.compliance.coverage(q, f.frameworkId, f.orgUnitId));
  }
}

@Module({
  imports: [IamModule, CustomizingModule, NotificationsModule, IssuesModule, RiskModule],
  controllers: [ControlsController],
  providers: [ControlService, ControlTestService, ComplianceService],
  exports: [ControlService, ComplianceService],
})
export class ControlsModule {}
