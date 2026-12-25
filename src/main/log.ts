import fs from 'node:fs'
import path from 'node:path'
import { stripAnsi } from './process'

/** A small, capped text log that is safe to inspect from the app. */
export class RunLog {
  readonly filePath: string
  private bytes = 0
  private truncated = false
  private readonly maxBytes: number

  constructor(filePath: string, header: string, maxBytes = 750_000) {
    this.filePath = filePath
    this.maxBytes = maxBytes
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    fs.writeFileSync(filePath, '', 'utf8')
    this.append(header.replace(/\r/g, '').trimEnd() + '\n')
  }

  private append(text: string): void {
    if (this.truncated) return
    const buf = Buffer.from(text, 'utf8')
    if (this.bytes + buf.length > this.maxBytes) {
      fs.appendFileSync(this.filePath, '\n[log truncated at 750 KB]\n', 'utf8')
      this.truncated = true
      return
    }
    fs.appendFileSync(this.filePath, buf)
    this.bytes += buf.length
  }

  line(stream: 'stdout' | 'stderr' | 'event' | 'error', text: string): void {
    const clean = stripAnsi(text).replace(/\r/g, '')
    for (const line of clean.split('\n')) {
      if (line.length === 0) continue
      this.append(`[${new Date().toISOString()}] ${stream.padEnd(6)} | ${line}\n`)
    }
  }

  raw(text: string): void {
    this.append(stripAnsi(text))
  }

  blank(): void {
    this.append('\n')
  }
}
