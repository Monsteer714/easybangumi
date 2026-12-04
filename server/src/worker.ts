import 'reflect-metadata'
import { Logger } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { installBigIntJson } from './common/bigint'
import { WorkerModule } from './worker/worker.module'
import { WorkerService } from './worker/worker.service'

async function bootstrap(): Promise<void> {
  installBigIntJson()
  const app = await NestFactory.createApplicationContext(WorkerModule, {
    logger: ['log', 'warn', 'error'],
  })
  const worker = app.get(WorkerService)
  await worker.start()

  const shutdown = async (signal: string): Promise<void> => {
    Logger.log(`Received ${signal}; shutting down worker`, 'Bootstrap')
    await app.close()
    process.exit(0)
  }

  process.once('SIGINT', () => void shutdown('SIGINT'))
  process.once('SIGTERM', () => void shutdown('SIGTERM'))
}

void bootstrap()
