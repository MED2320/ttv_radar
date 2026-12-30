import { getStore } from "@netlify/blobs"

const DEC = "https://decapi.me/twitch/"
export const LOGIN_RE = /^[a-z0-9_]{3,25}$/

export const store = () => getStore({ name: "radar", consistency: "strong" })

export type Session = {
  id: string; start: number; end: number | null; last: number
  peak: number; sum: number; n: number; title?: string; game?: string
}
export type Live = { login: string; viewers: number; title: string; game: string; started: number }

async function dec(path: string): Promise<string> {
  const r = await fetch(DEC + path, { headers: { "User-Agent": "streamer-radar (netlify)" } })
  if (!r.ok) throw new Error("DecAPI " + r.status)
  return (await r.text()).trim()
}
const isOff = (t: string) => /offline|not found|does not exist|error|invalid/i.test(t)

export function parseUptime(t: string): number {
  let ms = 0
  const unit: Record<string, number> = { day: 864e5, hour: 36e5, minute: 6e4, second: 1e3 }
  for (const m of t.matchAll(/(\d+)\s*(day|hour|minute|second)/gi)) ms += Number(m[1]) * unit[m[2].toLowerCase()]
  return ms
}

async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<void>, deadline = Infinity) {
  const q = [...items]
  await Promise.all(Array.from({ length: n }, async () => {
    while (q.length && Date.now() < deadline) { const x = q.shift()!; try { await fn(x) } catch { /* einzelner Fehler */ } }
  }))
}

/** Liste eines Nutzers */
export async function getUserList(user: string): Promise<string[]> {
  return ((await store().get(`u/${user}/list`, { type: "json" })) as string[] | null) ?? []
}

/** Alle Streamer aus den Listen aller Nutzer (für den 24/7-Logger) */
export async function getList(): Promise<string[]> {
  const s = store()
  const { blobs } = await s.list({ prefix: "u/" })
  const lists = await Promise.all(blobs.filter((b) => b.key.endsWith("/list")).map((b) => s.get(b.key, { type: "json" }) as Promise<string[] | null>))
  return [...new Set(lists.flatMap((l) => l ?? []))]
}

/** Einmalig: Daten aus der Ein-Nutzer-Version zu einem Nutzer verschieben */
export async function migrateLegacy(user: string) {
  const s = store()
  const old = (await s.get("list", { type: "json" })) as string[] | null
  if (!old) return
  if (!(await s.get(`u/${user}/list`))) {
    await s.setJSON(`u/${user}/list`, old)
    const prefs = await s.get("prefs", { type: "json" })
    if (prefs) await s.setJSON(`u/${user}/prefs`, prefs)
  }
  const { blobs } = await s.list({ prefix: "raids/" })
  for (const b of blobs) {
    const r = (await s.get(b.key, { type: "json" })) as { to: string; from: string; v: number; t: number } | null
    if (r) await saveRaid(r)
    await s.delete(b.key)
  }
  await s.delete("list"); await s.delete("prefs")
}

/** Raid einmal pro beteiligtem Kanal speichern (5-Minuten-Fenster gegen Doppelte) */
export async function saveRaid(r: { to: string; from: string; v: number; t: number }) {
  const s = store()
  const id = `${Math.floor(r.t / 3e5) * 3e5}-${r.to}-${r.from}`
  const a = await s.setJSON(`r/${r.to}/${id}`, r, { onlyIfNew: true })
  await s.setJSON(`r/${r.from}/${id}`, r, { onlyIfNew: true })
  return a.modified
}

// Zwischenspeicher pro warmer Function-Instanz: Raids ändern sich nie, Logs werden über ihr ETag geprüft
const raidCache = new Map<string, unknown>()
const logCache = new Map<string, { etag: string; data: Session[] }>()

