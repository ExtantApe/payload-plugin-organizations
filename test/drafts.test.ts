import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { answers, as, call, editOrg, liveOrg, make, propose, refused, start, state, stop, token, wipe, type U } from './setup.js'

/**
 * The picker on a collection with drafts. Payload skips field validation for draft saves, so these check that the
 * picker's rules hold for a draft too, and that a draft keeps an organization it already had.
 */
const C = 'drafted-places'
type Doc = { id: string | number; organization?: unknown; lab?: unknown; locked?: unknown; title?: string; _status?: string }

const draft = (user: U | null, data: Record<string, unknown>, id?: unknown) =>
  (id === undefined
    ? state.payload.create({ collection: C as never, data: { title: 'Pond', ...data } as never, draft: true, user: user ? as(user) : undefined, overrideAccess: user === null })
    : state.payload.update({ collection: C as never, id: id as never, data: data as never, draft: true, user: user ? as(user) : undefined, overrideAccess: user === null })) as unknown as Promise<Doc>
const publish = (user: U, id: unknown, data: Record<string, unknown> = {}) =>
  state.payload.update({ collection: C as never, id: id as never, data: { ...data, _status: 'published' } as never, user: as(user), overrideAccess: false }) as unknown as Promise<Doc>
const latest = (id: unknown) => state.payload.findByID({ collection: C as never, id: id as never, draft: true, depth: 0, overrideAccess: true }) as unknown as Promise<Doc>
const idOf = (v: unknown) => String(typeof v === 'object' && v !== null ? (v as { id: unknown }).id : v)

let ann: U, bea: U, cy: U, dee: U, fay: U
let org: { id: string | number }

beforeAll(start, 180_000)
afterAll(stop)
beforeEach(async () => {
  for (const k of Object.keys(answers)) delete answers[k]
  await wipe()
  ann = await make('ann@example.com', { staff: true })
  bea = await make('bea@example.com', { staff: true })
  cy = await make('cy@example.com')
  dee = await make('dee@example.com')
  fay = await make('fay@example.com')
  org = await liveOrg(cy, ann)
})

describe('the picker on a draft', () => {
  it('refuses a new draft pointing at a pending, closed, unknown, unreadable or wrong-kind organization', async () => {
    const pending = await propose(dee)
    const gone = await liveOrg(fay, ann, { name: 'Gone Zoo' })
    await editOrg(bea, gone.id, { status: 'closed' })
    expect(await refused(draft(cy, { organization: pending.id }))).toMatch(/invalid/)
    expect(await refused(draft(cy, { organization: gone.id }))).toMatch(/invalid/)
    expect(await refused(draft(cy, { organization: '000000000000000000000000' }))).toMatch(/invalid/)
    expect(await refused(draft(dee, { organization: org.id }))).toMatch(/invalid/)
    expect(await refused(draft(cy, { lab: org.id }))).toMatch(/invalid/)
    expect((await state.payload.count({ collection: C as never, overrideAccess: true })).totalDocs).toBe(0)
  })

  it('refuses a draft update that newly chooses one, so publishing can’t carry it through', async () => {
    const p = await draft(dee, { title: 'Bench' })
    await publish(dee, p.id)
    expect(await refused(draft(dee, { organization: org.id }, p.id))).toMatch(/invalid/)
    const gone = await liveOrg(fay, ann, { name: 'Gone Zoo' })
    await editOrg(bea, gone.id, { status: 'closed' })
    expect(await refused(draft(fay, { organization: gone.id }, p.id))).toMatch(/invalid/)
    await publish(dee, p.id, { title: 'Bench 2' })
    const after = await latest(p.id)
    expect(after.organization ?? null).toBeNull()
    expect(after._status).toBe('published')
  })

  it('accepts an active, readable organization, and keeps one already chosen after it closes', async () => {
    const lab = await liveOrg(fay, ann, { name: 'Made-up Lab', kind: 'lab' })
    const p = await draft(fay, { lab: lab.id, title: 'Bench' })
    await editOrg(bea, lab.id, { status: 'closed' })
    // The stored value, unchanged: left out, or sent again as it is, on a draft and on publishing.
    await draft(fay, { title: 'Bench 2' }, p.id)
    await draft(fay, { lab: lab.id, title: 'Bench 3' }, p.id)
    await publish(fay, p.id)
    await publish(fay, p.id, { lab: lab.id, title: 'Bench 4' })
    expect(idOf((await latest(p.id)).lab)).toBe(String(lab.id))
    // Choosing it anew on a later draft is refused, even for server code that skips access.
    await draft(fay, { lab: null }, p.id)
    expect(await refused(draft(null, { lab: lab.id }, p.id))).toMatch(/invalid/)
  })

  it('still lets a draft leave a required picker empty, and still asks for it on publishing', async () => {
    const p = (await state.payload.create({ collection: 'drafted-required' as never, data: { title: 'Pond' } as never, draft: true, user: as(cy), overrideAccess: false })) as unknown as Doc
    expect(await refused(state.payload.update({ collection: 'drafted-required' as never, id: p.id as never, data: { _status: 'published' } as never, user: as(cy), overrideAccess: false }))).toMatch(/invalid/)
    await state.payload.update({ collection: 'drafted-required' as never, id: p.id as never, data: { organization: org.id, _status: 'published' } as never, user: as(cy), overrideAccess: false })
  })

  it('lets server code that skips access attach any active organization to a draft', async () => {
    const p = await draft(null, { organization: org.id })
    expect(idOf(p.organization)).toBe(String(org.id))
  })
})

