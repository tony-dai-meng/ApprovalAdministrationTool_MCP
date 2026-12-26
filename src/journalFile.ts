import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { JournalData, JournalStore } from './services/journal'

/** The journal in a file, so what an action left behind is known after the server has been closed. */
export function fileStore(folder: string): JournalStore {
  const path = join(folder, 'journal.json')
  const read = async (): Promise<Partial<JournalData>> => {
    let text: string
    try {
      text = await readFile(path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
      throw error
    }
    try {
      return JSON.parse(text) as Partial<JournalData>
    } catch {
      throw new Error(`The record of unfinished actions, ${path}, cannot be read. Repair it, or move it away if nothing in it matters.`)
    }
  }
  return {
    getSettings: read,
    async setSetting(key, value) {
      mkdirSync(folder, { recursive: true })
      const temporary = `${path}.${process.pid}.tmp`
      await writeFile(temporary, JSON.stringify({ ...await read(), [key]: value }, null, 2), { mode: 0o600 })
      await rename(temporary, path) // so that closing in the middle never leaves half a file
    },
  }
}

export type Lock = () => () => void

/** Lets one action run at a time, also when several AI apps have each started this server. Returns what ends it. */
export function fileLock(folder: string): Lock {
  const path = join(folder, 'action.lock')
  return () => {
    mkdirSync(folder, { recursive: true })
    for (let attempt = 0; ; attempt++) {
      try {
        const file = openSync(path, 'wx', 0o600)
        writeSync(file, String(process.pid))
        closeSync(file)
        return () => rmSync(path, { force: true })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        if (attempt > 0 || isRunning(holderOf(path))) {
          throw new Error(`Another action is running, perhaps from another app. Try again when it has finished. (If none is, delete ${path}.)`)
        }
        rmSync(path, { force: true }) // left by a server that was closed in the middle
      }
    }
  }
}

function holderOf(path: string): number {
  try {
    return Number(readFileSync(path, 'utf8'))
  } catch {
    return 0
  }
}

function isRunning(pid: number): boolean {
  if (!pid) return true // only just made, and not written yet
  try {
    process.kill(pid, 0) // signal 0 only asks
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}
