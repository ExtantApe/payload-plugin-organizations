import { ValidationError, type Field, type PayloadRequest } from 'payload'

import { idOf } from './helpers.js'
import { ORGANIZATIONS } from './types.js'

export type OrganizationFieldOptions = {
  name?: string
  label?: string
  hasMany?: boolean
  required?: boolean
  /** Only offer, and only accept, organizations of these kinds. Default: every kind. */
  kinds?: string[]
}

/**
 * The picker a host collection adds to point at an organization. It offers only active organizations, of the kinds
 * given, that the editor may read. The server also checks the organization on a new record, duplicates included, and
 * any organization newly chosen on an update: a pending or closed one, or one of another kind, is refused. On an update,
 * an organization that was already chosen and has since closed stays, so old records still save. Drafts are checked the
 * same way, though Payload skips field validation for them.
 */
/**
 * Payload runs field hooks and validation side by side, and every picker on a save reads through the same request and
 * its transaction, where reads at the same moment can fail. Each request's reads here run one after another.
 */
const queues = new WeakMap<object, Promise<unknown>>()
function oneAtATime<T>(req: object, read: () => Promise<T>): Promise<T> {
  const next = (queues.get(req) ?? Promise.resolve()).then(read, read)
  queues.set(
    req,
    next.catch(() => undefined),
  )
  return next
}

/** A plain object keyed by locale, as a localized field holds it when a save is for every locale. A related document has an `id`. */
const isLocaleMap = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && !('id' in value)

export function organizationField(options: OrganizationFieldOptions = {}): Field {
  const kinds = options.kinds
  const name = options.name ?? 'organization'
  type CheckArgs = { req: PayloadRequest; previousValue?: unknown; overrideAccess?: boolean; operation?: string }
  const check = async (value: unknown, { req, previousValue, overrideAccess, operation }: CheckArgs, required = options.required): Promise<true | string> => {
    const given = (Array.isArray(value) ? value : [value]).filter((x) => x !== null && x !== undefined)
    const ids = given.map(idOf).filter((x): x is string | number => x !== null)
    // A value this picker can't read as an id is refused, so an unexpected shape never skips the check.
    if (ids.length !== given.length) return 'That organization isn’t active.'
    if (!ids.length) return required ? 'Choose an organization.' : true
    const kept = operation === 'update' ? previousValue : undefined
    const had = new Set((Array.isArray(kept) ? kept : [kept]).map(idOf).filter((x) => x !== null).map(String))
    for (const id of ids) {
      if (had.has(String(id))) continue
      // The editor's own read access applies, so a person can't attach an organization they can't see. Server code that skips access skips this too. Every refusal reads the same, so a stranger learns nothing about an id.
      const org = (await oneAtATime(req, () => req.payload.findByID({ collection: ORGANIZATIONS as never, id, depth: 0, overrideAccess: overrideAccess === true, req })).catch(
        () => null,
      )) as { status?: string; kind?: string } | null
      if (!org || org.status !== 'active') return 'That organization isn’t active.'
      if (kinds?.length && !kinds.includes(org.kind ?? '')) return 'That kind of organization isn’t allowed here.'
    }
    return true
  }
  return {
    name,
    type: 'relationship',
    relationTo: ORGANIZATIONS,
    hasMany: options.hasMany ?? false,
    index: true,
    label: options.label ?? 'Organization',
    filterOptions: () => ({ and: [{ status: { equals: 'active' } }, ...(kinds?.length ? [{ kind: { in: kinds } }] : [])] }) as never,
    // Payload skips `validate` for drafts, so the same check runs in `beforeValidate` as well, which drafts don't skip.
    // A draft may still leave a required picker empty, as Payload allows, so only a chosen organization is checked here.
    hooks: {
      beforeValidate: [
        async ({ value, req, previousValue, overrideAccess, operation, path, collection, global, field }: { value?: unknown; req: PayloadRequest; previousValue?: unknown; overrideAccess?: boolean; operation?: string; path?: (string | number)[]; collection?: { slug: string } | null; global?: { slug: string } | null; field?: { localized?: boolean } }) => {
          const args = { req, previousValue, overrideAccess, operation }
          let result: true | string = true
          if (req.locale === 'all' && field?.localized && isLocaleMap(value)) {
            // A save for every locale at once sends { en: id, es: id }: each locale is checked against what it held.
            const codes = req.payload.config.localization ? req.payload.config.localization.localeCodes : []
            const before = isLocaleMap(previousValue) ? previousValue : {}
            for (const [locale, each] of Object.entries(value)) {
              result = codes.includes(locale) ? await check(each, { ...args, previousValue: before[locale] }, false) : 'That organization isn’t active.'
              if (result !== true) break
            }
          } else {
            result = await check(value, args, false)
          }
          if (result !== true) {
            throw new ValidationError({ collection: collection?.slug, global: global?.slug, errors: [{ message: result, path: (path ?? [name]).join('.') }], req })
          }
          return undefined
        },
      ],
    },
    validate: ((value: unknown, args: CheckArgs) => check(value, args)) as never,
    admin: { description: 'An active organization. Pick one from the list.' },
  } as unknown as Field
}
