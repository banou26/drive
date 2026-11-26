import type { HttpTransport } from '../http-transport'
import type { PutObjectInput, S3BackendConfig } from '../types'
import { encodeS3KeyPath, signS3Request } from './s3-sigv4'
import {
  createObjectExistsError,
  createRangedHttpReadable,
  forEachStreamPart,
  formatCorsHint,
  joinLocator,
  readInputToBytes,
  type RawStorageAdapter,
} from './types'

const MULTIPART_PART_SIZE = 8 * 1024 * 1024

const extractXmlTag = (xml: string, tag: string): string | null => {
  const match = new RegExp(`<${tag}[^>]*>([^<]+)</${tag}>`, 'i').exec(xml)
  return match?.[1]?.trim() ?? null
}

const escapeXml = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')

/** Default CORS policy JSON users can copy into S3 / R2 / B2 bucket settings for the active origin. */
export const buildS3CorsHintJson = (
  origin = typeof location !== 'undefined' ? location.origin : 'https://drive.fkn.app',
): string =>
  JSON.stringify([
    {
      AllowedOrigins: [origin],
      AllowedMethods: ['GET', 'PUT', 'POST', 'DELETE', 'HEAD'],
      AllowedHeaders: ['*'],
      ExposeHeaders: ['ETag', 'Content-Range', 'Content-Length'],
    },
  ], null, 2)

export const S3_CORS_HINT_JSON = buildS3CorsHintJson('https://drive.fkn.app')

