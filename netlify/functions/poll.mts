import type { Config } from "@netlify/functions"
import { poll } from "../lib/radar.mts"

// Läuft rund um die Uhr alle 2 Minuten (UTC-Cron, zeitzonenunabhängig).
export default async () => {
  const r = await poll()
  console.log("poll", JSON.stringify(r))
}

export const config: Config = {
  schedule: "*/2 * * * *",
}
