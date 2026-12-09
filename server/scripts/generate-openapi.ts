import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { stringify } from 'yaml'
import { buildOpenApiDocument } from '../contract/openapi'

const OUTPUT = path.resolve(__dirname, '../../docs/api/openapi.yaml')

async function main(): Promise<void> {
  const document = buildOpenApiDocument()
  const yaml = stringify(document, { lineWidth: 0, aliasDuplicateObjects: false })

  if (process.argv.includes('--check')) {
    const current = await readFile(OUTPUT, 'utf8').catch(() => '')
    if (current !== yaml) {
      console.error(
        `OpenAPI contract is stale: ${path.relative(process.cwd(), OUTPUT)} does not match server/contract.`,
      )
      console.error('Run `npm run openapi:generate` in server/ and commit the result.')
      process.exitCode = 1
      return
    }
    console.log(`OpenAPI contract is current: ${path.relative(process.cwd(), OUTPUT)}`)
    return
  }

  await mkdir(path.dirname(OUTPUT), { recursive: true })
  await writeFile(OUTPUT, yaml, 'utf8')
  console.log(`Wrote ${path.relative(process.cwd(), OUTPUT)}`)
}

void main()
