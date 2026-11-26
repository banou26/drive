// Runs the `integration` vitest project against real servers on localhost: S3 and WebDAV from rclone, and MinIO in
// Docker for what rclone lacks (conditional writes, UploadPartCopy). All are started here on free ports and stopped
// and removed afterwards whatever the outcome.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { run, startMinio, startRclone } from './servers.mjs'

const S3_KEY = 'AKIDLOCALTEST'
const S3_SECRET = 'local-test-secret'
const DAV_USER = 'drive'
const DAV_PASS = 'local-test-pass'
const BUCKET = 'box'
const MINIO_USER = 'drive-minio-test'
const MINIO_PASS = 'drive-minio-test-secret'

const dir = mkdtempSync(join(tmpdir(), 'drive-integration-'))
mkdirSync(join(dir, 's3', BUCKET), { recursive: true })
mkdirSync(join(dir, 'dav'))
const servers = []

const stop = () => {
  for (const server of servers) server.stop()
  rmSync(dir, { recursive: true, force: true })
}
process.on('SIGINT', () => {
  stop()
  process.exit(130)
})

let code = 1
try {
  const s3 = await startRclone('s3', ['--auth-key', `${S3_KEY},${S3_SECRET}`], join(dir, 's3'))
  servers.push(s3)
  const dav = await startRclone('webdav', ['--user', DAV_USER, '--pass', DAV_PASS], join(dir, 'dav'))
  servers.push(dav)
  const minio = await startMinio(`drive-integration-${process.pid}`, MINIO_USER, MINIO_PASS)
  servers.push(minio)
  await Promise.all(servers.map(server => server.ready()))
  code = await run('npx', ['vp', 'test', 'run', '--project', 'integration', ...process.argv.slice(2)], {
    DRIVE_MINIO: JSON.stringify({ endpoint: `http://127.0.0.1:${minio.port}`, bucket: BUCKET, accessKeyId: MINIO_USER, secretAccessKey: MINIO_PASS }),
    DRIVE_S3: JSON.stringify({ endpoint: `http://127.0.0.1:${s3.port}`, bucket: BUCKET, accessKeyId: S3_KEY, secretAccessKey: S3_SECRET }),
    DRIVE_DAV: JSON.stringify({ url: `http://127.0.0.1:${dav.port}/`, username: DAV_USER, password: DAV_PASS }),
  })
} finally {
  stop()
}
process.exit(code)
