import type { OpenAPIRegistry } from '@asteasolutions/zod-to-openapi'
import { z } from 'zod'

export type SchemaRef = { $ref: string }
export type ArrayRef = { type: 'array'; items: SchemaRef | { type: 'string' } }
export type SchemaInput = z.ZodTypeAny | SchemaRef | ArrayRef

export interface JsonContent {
  [mediaType: string]: { schema: SchemaInput } | undefined
  'application/json': { schema: SchemaInput }
}

export interface JsonResponse {
  description: string
  content: JsonContent
}

export interface ContractContext {
  registry: OpenAPIRegistry
  jsonContent(schema: z.ZodTypeAny): JsonContent
  jsonResponse(description: string, schema: z.ZodTypeAny): JsonResponse
}

const ERROR_SCHEMA: SchemaRef = { $ref: '#/components/schemas/ErrorResponse' }

export const errorResponse = (description: string): JsonResponse => ({
  description,
  content: { 'application/json': { schema: ERROR_SCHEMA } },
})

export const UNAUTHORIZED = errorResponse('Authentication required')
export const FORBIDDEN = errorResponse('Administrator role required')
export const NOT_FOUND = errorResponse('Resource not found')
export const BAD_REQUEST = errorResponse('Invalid request')
export const CONFLICT = errorResponse('Request conflicts with the current state')
export const RATE_LIMITED = errorResponse('Too many requests')
export const BAD_GATEWAY = errorResponse('Upstream service failed')
export const GATEWAY_TIMEOUT = errorResponse('Upstream service timed out')

export const sessionSecurity = [{ sessionCookie: [] }]

export const slugParam = z.object({
  slug: z.string().describe('Anime slug, for example bgm-665390'),
})

export const idParam = (name: string, description: string) =>
  z.object({ [name]: z.string().describe(description) })

function toSchemaInput(schema: z.ZodTypeAny, names: WeakMap<object, string>): SchemaInput {
  const name = names.get(schema)
  if (name) return { $ref: `#/components/schemas/${name}` }

  if (schema instanceof z.ZodArray) {
    const element = schema.element as z.ZodTypeAny
    const elementName = names.get(element)
    if (elementName) {
      return { type: 'array', items: { $ref: `#/components/schemas/${elementName}` } }
    }
    if (element instanceof z.ZodString) return { type: 'array', items: { type: 'string' } }
  }

  return schema
}

/**
 * Registers the contract components and returns helpers bound to the schema
 * name index. Explicit `$ref`s keep the document small and make generated
 * client types resolve to the named components; without them the generator
 * inlines a schema whenever its component was already emitted.
 */
export function createContractContext(
  registry: OpenAPIRegistry,
  schemas: Record<string, z.ZodTypeAny>,
): ContractContext {
  const names = new WeakMap<object, string>()
  for (const [name, schema] of Object.entries(schemas)) {
    registry.register(name, schema)
    names.set(schema, name)
  }

  const jsonContent = (schema: z.ZodTypeAny): JsonContent => ({
    'application/json': { schema: toSchemaInput(schema, names) },
  })

  const jsonResponse = (description: string, schema: z.ZodTypeAny): JsonResponse => ({
    description,
    content: jsonContent(schema),
  })

  return { registry, jsonContent, jsonResponse }
}
