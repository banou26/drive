const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: '\'' }

const unescape = (text: string): string =>
  text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (!name.startsWith('#')) return ENTITIES[name] ?? whole
    return String.fromCodePoint(/^#x/i.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1)))
  })

export const escapeXml = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

const element = (name: string) => new RegExp(`<(?:[\\w-]+:)?${name}\\b[^>]*>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`, 'gi')

/** The inner text of every `name` element, with or without a namespace prefix. Enough for S3 and WebDAV answers. */
export const xmlAll = (xml: string, name: string): string[] => [...xml.matchAll(element(name))].map(match => match[1] ?? '')

export const xmlText = (xml: string, name: string): string | null => {
  const first = xmlAll(xml, name)[0]
  return first === undefined ? null : unescape(first.trim())
}