export const createS3Adapter = (
  config: S3BackendConfig,
  transport: HttpTransport,
  options: { multipartThresholdBytes?: number } = {},
): RawStorageAdapter => {
  const partThreshold = options.multipartThresholdBytes ?? MULTIPART_PART_SIZE
  const fullKey = (locator: string) => joinLocator(config.prefix, locator)

  const abortMultipart = async (key: string, uploadId: string) => {
    try {
      const signed = await signS3Request({
        config,
        method: 'DELETE',
        key,
        query: [['uploadId', uploadId]],
      })
      const { response } = await transport.request(signed.url, {
        method: 'DELETE',
        headers: signed.headers,
        allowRelay: false,
      })
      void response.body?.cancel().catch(() => {})
    } catch {
      // Best-effort abort of incomplete multipart upload.
    }
  }

  const checkKeyExists = async (key: string): Promise<boolean> => {
    const signed = await signS3Request({
      config,
      method: 'GET',
      key,
      extraHeaders: { range: 'bytes=0-0' },
    })
    const { response } = await transport.request(signed.url, {
      method: 'GET',
      headers: signed.headers,
      fresh: true,
      allowRelay: config.encrypted,
    })
    if (response.status === 200 || response.status === 206 || response.status === 416) {
      void response.body?.cancel().catch(() => {})
      return true
    }
    if (response.status === 404) {
      void response.body?.cancel().catch(() => {})
      return false
    }
    if (response.status === 403) {
      const xml = await response.text().catch(() => '')
      if (extractXmlTag(xml, 'Code') === 'NoSuchKey') return false
    } else {
      void response.body?.cancel().catch(() => {})
    }
    throw new Error(`S3 check failed (${response.status})`)
  }

  return {
    kind: 's3',

    putRaw: async (locator, data: PutObjectInput, opts) => {
      const key = fullKey(locator)
      const total = data instanceof Blob ? data.size : data.size
      const contentType = opts?.contentType || 'application/octet-stream'

      if (total <= partThreshold) {
        const bytes = await readInputToBytes(data, opts?.signal, opts?.onProgress)
        const extraHeaders: Record<string, string> = { 'content-type': contentType }
        if (opts?.createOnly) extraHeaders['if-none-match'] = '*'
        const signed = await signS3Request({
          config,
          method: 'PUT',
          key,
          body: bytes,
          extraHeaders,
        })
        const { response } = await transport.request(signed.url, {
          method: 'PUT',
          headers: signed.headers,
          body: bytes,
          signal: opts?.signal,
          allowRelay: false,
        })
        const bodyText = await response.text().catch(() => '')
        if (opts?.createOnly && response.status === 412) {
          throw createObjectExistsError(locator)
        }
        if (!response.ok) {
          throw new Error(`S3 upload failed (${response.status}): ${extractXmlTag(bodyText, 'Message') ?? response.status}`)
        }
        return { size: bytes.byteLength }
      }

      if (opts?.createOnly && (await checkKeyExists(key))) {
        throw createObjectExistsError(locator)
      }

      const initSigned = await signS3Request({
        config,
        method: 'POST',
        key,
        query: [['uploads', '']],
        extraHeaders: { 'content-type': contentType },
      })
      const initRes = await transport.request(initSigned.url, {
        method: 'POST',
        headers: initSigned.headers,
        signal: opts?.signal,
        allowRelay: false,
      })
      const initXml = await initRes.response.text()
      if (!initRes.response.ok) {
        throw new Error(`S3 multipart start failed (${initRes.response.status}): ${extractXmlTag(initXml, 'Message') ?? ''}`)
      }
      const uploadId = extractXmlTag(initXml, 'UploadId')
      if (!uploadId) throw new Error('S3 multipart start response missing UploadId')

      const parts: Array<{ partNumber: number, etag: string }> = []
      try {
        await forEachStreamPart(
          data,
          partThreshold,
          async (partBytes, partNumber, loaded, totalBytes) => {
            const partSigned = await signS3Request({
              config,
              method: 'PUT',
              key,
              query: [
                ['partNumber', String(partNumber)],
                ['uploadId', uploadId],
              ],
              body: partBytes,
            })
            const { response } = await transport.request(partSigned.url, {
              method: 'PUT',
              headers: partSigned.headers,
              body: partBytes,
              signal: opts?.signal,
              allowRelay: false,
            })
            void response.body?.cancel().catch(() => {})
            if (!response.ok) {
              throw new Error(`S3 multipart upload failed on part ${partNumber} (${response.status})`)
            }
            const etag = response.headers.get('etag')
            if (!etag) {
              throw new Error('S3 multipart part response missing ETag header (expose ETag in bucket CORS)')
            }
            parts.push({ partNumber, etag })
            opts?.onProgress?.({ loaded, total: totalBytes })
          },
          opts?.signal,
        )

        const completeXml = `<CompleteMultipartUpload>${parts
          .map((p) => `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>${escapeXml(p.etag)}</ETag></Part>`)
          .join('')}</CompleteMultipartUpload>`
        const completeHeaders: Record<string, string> = { 'content-type': 'application/xml' }
        if (opts?.createOnly) completeHeaders['if-none-match'] = '*'
        const completeSigned = await signS3Request({
          config,
          method: 'POST',
          key,
          query: [['uploadId', uploadId]],
          body: completeXml,
          extraHeaders: completeHeaders,
        })
        const { response } = await transport.request(completeSigned.url, {
          method: 'POST',
          headers: completeSigned.headers,
          body: completeXml,
          signal: opts?.signal,
          allowRelay: false,
        })
        const completeBody = await response.text().catch(() => '')
        if (opts?.createOnly && response.status === 412) {
          throw createObjectExistsError(locator)
        }
        if (!response.ok) {
          throw new Error(`S3 multipart finish failed (${response.status}): ${extractXmlTag(completeBody, 'Message') ?? ''}`)
        }
        return { size: total }
      } catch (error) {
        await abortMultipart(key, uploadId)
        throw error
      }
    },

    getRaw: async (locator, opts) => {
      const key = fullKey(locator)
      return createRangedHttpReadable({
        expectedSize: opts?.expectedSize,
        signal: opts?.signal,
        fetchRange: async (rangeHeader, sig) => {
          const extraHeaders: Record<string, string> = {}
          if (rangeHeader) extraHeaders.range = rangeHeader
          const signed = await signS3Request({
            config,
            method: 'GET',
            key,
            extraHeaders,
          })
          const { response } = await transport.request(signed.url, {
            method: 'GET',
            headers: signed.headers,
            signal: sig,
            fresh: true,
            allowRelay: config.encrypted,
          })
          return response
        },
      })
    },

    deleteRaw: async (locator) => {
      const key = fullKey(locator)
      const signed = await signS3Request({ config, method: 'DELETE', key })
      const { response } = await transport.request(signed.url, {
        method: 'DELETE',
        headers: signed.headers,
        allowRelay: false,
      })
      void response.body?.cancel().catch(() => {})
      if (!response.ok && response.status !== 404) {
        throw new Error(`S3 delete failed (${response.status})`)
      }
    },

    exists: async (locator) => checkKeyExists(fullKey(locator)),

    copyRaw: async (fromLocator, toLocator, opts) => {
      if (fromLocator === toLocator) {
        if (opts?.createOnly) throw createObjectExistsError(toLocator)
        return
      }
      const fromKey = fullKey(fromLocator)
      const toKey = fullKey(toLocator)
      const extraHeaders: Record<string, string> = {
        'x-amz-copy-source': `/${encodeS3KeyPath(`${config.bucket}/${fromKey}`)}`,
      }
      if (opts?.createOnly) extraHeaders['if-none-match'] = '*'
      const signedCopy = await signS3Request({
        config,
        method: 'PUT',
        key: toKey,
        extraHeaders,
      })
      const { response } = await transport.request(signedCopy.url, {
        method: 'PUT',
        headers: signedCopy.headers,
        allowRelay: false,
      })
      const copyBody = await response.text().catch(() => '')
      if (opts?.createOnly && response.status === 412) {
        throw createObjectExistsError(toLocator)
      }
      if (!response.ok || /<Error[\s>]/i.test(copyBody)) {
        throw new Error(`S3 copy failed (${response.status}): ${extractXmlTag(copyBody, 'Message') ?? extractXmlTag(copyBody, 'Code') ?? ''}`)
      }
    },

    testConnection: async () => {
      try {
        const listQuery: Array<[string, string]> = [
          ['list-type', '2'],
          ['max-keys', '1'],
        ]
        const cleanPrefix = (config.prefix ?? '').replace(/^\/+|\/+$/g, '')
        if (cleanPrefix) listQuery.push(['prefix', `${cleanPrefix}/`])
        const signedList = await signS3Request({
          config,
          method: 'GET',
          key: '',
          query: listQuery,
        })
        const listed = await transport.request(signedList.url, {
          method: 'GET',
          headers: signedList.headers,
          fresh: true,
          allowRelay: config.encrypted,
        })
        const listBody = await listed.response.text().catch(() => '')
        if (!listed.response.ok) {
          return {
            ok: false,
            canWrite: false,
            via: listed.via,
            message: `Bucket read failed (${listed.response.status}): ${extractXmlTag(listBody, 'Message') ?? 'Check credentials and bucket'}`,
          }
        }

        const probeLocator = `.fkn-drive/.probe-${crypto.randomUUID()}`
        const probeKey = fullKey(probeLocator)
        const probeBytes = new Uint8Array([1])
        try {
          const signedPut = await signS3Request({
            config,
            method: 'PUT',
            key: probeKey,
            body: probeBytes,
            extraHeaders: { 'content-type': 'application/octet-stream' },
          })
          const putRes = await transport.request(signedPut.url, {
            method: 'PUT',
            headers: signedPut.headers,
            body: probeBytes,
            allowRelay: false,
          })
          void putRes.response.body?.cancel().catch(() => {})
          if (!putRes.response.ok) {
            return {
              ok: false,
              canWrite: false,
              via: putRes.via,
              message: `Bucket write failed (${putRes.response.status})`,
            }
          }

          const signedDel = await signS3Request({ config, method: 'DELETE', key: probeKey })
          const delRes = await transport.request(signedDel.url, {
            method: 'DELETE',
            headers: signedDel.headers,
            allowRelay: false,
          })
          void delRes.response.body?.cancel().catch(() => {})
          return {
            ok: true,
            canWrite: true,
            via: 'direct',
            message: 'Connected (read & write verified)',
          }
        } catch (writeErr) {
          return {
            ok: true,
            canWrite: false,
            via: listed.via,
            message: writeErr instanceof Error ? writeErr.message : 'Write probe failed',
            corsHint: formatCorsHint(writeErr, 's3'),
          }
        }
      } catch (error) {
        return {
          ok: false,
          canWrite: false,
          message: error instanceof Error ? error.message : 'Unable to connect to S3 endpoint',
          corsHint: formatCorsHint(error, 's3'),
        }
      }
    },
  }
}
