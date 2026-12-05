import {
  BadGatewayException,
  BadRequestException,
  Body,
  Controller,
  GatewayTimeoutException,
  Get,
  HttpCode,
  HttpException,
  HttpStatus,
  NotFoundException,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common'
import { z } from 'zod'
import { AdminGuard } from '../auth/admin.guard'
import { SessionGuard } from '../auth/session.guard'
import { ZodValidationPipe } from '../common/zod-validation.pipe'
import { BangumiError } from './bangumi.client'
import { CatalogImportService } from './catalog-import.service'

const SearchQuerySchema = z.object({
  q: z.string().trim().min(1).max(100),
  limit: z.coerce.number().int().min(1).max(20).default(10),
})

type SearchQuery = z.infer<typeof SearchQuerySchema>

const ImportSchema = z.object({
  bangumiId: z.coerce.number().int().positive().max(2_147_483_647),
})

type ImportInput = z.infer<typeof ImportSchema>

function mapBangumiError(error: unknown): never {
  if (error instanceof BangumiError) {
    if (error.code === 'INVALID_ID' || error.code === 'INVALID_KEYWORD') {
      throw new BadRequestException(error.message)
    }
    if (error.code === 'NOT_FOUND') throw new NotFoundException(error.message)
    if (error.code === 'RATE_LIMITED') {
      throw new HttpException(error.message, HttpStatus.TOO_MANY_REQUESTS)
    }
    if (error.code === 'TIMEOUT') throw new GatewayTimeoutException(error.message)
    throw new BadGatewayException(error.message)
  }
  throw error
}

@Controller('admin/catalog')
@UseGuards(SessionGuard, AdminGuard)
export class CatalogAdminController {
  constructor(private readonly catalog: CatalogImportService) {}

  @Get('bangumi/search')
  async search(
    @Query(new ZodValidationPipe(SearchQuerySchema)) query: SearchQuery,
  ) {
    try {
      return { items: await this.catalog.search(query.q, query.limit) }
    } catch (error) {
      mapBangumiError(error)
    }
  }

  @Post('bangumi/import')
  @HttpCode(HttpStatus.OK)
  async importSubject(
    @Body(new ZodValidationPipe(ImportSchema)) body: ImportInput,
  ) {
    try {
      return await this.catalog.importByBangumiId(body.bangumiId)
    } catch (error) {
      mapBangumiError(error)
    }
  }
}
