import { Inject, Injectable, Logger } from '@nestjs/common'
import { Cron } from '@nestjs/schedule'
import { JOBS_PORT, type JobsPort } from '../jobs/contracts'

@Injectable()
export class RssScheduler {
  private readonly logger = new Logger(RssScheduler.name)

  constructor(@Inject(JOBS_PORT) private readonly jobs: JobsPort) {}

  @Cron('0 */15 * * * *')
  async enqueueSync(): Promise<void> {
    try {
      await this.jobs.enqueueRssSync()
    } catch (error) {
      this.logger.warn(
        `Could not enqueue RSS sync: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
}
