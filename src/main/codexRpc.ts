import os from 'node:os'
import { killTree, spawnCli } from './process'

export interface RpcReply {
  result?: unknown
  error?: string
}

/**
 * Send one JSON-RPC request to `codex app-server`. The app-server supports
 * initialize, then model/list and account/rateLimits/read. It is read-only and
 * never starts a model turn.
 */
export function codexAppServerRequest(
  executable: string,
  method: string,
  params: Record<string, unknown>,
  timeoutMs = 12_000
): Promise<RpcReply> {
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawnCli>
    try {
      child = spawnCli(executable, ['app-server'], {
        cwd: os.homedir(),
        env: { ...process.env, NO_COLOR: '1' }
      })
    } catch (error) {
      resolve({ error: error instanceof Error ? error.message : String(error) })
      return
    }
    let buffer = ''
    let settled = false
    let initialized = false
    const finish = (reply: RpcReply): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      killTree(child)
      resolve(reply)
    }
    const timer = setTimeout(() => finish({ error: 'Codex app-server did not answer in time.' }), timeoutMs)
    timer.unref?.()
    const send = (message: unknown): void => {
      try {
        child.stdin?.write(`${JSON.stringify(message)}\n`)
      } catch {
        // The close/error handler reports the failure.
      }
    }
    const ask = (): void => {
      initialized = true
      send({ jsonrpc: '2.0', id: 2, method, params })
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8')
      let index = buffer.indexOf('\n')
      while (index >= 0) {
        const line = buffer.slice(0, index).trim()
        buffer = buffer.slice(index + 1)
        if (line) {
          try {
            const message = JSON.parse(line) as { id?: number | string; result?: unknown; error?: { message?: string } }
            if (message.id === 1 && message.result !== undefined && !initialized) {
              send({ jsonrpc: '2.0', method: 'initialized' })
              ask()
            } else if (message.id === 2) {
              if (message.error) finish({ error: message.error.message || 'Codex app-server refused the request.' })
              else finish({ result: message.result })
            }
          } catch {
            // app-server may print a log line; keep reading.
          }
        }
        index = buffer.indexOf('\n')
      }
    })
    child.stderr?.on('data', () => {
      // Keep the pipe drained. The close handler reports an exit failure.
    })
    child.on('error', (error) => finish({ error: error.message }))
    child.on('close', (code) => {
      finish({ error: `Codex app-server exited before answering (code ${code ?? 'unknown'}).` })
    })

    send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { clientInfo: { name: 'nucleus', version: '1.0.0' } }
    })
  })
}
