// Runs the `integration` vitest project against real servers on localhost: S3 and WebDAV from rclone, and SeaweedFS in
// Docker for what rclone lacks (conditional writes, UploadPartCopy). All are started here on free ports and stopped
// and removed afterwards whatever the outcome.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { run, startRclone, startSeaweed } from './servers.mjs'

const S3_KEY = 'AKIDLOCALTEST'
const S3_SECRET = 'local-test-secret'
const DAV_USER = 'drive'
const DAV_PASS = 'local-test-pass'
const BUCKET = 'box'
const SEAWEED_USER = 'drive-seaweed-test'
const SEAWEED_PASS = 'drive-seaweed-test-secret'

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
  const seaweed = await startSeaweed(`drive-integration-${process.pid}`, SEAWEED_USER, SEAWEED_PASS)
  servers.push(seaweed)
  await Promise.all(servers.map(server => server.ready()))
  code = await run('npx', ['vp', 'test', 'run', '--project', 'integration', ...process.argv.slice(2)], {
    DRIVE_SEAWEED: JSON.stringify({ endpoint: `http://127.0.0.1:${seaweed.port}`, bucket: BUCKET, accessKeyId: SEAWEED_USER, secretAccessKey: SEAWEED_PASS }),
    DRIVE_S3: JSON.stringify({ endpoint: `http://127.0.0.1:${s3.port}`, bucket: BUCKET, accessKeyId: S3_KEY, secretAccessKey: S3_SECRET }),
    DRIVE_DAV: JSON.stringify({ url: `http://127.0.0.1:${dav.port}/`, username: DAV_USER, password: DAV_PASS }),
  })
} finally {
  stop()
}
process.exit(code)