/** Logs und Raids für eine Liste: zwei Übersichten statt zwei Abfragen pro Streamer, nur Geändertes neu laden */
export async function loadHistory(list: string[]) {
  const s = store()
  const mine = new Set(list)
  const [logIdx, raidIdx] = await Promise.all([s.list({ prefix: "log/" }), s.list({ prefix: "r/" })])
  const logs: Record<string, Session[]> = Object.fromEntries(list.map((l) => [l, []]))
  await Promise.all(logIdx.blobs.map(async ({ key, etag }) => {
    const l = key.slice(4)
    if (!mine.has(l)) return
    let c = logCache.get(key)
    if (!c || c.etag !== etag) { c = { etag, data: ((await s.get(key, { type: "json" })) as Session[] | null) ?? [] }; logCache.set(key, c) }
    logs[l] = c.data
  }))
  const ids = new Map<string, string>() // jeder Raid liegt bei beiden Kanälen, einmal reicht
  for (const { key } of raidIdx.blobs) { const [, l, id] = key.split("/"); if (mine.has(l) && !ids.has(id)) ids.set(id, key) }
  const raids = (await Promise.all([...ids].map(async ([id, key]) => {
    if (!raidCache.has(id)) { const r = await s.get(key, { type: "json" }); if (!r) return null; raidCache.set(id, r) }
    return raidCache.get(id)
  }))).filter(Boolean)
  return { logs, raids }
}

/** Zeitbudget pro Lauf: Scheduled Functions dürfen max. 30 s laufen */
const BUDGET_MS = 20_000

/** Prüft Streamer (am längsten nicht geprüfte zuerst), so viele wie ins Zeitbudget passen. Keine feste Obergrenze. */
export async function poll(only?: string[]) {
  const s = store()
  const start = Date.now()
  const all = await getList()
  const avatars = ((await s.get("avatars", { type: "json" })) as Record<string, string> | null) ?? {}
  const doc = (await s.get("live", { type: "json" })) as { live: Record<string, Live>; checkedAt?: Record<string, number> } | null
  const prev = doc?.live ?? {}
  const checkedAt: Record<string, number> = doc?.checkedAt ?? {}
  const order = (only ?? all).slice().sort((a, b) => (checkedAt[a] ?? 0) - (checkedAt[b] ?? 0))
  const result: Record<string, Live | null> = {}
  const failed = new Set<string>()

  await pool(order, 12, async (l) => {
    const now = Date.now()
    try {
      if (!avatars[l]) { const a = await dec("avatar/" + l); if (/^https?:/.test(a)) avatars[l] = a }
      const up = await dec("uptime/" + l)
      const ms = parseUptime(up)
      // DecAPI meldet Störungen als Text mit Status 200: dann alten Stand behalten statt „offline“ anzuzeigen
      if (!ms && !/offline|not found|does not exist/i.test(up)) throw new Error("DecAPI: " + up.slice(0, 80))
      if (isOff(up) || !ms) { result[l] = null }
      else {
        const [v, title, game] = await Promise.all([dec("viewercount/" + l), dec("title/" + l), dec("game/" + l)])
        result[l] = { login: l, viewers: Number(v.replace(/\D/g, "")) || 0, title, game, started: now - ms }
      }
      checkedAt[l] = now
    } catch { failed.add(l) }
  }, start + BUDGET_MS)

  const done = Object.keys(result)
  await pool(done, 12, async (l) => {
    const now = checkedAt[l]
    const key = "log/" + l
    const sessions = ((await s.get(key, { type: "json" })) as Session[] | null) ?? []
    const st = result[l]
    let changed = false
    if (st) {
      let se = sessions.find((x) => !x.end) ?? sessions.find((x) => Math.abs(x.start - st.started) < 10 * 6e4)
      if (!se) { se = { id: l + "-" + st.started, start: st.started, end: null, last: now, peak: 0, sum: 0, n: 0 }; sessions.unshift(se) }
      Object.assign(se, { title: st.title, game: st.game, last: now, end: null,
        peak: Math.max(se.peak, st.viewers), sum: se.sum + st.viewers, n: se.n + 1 })
      changed = true
    } else {
      for (const se of sessions) if (!se.end) { se.end = se.last; changed = true }
    }
    if (changed) await s.setJSON(key, sessions)
  })

  // Live-Stand zusammenführen: nicht geprüfte behalten ihren letzten Stand
  const inList = new Set(all)
  const live: Record<string, Live> = {}
  for (const [l, v] of Object.entries(prev)) if (inList.has(l) && !(l in result)) live[l] = v
  for (const [l, v] of Object.entries(result)) if (v) live[l] = v
  for (const l of Object.keys(checkedAt)) if (!inList.has(l)) delete checkedAt[l]

  await s.setJSON("live", { t: Date.now(), live, checkedAt })
  await s.setJSON("avatars", avatars)
  return { total: all.length, checked: done.length, live: Object.keys(live).length, failed: failed.size, ms: Date.now() - start }
}
