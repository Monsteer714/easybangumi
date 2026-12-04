import 'reflect-metadata'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import fastifyCookie from '@fastify/cookie'
import fastifyHelmet from '@fastify/helmet'
import fastifyStatic from '@fastify/static'
import { Logger } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify'
import { AppModule } from './app.module'
import { installBigIntJson } from './common/bigint'
import { env } from './common/env'
import { PrismaExceptionFilter } from './common/prisma-exception.filter'

async function bootstrap(): Promise<void> {
  installBigIntJson()
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({ trustProxy: true, bodyLimit: 10 * 1024 * 1024 }),
  )

  await app.register(fastifyCookie)
  await app.register(fastifyHelmet, { contentSecurityPolicy: false })
  const mediaRoot = path.resolve(env.MEDIA_ROOT)
  await mkdir(mediaRoot, { recursive: true })
  await app.register(fastifyStatic, {
    root: mediaRoot,
    prefix: '/media/',
    decorateReply: false,
  })

  app.enableCors({
    origin: env.WEB_ORIGIN.split(',').map((origin) => origin.trim()),
    credentials: true,
  })
  app.setGlobalPrefix('api')
  app.useGlobalFilters(new PrismaExceptionFilter())
  app.enableShutdownHooks()

  await app.listen({ port: env.PORT, host: '0.0.0.0' })
  Logger.log(`EasyBangumi API listening on http://localhost:${env.PORT}/api`, 'Bootstrap')
}

void bootstrap()