describe('several pickers in one save', () => {
  it('reads each organization without tripping over the others, as a draft and published, signed in and as server code', async () => {
    const lab = await liveOrg(cy, ann, { name: 'Made-up Lab', kind: 'lab' })
    for (const draft of [true, false]) {
      for (const user of [cy, null]) {
        for (let round = 0; round < 5; round++) {
          const data = { title: `Round ${round}`, organization: org.id, lab: lab.id, loc: org.id, locMany: [org.id, lab.id] }
          const p = (await state.payload.create({ collection: C as never, data: data as never, draft, user: user ? as(user) : undefined, overrideAccess: user === null } as never)) as unknown as Doc
          expect(idOf(p.lab)).toBe(String(lab.id))
        }
      }
    }
  })
})

describe('the picker saved for every locale at once', () => {
  const all = (user: U | null, data: Record<string, unknown>, id?: unknown) =>
    (id === undefined
      ? state.payload.create({ collection: C as never, data: { title: 'Pond', ...data } as never, draft: true, locale: 'all', user: user ? as(user) : undefined, overrideAccess: user === null } as never)
      : state.payload.update({ collection: C as never, id: id as never, data: data as never, draft: true, locale: 'all', user: user ? as(user) : undefined, overrideAccess: user === null } as never)) as unknown as Promise<Doc>
  const allLatest = (id: unknown) => state.payload.findByID({ collection: C as never, id: id as never, draft: true, depth: 0, locale: 'all', overrideAccess: true } as never) as unknown as Promise<Record<string, any>>

  it('checks each locale on a new draft, hasMany included, and refuses odd shapes', async () => {
    const pending = await propose(dee)
    const secret = await liveOrg(dee, ann, { name: 'Dee Zoo' })
    expect(await refused(all(cy, { loc: { en: org.id, es: pending.id } }))).toMatch(/invalid/)
    expect(await refused(all(cy, { loc: { en: secret.id } }))).toMatch(/invalid/)
    expect(await refused(all(cy, { locMany: { en: [org.id, pending.id] } }))).toMatch(/invalid/)
    expect(await refused(all(cy, { loc: { en: { value: org.id } } }))).toMatch(/invalid/)
    expect(await refused(all(cy, { loc: { fr: pending.id } }))).toMatch(/invalid/)
    expect(await refused(draft(cy, { organization: { relationTo: 'organizations', value: pending.id } }))).toMatch(/invalid/)
    expect((await state.payload.count({ collection: C as never, overrideAccess: true })).totalDocs).toBe(0)
    const ok = await all(cy, { loc: { en: org.id, es: org.id } })
    expect(idOf((await allLatest(ok.id)).loc.es)).toBe(String(org.id))
  })

  it('refuses it over REST too', async () => {
    const pending = await propose(dee)
    const res = await call('/drafted-places?locale=all&draft=true', { method: 'POST', token: await token('cy@example.com'), body: { title: 'Rest', loc: { en: pending.id } } })
    expect(res.status).toBe(400)
    expect((await state.payload.count({ collection: C as never, overrideAccess: true })).totalDocs).toBe(0)
  })

  it('keeps what each locale held, and refuses it newly chosen for another locale', async () => {
    const gone = await liveOrg(fay, ann, { name: 'Gone Zoo' })
    const p = await all(fay, { loc: { en: gone.id } })
    await editOrg(bea, gone.id, { status: 'closed' })
    await all(fay, { title: 'Pond 2', loc: { en: gone.id } }, p.id)
    expect(await refused(all(fay, { loc: { en: gone.id, es: gone.id } }, p.id))).toMatch(/invalid/)
    await publish(fay, p.id)
    const after = await allLatest(p.id)
    expect(idOf(after.loc.en)).toBe(String(gone.id))
    expect(after.loc.es ?? null).toBeNull()
  })
})

