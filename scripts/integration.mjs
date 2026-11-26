// Runs the `integration` vitest project against real servers on localhost: S3 and WebDAV from rclone, and MinIO in
// Docker for what rclone lacks (conditional writes, UploadPartCopy). All are started here on free ports and stopped
// and removed afterwards whatever the outcome.
import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const S3_KEY = 'AKIDLOCALTEST'
const S3_SECRET = 'local-test-secret'
const DAV_USER = 'drive'
const DAV_PASS = 'local-test-pass'
const BUCKET = 'box'
const MINIO_IMAGE = 'quay.io/minio/minio:RELEASE.2025-09-07T16-13-09Z.hotfix.7aa24e772'
const MINIO_USER = 'drive-minio-test'
const MINIO_PASS = 'drive-minio-test-secret'

const rclone = process.env.RCLONE
  ?? join(execFileSync('nix', ['build', 'nixpkgs#rclone^out', '--no-link', '--print-out-paths'], { encoding: 'utf8' }).trim(), 'bin', 'rclone')

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = createServer()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      server.close(() => resolve(port))
    })
  })

const listening = async (port, path = '/') => {
  for (let attempt = 0; attempt < 400; attempt++) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}${path}`)).status < 500) return
    } catch {
      await new Promise(resolve => setTimeout(resolve, 50))
    }
  }
  throw new Error(`Nothing listens on ${port}`)
}

const dir = mkdtempSync(join(tmpdir(), 'drive-integration-'))
mkdirSync(join(dir, 's3', BUCKET), { recursive: true })
mkdirSync(join(dir, 'dav'))
const [s3Port, davPort, minioPort] = [await freePort(), await freePort(), await freePort()]
const minio = `drive-integration-${process.pid}`
const servers = [
  ['serve', 's3', '--auth-key', `${S3_KEY},${S3_SECRET}`, '--addr', `127.0.0.1:${s3Port}`, join(dir, 's3')],
  ['serve', 'webdav', '--user', DAV_USER, '--pass', DAV_PASS, '--addr', `127.0.0.1:${davPort}`, join(dir, 'dav')],
].map(args => spawn(rclone, args, { stdio: 'ignore' }).on('error', error => console.error(error)))

const stop = () => {
  for (const server of servers) server.kill()
  try {
    execFileSync('docker', ['rm', '-f', minio], { stdio: 'ignore' })
  } catch {}
  rmSync(dir, { recursive: true, force: true })
}
process.on('SIGINT', () => {
  stop()
  process.exit(130)
})

let code = 1
try {
  execFileSync('docker', [
    'run', '-d', '--rm', '--name', minio, '-p', `127.0.0.1:${minioPort}:9000`,
    '-e', `MINIO_ROOT_USER=${MINIO_USER}`, '-e', `MINIO_ROOT_PASSWORD=${MINIO_PASS}`, MINIO_IMAGE, 'server', '/data',
  ], { stdio: 'ignore' })
  await Promise.all([listening(s3Port), listening(davPort), listening(minioPort, '/minio/health/live')])
  const env = {
    ...process.env,
    DRIVE_MINIO: JSON.stringify({ endpoint: `http://127.0.0.1:${minioPort}`, bucket: BUCKET, accessKeyId: MINIO_USER, secretAccessKey: MINIO_PASS }),
    DRIVE_S3: JSON.stringify({ endpoint: `http://127.0.0.1:${s3Port}`, bucket: BUCKET, accessKeyId: S3_KEY, secretAccessKey: S3_SECRET }),
    DRIVE_DAV: JSON.stringify({ url: `http://127.0.0.1:${davPort}/`, username: DAV_USER, password: DAV_PASS }),
  }
  const run = spawn('npx', ['vp', 'test', 'run', '--project', 'integration', ...process.argv.slice(2)], { stdio: 'inherit', env })
  code = await new Promise(resolve => run.on('exit', status => resolve(status ?? 1)))
} finally {
  stop()
}
process.exit(code)
