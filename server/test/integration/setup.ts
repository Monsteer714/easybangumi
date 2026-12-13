import { config as loadDotenv } from 'dotenv'

loadDotenv({ path: '.env.test', quiet: true })

function testDatabaseUrl(): string {
  const value = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL
  if (!value) {
    throw new Error(
      'Integration tests require TEST_DATABASE_URL (or DATABASE_URL) pointing at a *_test database.',
    )
  }
  const database = new URL(value).pathname.replace(/^\//, '')
  if (!database.endsWith('_test')) {
    throw new Error(
      `Refusing to run integration tests against "${database}"; the database name must end with _test.`,
    )
  }
  return value
}

function testRedisUrl(): string {
  const value = process.env.TEST_REDIS_URL
  if (!value) {
    throw new Error(
      'Integration tests require TEST_REDIS_URL with a dedicated Redis database (for example redis://127.0.0.1:6379/1).',
    )
  }
  const database = new URL(value).pathname.replace(/^\//, '')
  if (!database || database === '0') {
    throw new Error(
      'Refusing to use Redis database 0 for integration tests; set TEST_REDIS_URL to a dedicated database.',
    )
  }
  return value
}

// These must be set before any test module imports src/common/env.ts.
process.env.DATABASE_URL = testDatabaseUrl()
process.env.REDIS_URL = testRedisUrl()
process.env.NODE_ENV = 'test'
