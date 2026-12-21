// The real storage servers the integration and storage browser runs start on free localhost ports: SeaweedFS in Docker,
// rclone's S3 and WebDAV servers, and a proxy that adds CORS to a server that has none. Each start answers a stop.
import { execFileSync, spawn } from 'node:child_process'
import { createServer as createHttpServer, request } from 'node:http'
import { createServer } from 'node:net'

// Pinned by digest, because the defaults of `mini` change between releases.
const SEAWEED_IMAGE = 'chrislusf/seaweedfs:4.47@sha256:ce9e796f1fe6f06968f4c04bdaf8f678dad9c8acdfef3d244133d71bfa6bf882'

export const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })

export const listening = async (port, path = '/') => {
  for (let attempt = 0; attempt < 400; attempt++) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}${path}`)).status < 500) return
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  throw new Error(`Nothing listens on ${port}`)
}

let binary = process.env.RCLONE

const rclone = () =>
  binary ??= `${execFileSync('nix', ['build', 'nixpkgs#rclone^out', '--no-link', '--print-out-paths'], { encoding: 'utf8' }).trim()}/bin/rclone`

/** `rclone serve <kind> <args>` over `dir`. */
export const startRclone = async (kind, args, dir) => {
  const port = await freePort()
  const server = spawn(rclone(), ['serve', kind, ...args, '--addr', `127.0.0.1:${port}`, dir], { stdio: 'ignore' })
  server.on('error', error => console.error(error))
  return { port, ready: () => listening(port), stop: () => server.kill() }
}

/** SeaweedFS's S3 server, with `user` and `password` as its keys. */
export const startSeaweed = async (name, user, password) => {
  const port = await freePort()
  const stop = () => {
    try {
      execFileSync('docker', ['rm', '-f', name], { stdio: 'ignore' })
    } catch {}
  }
  execFileSync('docker', [
    'run', '-d', '--rm', '--name', name, '-p', `127.0.0.1:${port}:8333`,
    '-e', `AWS_ACCESS_KEY_ID=${user}`, '-e', `AWS_SECRET_ACCESS_KEY=${password}`, SEAWEED_IMAGE,
    'mini', '-dir=/data', '-admin.ui=false', '-webdav=false', '-s3.port.iceberg=0', '-s3.port.lance=0',
    '-master.telemetry=false', '-s3.autoCreateBucket=false',
  ], { stdio: ['ignore', 'ignore', 'inherit'] })
  return { port, ready: () => listening(port, '/healthz'), stop }
}

/** Runs `command` with `env` added, and answers its exit code. */
export const run = (command, args, env) =>
  new Promise(resolve => {
    spawn(command, args, { stdio: 'inherit', env: { ...process.env, ...env } }).on('exit', status => resolve(status ?? 1))
  })

const CORS_METHODS = 'GET, HEAD, PUT, DELETE, PROPFIND, MKCOL, COPY, MOVE, OPTIONS'
const CORS_HEADERS = 'authorization, content-type, depth, destination, overwrite, range, if-none-match'
const CORS_EXPOSED = 'content-length, content-range, etag'

/**
 * Forwards every request to `target` on localhost with its Host unchanged (so a WebDAV Destination still names the
 * server it reached), answers preflights itself, and lets any origin read the answers.
 */
export const startCorsProxy = target =>
  new Promise(resolve => {
    const server = createHttpServer((req, res) => {
      const cors = { 'access-control-allow-origin': req.headers.origin ?? '*', vary: 'origin', 'access-control-expose-headers': CORS_EXPOSED }
      if (req.method === 'OPTIONS' && req.headers['access-control-request-method']) {
        res.writeHead(204, { ...cors, 'access-control-allow-methods': CORS_METHODS, 'access-control-allow-headers': CORS_HEADERS })
        return res.end()
      }
      const upstream = request({ host: '127.0.0.1', port: target, method: req.method, path: req.url, headers: req.headers }, answer => {
        res.writeHead(answer.statusCode ?? 502, { ...answer.headers, ...cors })
        answer.pipe(res)
      })
      upstream.on('error', () => {
        res.writeHead(502, cors)
        res.end()
      })
      req.pipe(upstream)
    })
    server.listen(0, '127.0.0.1', () => resolve({
      port: server.address().port,
      ready: () => listening(server.address().port),
      stop: () => {
        server.closeAllConnections()
        server.close()
      },
    }))
  })