describe('limits to know about', () => {
  it('refuses a bad pick on a field the host never lets the editor set, and drops a good one as before', async () => {
    const pending = await propose(dee)
    expect(await refused(draft(cy, { locked: pending.id }))).toMatch(/invalid/)
    const p = await draft(cy, { locked: org.id })
    expect((await latest(p.id)).locked ?? null).toBeNull()
  })

  it('refuses duplicating, or restoring as a draft, a record whose organization has since closed', async () => {
    const gone = await liveOrg(fay, ann, { name: 'Gone Zoo' })
    const k = await draft(fay, { organization: gone.id, title: 'Kept' })
    const p = await draft(fay, { organization: gone.id, title: 'Cleared' })
    await draft(fay, { organization: null }, p.id)
    await editOrg(bea, gone.id, { status: 'closed' })
    expect(await refused(state.payload.duplicate({ collection: C as never, id: k.id as never, draft: true, user: as(fay), overrideAccess: false } as never))).toMatch(/invalid/)
    const versions = (await state.payload.findVersions({ collection: C as never, where: { parent: { equals: p.id } }, sort: 'createdAt', pagination: false, overrideAccess: true } as never)) as unknown as { docs: { id: string; version: Doc }[] }
    const old = versions.docs.find((v) => idOf(v.version.organization) === String(gone.id))!
    expect(await refused(state.payload.restoreVersion({ collection: C as never, id: old.id as never, draft: true, user: as(fay), overrideAccess: false } as never))).toMatch(/invalid/)
    expect((await latest(p.id)).organization ?? null).toBeNull()
  })

  it('still publishes a pick a draft already held, so drafts saved before 0.4.1 are worth a look', async () => {
    const pending = await propose(dee)
    const p = await draft(cy, { title: 'Old draft' })
    // Stands in for a draft saved before this release: the pick is written straight into the stored draft.
    const versions = (state.payload.db as unknown as { versions: Record<string, { updateMany: (f: object, u: object) => Promise<unknown> }> }).versions
    await versions[C]!.updateMany({ parent: p.id }, { $set: { 'version.organization': pending.id } })
    await publish(cy, p.id)
    expect(idOf((await latest(p.id)).organization)).toBe(String(pending.id))
  })
})
