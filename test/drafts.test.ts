import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { answers, as, editOrg, liveOrg, make, propose, refused, start, state, stop, wipe, type U } from './setup.js'

/**
 * The picker on a collection with drafts. Payload skips field validation for draft saves, so these check that the
 * picker's rules hold for a draft too, and that a draft keeps an organization it already had.
 */
const C = 'drafted-places'
type Doc = { id: string | number; organization?: unknown; lab?: unknown; title?: string; _status?: string }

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
