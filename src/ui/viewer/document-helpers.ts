import type { FileTheme, Host, ViewedFile } from '@banou/hitch/file'
import type { ByteSource } from '../../backends/port'

const MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  pdf: 'application/pdf',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xlsm: 'application/vnd.ms-excel.sheet.macroEnabled.12',
  xls: 'application/vnd.ms-excel',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  docm: 'application/vnd.ms-word.document.macroEnabled.12',
  dotx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.template',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  pptm: 'application/vnd.ms-powerpoint.presentation.macroEnabled.12',
  ppsx: 'application/vnd.openxmlformats-officedocument.presentationml.slideshow',
  potx: 'application/vnd.openxmlformats-officedocument.presentationml.template',
}

/** Appends `.pdf` for extensionless PDF bytes so Hitch picks the PDF reader while Drive keeps the real name. */
export const viewerFileName = (name: string, format: 'pdf' | 'office'): string =>
  format === 'pdf' && !name.toLowerCase().endsWith('.pdf') ? `${name}.pdf` : name

/** Standard MIME type for supported document endings. */
export const mimeOf = (name: string): string => {
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
  return MIME_BY_EXTENSION[ext] ?? 'application/octet-stream'
}

/** Adapts Drive's streaming `ByteSource` to Hitch's ranged `ArrayBuffer` reader. */
export const makeViewedFile = (
  name: string,
  format: 'pdf' | 'office',
  source: ByteSource,
  signal: AbortSignal,
): ViewedFile => {
  const viewerName = viewerFileName(name, format)
  return {
    name: viewerName,
    type: mimeOf(viewerName),
    size: source.size,
    read: async (from, to) => {
      const start = Math.max(0, Math.min(from, source.size))
      const end = Math.max(start, Math.min(to, source.size))
      if (start === end) return new ArrayBuffer(0)
      const buffer = await new Response(source.read(start, end, signal)).arrayBuffer()
      if (buffer.byteLength !== end - start) {
        throw new Error(`Expected ${end - start} bytes, got ${buffer.byteLength}.`)
      }
      return buffer
    },
  }
}

/** Opens only http and https URLs from viewer frames in a new tab. */
export const openSafeUrl = (url: string): void => {
  try {
    const parsed = new URL(url)
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      window.open(parsed.href, '_blank', 'noopener,noreferrer')
    }
  } catch {}
}

/** Replays unhandled viewer keys on the container element inside the viewer dialog so `ViewerFrame` handles them. */
export const forwardKey = (element: HTMLElement, pressed: Parameters<Host['key']>[0]): void => {
  element.dispatchEvent(new KeyboardEvent('keydown', { ...pressed, bubbles: true, cancelable: true }))
}

const readVar = (style: CSSStyleDeclaration, name: string): string | undefined => {
  const value = style.getPropertyValue(name).trim()
  return value || undefined
}

/** Reads Drive's computed theme tokens for Hitch's viewer frame. */
export const readTheme = (element: HTMLElement): FileTheme => {
  const style = getComputedStyle(element)
  const docTheme = document.documentElement.getAttribute('data-theme')
  const mode = style.colorScheme === 'dark'
    ? 'dark'
    : style.colorScheme === 'light'
      ? 'light'
      : docTheme === 'dark' || docTheme === 'light'
        ? docTheme
        : typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches
          ? 'dark'
          : 'light'
  const theme: FileTheme = { mode }
  const canvas = readVar(style, '--bg')
  const surface = readVar(style, '--surface')
  const raised = readVar(style, '--elevated')
  const border = readVar(style, '--border')
  const hover = readVar(style, '--hover-wash')
  const text = readVar(style, '--text')
  const muted = readVar(style, '--muted')
  const accent = readVar(style, '--accent')
  if (canvas) theme.canvas = canvas
  if (surface) theme.surface = surface
  if (raised) theme.raised = raised
  if (border) theme.border = border
  if (hover) theme.hover = hover
  if (text) theme.text = text
  if (muted) theme.muted = muted
  if (accent) theme.accent = accent
  return theme
}
