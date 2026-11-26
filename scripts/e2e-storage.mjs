// Runs the storage journeys in tests/e2e-storage on the test build against real servers: MinIO for S3, which answers
// CORS itself, and rclone's WebDAV behind a proxy that adds CORS. Everything started here is stopped afterwards.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { run, startCorsProxy, startMinio, startRclone } from './servers.mjs'

const MINIO_USER = 'drive-e2e-storage'
const MINIO_PASS = 'drive-e2e-storage-secret'
const DAV_USER = 'drive'
const DAV_PASS = 'local-test-pass'

const dir = mkdtempSync(join(tmpdir(), 'drive-e2e-storage-'))
const servers = []

const stop = () => {
  for (const server of servers.reverse()) server.stop()
  rmSync(dir, { recursive: true, force: true })
}
process.on('SIGINT', () => {
  stop()
  process.exit(130)
})

let code = 1
try {
  const minio = await startMinio(`drive-e2e-storage-${process.pid}`, MINIO_USER, MINIO_PASS)
  servers.push(minio)
  const dav = await startRclone('webdav', ['--user', DAV_USER, '--pass', DAV_PASS], dir)
  servers.push(dav)
  const proxy = await startCorsProxy(dav.port)
  servers.push(proxy)
  await Promise.all(servers.map(server => server.ready()))
  code = await run('npx', ['playwright', 'test', '-c', 'playwright.storage.config.ts', ...process.argv.slice(2)], {
    DRIVE_TEST_PORT: process.env.DRIVE_TEST_PORT ?? '4582',
    DRIVE_MINIO: JSON.stringify({ endpoint: `http://127.0.0.1:${minio.port}`, accessKeyId: MINIO_USER, secretAccessKey: MINIO_PASS }),
    DRIVE_DAV: JSON.stringify({ url: `http://127.0.0.1:${proxy.port}/`, username: DAV_USER, password: DAV_PASS }),
  })
} finally {
  stop()
}
process.exit(code)
