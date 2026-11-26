// A signing slip is refused by every S3 host at once, so the signer is pinned to the answers AWS publishes for its
// own examples, not to answers it produced itself.
import { describe, expect, test } from 'vite-plus/test'

import { presignGet, sha256Hex, signRequest } from '../../src/backends/raw/sigv4'

// The credentials, bucket and time every example on these AWS pages uses:
// https://docs.aws.amazon.com/AmazonS3/latest/API/sig-v4-header-based-auth.html
// https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-query-string-auth.html
const EXAMPLE = {
  endpoint: 'https://s3.amazonaws.com',
  region: 'us-east-1',
  bucket: 'examplebucket',
  accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  pathStyle: false,
}
const NOW = Date.UTC(2013, 4, 24)
const EMPTY = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
const CREDENTIAL = 'Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request'

describe('header signing, the examples of "Signature Calculations for the Authorization Header"', () => {
  test('GET Object with a Range header', async () => {
    const signed = await signRequest(EXAMPLE, { method: 'GET', key: 'test.txt', headers: { Range: 'bytes=0-9' }, payload: EMPTY, now: NOW })
    expect(signed.url).toBe('https://examplebucket.s3.amazonaws.com/test.txt')
    expect(signed.headers.authorization).toBe(
      `AWS4-HMAC-SHA256 ${CREDENTIAL}, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, `
      + 'Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41',
    )
    expect(signed.headers).toMatchObject({ 'x-amz-date': '20130524T000000Z', 'x-amz-content-sha256': EMPTY, range: 'bytes=0-9' })
    expect(signed.headers).not.toHaveProperty('host')
  })

  test('PUT Object with a body and a key that needs encoding', async () => {
    const payload = await sha256Hex('Welcome to Amazon S3.')
    expect(payload).toBe('44ce7dd67c959e0d3524ffac1771dfbba87d2b6b4b4e99e42034a8b803f8b072')
    const signed = await signRequest(EXAMPLE, {
      method: 'PUT',
      key: 'test$file.text',
      headers: { Date: 'Fri, 24 May 2013 00:00:00 GMT', 'x-amz-storage-class': 'REDUCED_REDUNDANCY' },
      payload,
      now: NOW,
    })
    expect(signed.url).toBe('https://examplebucket.s3.amazonaws.com/test%24file.text')
    expect(signed.headers.authorization).toBe(
      `AWS4-HMAC-SHA256 ${CREDENTIAL}, SignedHeaders=date;host;x-amz-content-sha256;x-amz-date;x-amz-storage-class, `
      + 'Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd',
    )
  })

  test('GET Bucket Lifecycle, a query parameter without a value', async () => {
    const signed = await signRequest(EXAMPLE, { method: 'GET', key: '', query: [['lifecycle', '']], payload: EMPTY, now: NOW })
    expect(signed.headers.authorization).toMatch(/Signature=fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543$/)
  })

  test('Get Bucket (List Objects), query parameters out of order', async () => {
    const signed = await signRequest(EXAMPLE, { method: 'GET', key: '', query: [['prefix', 'J'], ['max-keys', '2']], payload: EMPTY, now: NOW })
    expect(signed.url).toBe('https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J')
    expect(signed.headers.authorization).toMatch(/Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7$/)
  })
})

describe('query signing, the example of "Authenticating Requests: Using Query Parameters"', () => {
  test('a presigned GET valid for 86400 seconds', async () => {
    expect(await presignGet(EXAMPLE, { key: 'test.txt', now: NOW, expires: 86_400 })).toBe(
      'https://examplebucket.s3.amazonaws.com/test.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256'
      + '&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request'
      + '&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host'
      + '&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404',
    )
  })
})

describe('path style', () => {
  test('puts the bucket in the path and keeps the endpoint port', async () => {
    const config = { ...EXAMPLE, endpoint: 'http://127.0.0.1:9000', pathStyle: true }
    const signed = await signRequest(config, { method: 'GET', key: 'a b/c.txt', payload: EMPTY, now: NOW })
    expect(signed.url).toBe('http://127.0.0.1:9000/examplebucket/a%20b/c.txt')
    const url = await presignGet(config, { key: 'a b/c.txt', now: NOW, expires: 900 })
    expect(url.startsWith('http://127.0.0.1:9000/examplebucket/a%20b/c.txt?X-Amz-Algorithm=')).toBe(true)
  })
})
