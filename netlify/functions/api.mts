import type { Config, Context } from "@netlify/functions"
import { store, poll, getUserList, migrateLegacy, saveRaid, LOGIN_RE, type Session } from "../lib/radar.mts"

const json = (d: unknown, status = 200) => Response.json(d, { status, headers: { "cache-control": "no-store" } })

// Zugriff: Twitch-Login (jeder Account hat eigene Daten) oder Sync-Schlüssel (= Besitzer)
const tokenCache = new Map<string, { login: string; until: number }>()
async function twitchLogin(token: string): Promise<string | null> {
  const c = tokenCache.get(token)
  if (c && c.until > Date.now()) return c.login
  const r = await fetch("https://id.twitch.tv/oauth2/validate", { headers: { Authorization: "OAuth " + token } })
  if (!r.ok) return null
  const login = String((await r.json()).login || "").toLowerCase()
  tokenCache.set(token, { login, until: Date.now() + 5 * 60e3 })
  return login
}

/** Liefert den Twitch-Login des Aufrufers. Sync-Schlüssel = Besitzer (erster Eintrag in ALLOWED_LOGINS). */
async function whoAmI(req: Request): Promise<string | null> {
  const owner = (Netlify.env.get("ALLOWED_LOGINS") || "").toLowerCase().split(",")[0]?.trim()
  const key = Netlify.env.get("SYNC_KEY")
  if (key && owner && req.headers.get("x-sync-key") === key) return owner
  const bearer = req.headers.get("authorization")?.match(/^Bearer (\S+)$/)?.[1]
  if (!bearer) return null
  const login = await twitchLogin(bearer).catch(() => null)
  return login && LOGIN_RE.test(login) ? login : null
}

export default async (req: Request, context: Context) => {
  const user = await whoAmI(req)
  if (!user) return json({ error: "unauthorized" }, 401)
  const owner = (Netlify.env.get("ALLOWED_LOGINS") || "").toLowerCase().split(",")[0]?.trim()
  if (user === owner) await migrateLegacy(user)

  const s = store()
  const action = context.params.action

  if (req.method === "GET" && action === "state") {
    const list = await getUserList(user)
    const [liveDoc, avatars, logs, raidLists, prefs] = await Promise.all([
      s.get("live", { type: "json" }),
      s.get("avatars", { type: "json" }),
      Promise.all(list.map(async (l) => [l, ((await s.get("log/" + l, { type: "json" })) as Session[] | null) ?? []] as const)),
      Promise.all(list.map(async (l) => (await s.list({ prefix: `r/${l}/` })).blobs.map((b) => b.key))),
      s.get(`u/${user}/prefs`, { type: "json" }),
    ])
    const keys = [...new Set(raidLists.flat())]
    const seen = new Set<string>()
    const raids = (await Promise.all(keys.map((k) => s.get(k, { type: "json" }))))
      .filter((r: any) => r && !seen.has(r.t + r.to + r.from) && seen.add(r.t + r.to + r.from))
    // Live-Daten nur für die eigene Liste
    const allLive = (liveDoc as any)?.live ?? {}
    const live = { t: (liveDoc as any)?.t ?? 0, live: Object.fromEntries(list.filter((l) => allLive[l]).map((l) => [l, allLive[l]])) }
    return json({ user, list, live, avatars: avatars ?? {}, logs: Object.fromEntries(logs), raids, prefs: prefs ?? { fav: [], hidden: [] } })
  }

  if (req.method === "POST" && action === "list") {
    const body = await req.json().catch(() => null)
    const list = Array.isArray(body?.list) ? [...new Set(body.list.map((x: unknown) => String(x).toLowerCase()))].filter((x) => LOGIN_RE.test(x as string)) : null
    if (!list) return json({ error: "bad list" }, 400)
    await s.setJSON(`u/${user}/list`, list)
    return json({ ok: true, list })
  }

  if (req.method === "POST" && action === "prefs") {
    const b = await req.json().catch(() => null)
    const clean = (a: unknown) => Array.isArray(a) ? [...new Set(a.map((x) => String(x).toLowerCase()))].filter((x) => LOGIN_RE.test(x)) : []
    const prefs = { fav: clean(b?.fav), hidden: clean(b?.hidden) }
    await s.setJSON(`u/${user}/prefs`, prefs)
    return json({ ok: true, prefs })
  }

  if (req.method === "POST" && action === "raid") {
    const b = await req.json().catch(() => null)
    const to = String(b?.to ?? "").toLowerCase(), from = String(b?.from ?? "").toLowerCase()
    const v = Math.max(0, Number(b?.v) || 0), t = Number(b?.t) || Date.now()
    if (!LOGIN_RE.test(to) || !LOGIN_RE.test(from)) return json({ error: "bad raid" }, 400)
    const mine = await getUserList(user)
    if (!mine.includes(to) && !mine.includes(from)) return json({ error: "not in list" }, 400)
    const modified = await saveRaid({ to, from, v, t })
    return json({ ok: true, stored: modified })
  }

  if (req.method === "POST" && action === "refresh") {
    // Manuelles Aktualisieren prüft nur die eigene Liste
    const mine = await getUserList(user)
    return json({ ok: true, ...(await poll(mine)) })
  }

  return json({ error: "not found" }, 404)
}

export const config: Config = {
  path: "/api/:action",
  method: ["GET", "POST"],
}
