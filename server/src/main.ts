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
import { AuthService } from './auth/auth.service'
import { installBigIntJson } from './common/bigint'
import { env } from './common/env'
import { PrismaExceptionFilter } from './common/prisma-exception.filter'
import { registerMediaAuth } from './media/media-auth'

async function bootstrap(): Promise<void> {
  installBigIntJson()
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({ trustProxy: env.TRUST_PROXY, bodyLimit: 10 * 1024 * 1024 }),
  )

  await app.register(fastifyCookie)
  // The media hook must be installed before @fastify/static registers its
  // /media/* route, and after @fastify/cookie so request.cookies is populated.
  registerMediaAuth(app.getHttpAdapter().getInstance(), app.get(AuthService))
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
