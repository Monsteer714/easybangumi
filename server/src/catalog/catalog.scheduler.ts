import { Injectable, Logger } from '@nestjs/common'
import { Cron } from '@nestjs/schedule'
import { BangumiService } from './bangumi.service'

@Injectable()
export class CatalogScheduler {
  private readonly logger = new Logger(CatalogScheduler.name)

  constructor(private readonly bangumi: BangumiService) {}

  @Cron('0 30 3 * * *')
  async refreshAirings(): Promise<void> {
    try {
      const result = await this.bangumi.updateAirings()
      this.logger.log(`Airing refresh: ${result.synced} synced, ${result.failed} failed`)
    } catch (error) {
      this.logger.warn(
        `Airing refresh failed: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
}
