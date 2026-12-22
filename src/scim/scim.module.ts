import {
  ArgumentsHost,
  Body,
  CanActivate,
  Catch,
  Controller,
  Delete,
  ExceptionFilter,
  ExecutionContext,
  Get,
  Headers,
  HttpCode,
  HttpException,
  Injectable,
  Logger,
  Module,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiExcludeController, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { Context } from '../common/context.js';
import { ApiZodBody, uuidParam, ZodPipe } from '../common/zod.js';
import { Db } from '../database/db.service.js';
import { CurrentUser, Public, RequirePermission } from '../iam/decorators.js';
import { ScimError, scimTokenCreate, ScimService, ScimToken, SCIM_ENTERPRISE, SCIM_GROUP, SCIM_USER } from './scim.service.js';

const SCIM_JSON = 'application/scim+json';
type ScimRequest = Request & { scimToken?: ScimToken };

/** Renders every error on SCIM routes in the SCIM error shape (RFC 7644 §3.12). */
@Catch()
export class ScimExceptionFilter implements ExceptionFilter {
  private readonly log = new Logger('Scim');
  catch(err: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    let status = 500;
    let detail = 'Internal error';
    let scimType: string | undefined;
    if (err instanceof ScimError) ({ status, message: detail, scimType } = err);
    else if (err instanceof HttpException) {
      status = err.getStatus();
      detail = err.message;
    } else this.log.error(err);
    res
      .status(status)
      .type(SCIM_JSON)
      .json({ schemas: ['urn:ietf:params:scim:api:messages:2.0:Error'], status: String(status), ...(scimType ? { scimType } : {}), detail });
  }
}

/** Authenticates SCIM calls with the connection's bearer token, not a user token. */
@Injectable()
export class ScimGuard implements CanActivate {
  constructor(private readonly scim: ScimService) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<ScimRequest>();
    // Every request is checked against the token store; the header's shape alone never decides.
    const presented = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '').trim().slice(0, 200);
    const token = await this.scim.authenticate(presented);
    if (!token) throw new ScimError(401, 'A valid SCIM bearer token is required');
    req.scimToken = token;
    const ctx = Context.get();
    if (ctx) ctx.tenantId = token.tenantId;
    return true;
  }
}

const base = (req: Request) => `${req.protocol}://${req.get('host')}/v1/scim/v2`;
const listQuery = z.object({
  filter: z.string().max(500).optional(),
  startIndex: z.coerce.number().int().min(1).default(1),
  count: z.coerce.number().int().min(0).max(200).default(100),
});

/**
 * SCIM 2.0 (RFC 7643/7644) for Microsoft Entra ID, Okta and other identity providers.
 * Base URL: /v1/scim/v2. Kept out of the OpenAPI contract: the SCIM RFCs are its contract.
 */
@ApiExcludeController()
@Public()
@UseGuards(ScimGuard)
@UseFilters(ScimExceptionFilter)
@Controller('scim/v2')
export class ScimController {
  constructor(private readonly scim: ScimService) {}

  @Get('ServiceProviderConfig')
  config(@Res({ passthrough: true }) res: Response) {
    res.type(SCIM_JSON);
    return {
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig'],
      documentationUri: 'https://github.com/suresh123-git/erm-application/blob/main/docs/scim.md',
      patch: { supported: true },
      bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
      filter: { supported: true, maxResults: 200 },
      changePassword: { supported: false },
      sort: { supported: false },
      etag: { supported: true },
      authenticationSchemes: [{ type: 'oauthbearertoken', name: 'Bearer token', description: 'A SCIM token issued in the ERM (Settings → Provisioning)', primary: true }],
    };
  }

  @Get('ResourceTypes')
  resourceTypes(@Res({ passthrough: true }) res: Response) {
    res.type(SCIM_JSON);
    const rt = (id: string, schema: string, ext?: string) => ({
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:ResourceType'],
      id,
      name: id,
      endpoint: `/${id}s`,
      schema,
      ...(ext ? { schemaExtensions: [{ schema: ext, required: false }] } : {}),
    });
    const Resources = [rt('User', SCIM_USER, SCIM_ENTERPRISE), rt('Group', SCIM_GROUP)];
    return { schemas: ['urn:ietf:params:scim:api:messages:2.0:ListResponse'], totalResults: 2, Resources };
  }

  @Get('Schemas')
  schemas(@Res({ passthrough: true }) res: Response) {
    res.type(SCIM_JSON);
    const attr = (name: string, extra: Record<string, unknown> = {}) => ({ name, type: 'string', multiValued: false, required: false, mutability: 'readWrite', returned: 'default', ...extra });
    const Resources = [
      {
        id: SCIM_USER,
        name: 'User',
        attributes: [
          attr('userName', { required: true, uniqueness: 'server' }),
          attr('externalId'),
          attr('displayName'),
          attr('name', { type: 'complex', subAttributes: [attr('formatted'), attr('givenName'), attr('familyName')] }),
          attr('emails', { type: 'complex', multiValued: true, subAttributes: [attr('value'), attr('type'), attr('primary', { type: 'boolean' })] }),
          attr('active', { type: 'boolean' }),
        ],
      },
      { id: SCIM_ENTERPRISE, name: 'EnterpriseUser', attributes: [attr('department', { description: 'Matched to an org unit code or name' })] },
      { id: SCIM_GROUP, name: 'Group', attributes: [attr('displayName', { mutability: 'readOnly' }), attr('members', { type: 'complex', multiValued: true })] },
    ];
    return { schemas: ['urn:ietf:params:scim:api:messages:2.0:ListResponse'], totalResults: Resources.length, Resources };
  }

  @Get('Users')
  async listUsers(@Req() req: ScimRequest, @Query(new ZodPipe(listQuery)) q: z.infer<typeof listQuery>, @Res({ passthrough: true }) res: Response) {
    res.type(SCIM_JSON);
    return this.scim.listUsers(req.scimToken!, base(req), q.filter, q.startIndex, q.count);
  }

  @Get('Users/:id')
  async getUser(@Req() req: ScimRequest, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    const body = await this.scim.getUser(req.scimToken!, base(req), id);
    res.type(SCIM_JSON).setHeader('ETag', body.meta.version);
    return body;
  }

  @Post('Users')
  @HttpCode(201)
  async createUser(@Req() req: ScimRequest, @Body() body: Record<string, unknown>, @Res({ passthrough: true }) res: Response) {
    const out = await this.scim.createUser(req.scimToken!, base(req), body ?? {});
    res.type(SCIM_JSON).setHeader('Location', out.body.meta.location).setHeader('ETag', out.body.meta.version);
    return out.body;
  }

  @Put('Users/:id')
  async replaceUser(@Req() req: ScimRequest, @Param('id') id: string, @Body() body: Record<string, unknown>, @Headers('if-match') ifMatch: string | undefined, @Res({ passthrough: true }) res: Response) {
    const out = await this.scim.updateUser(req.scimToken!, base(req), id, body ?? {}, 'put', ifMatch);
    res.type(SCIM_JSON).setHeader('ETag', out.meta.version);
    return out;
  }

  @Patch('Users/:id')
  async patchUser(@Req() req: ScimRequest, @Param('id') id: string, @Body() body: Record<string, unknown>, @Headers('if-match') ifMatch: string | undefined, @Res({ passthrough: true }) res: Response) {
    const out = await this.scim.updateUser(req.scimToken!, base(req), id, body ?? {}, 'patch', ifMatch);
    res.type(SCIM_JSON).setHeader('ETag', out.meta.version);
    return out;
  }

  @Delete('Users/:id')
  @HttpCode(204)
  async deleteUser(@Req() req: ScimRequest, @Param('id') id: string) {
    await this.scim.deleteUser(req.scimToken!, id);
  }

  @Get('Groups')
  listGroups(@Req() req: ScimRequest, @Query(new ZodPipe(listQuery)) q: z.infer<typeof listQuery>, @Res({ passthrough: true }) res: Response) {
    res.type(SCIM_JSON);
    return this.scim.listGroups(req.scimToken!, base(req), q.filter);
  }

  @Get('Groups/:id')
  getGroup(@Req() req: ScimRequest, @Param('id') id: string, @Res({ passthrough: true }) res: Response) {
    res.type(SCIM_JSON);
    return this.scim.getGroup(req.scimToken!, base(req), id);
  }

  @Patch('Groups/:id')
  patchGroup(@Req() req: ScimRequest, @Param('id') id: string, @Body() body: Record<string, unknown>, @Res({ passthrough: true }) res: Response) {
    res.type(SCIM_JSON);
    return this.scim.patchGroup(req.scimToken!, base(req), id, body ?? {});
  }

  @Post('Groups')
  createGroup(): never {
    throw new ScimError(403, 'Roles are created in the ERM; push membership to an existing group instead');
  }

  @Delete('Groups/:id')
  deleteGroup(): never {
    throw new ScimError(403, 'Roles are deleted in the ERM, not by the identity provider');
  }
}

/** Administrators issue and revoke the SCIM tokens identity providers use. */
@ApiTags('Provisioning')
@ApiBearerAuth()
@Controller('scim-tokens')
export class ScimTokenController {
  constructor(
    private readonly db: Db,
    private readonly scim: ScimService,
  ) {}

  @Get()
  @RequirePermission('IAM_USER', 'PROVISION')
  list() {
    return this.db.tx((q) => this.scim.listTokens(q));
  }

  @Post()
  @ApiZodBody(scimTokenCreate)
  @RequirePermission('IAM_USER', 'PROVISION')
  create(@CurrentUser() actor: string, @Body(new ZodPipe(scimTokenCreate)) body: z.infer<typeof scimTokenCreate>) {
    return this.db.tx((q) => this.scim.createToken(q, actor, body));
  }

  @Delete(':id')
  @RequirePermission('IAM_USER', 'PROVISION')
  revoke(@Param('id', new ZodPipe(uuidParam)) id: string) {
    return this.db.tx((q) => this.scim.revokeToken(q, id));
  }
}

@Module({
  controllers: [ScimController, ScimTokenController],
  providers: [ScimService, ScimGuard],
})
export class ScimModule {}
