import type { ShareManifest } from '../domain/types'

/** A name as one path segment: no separators or control characters, and never empty, `.` or `..`. */
export const segment = (name: string): string => {
  const clean = Array.from(name, char => (char < ' ' || char === '/' || char === '\\' ? '_' : char)).join('')
  return clean === '' || clean === '.' || clean === '..' ? '_' : clean
}

/** `name`, or `name (2)` and up when `taken` already holds it in any case, then marked taken. */
export const unique = (taken: Set<string>, name: string, file: boolean): string => {
  const dot = file ? name.lastIndexOf('.') : -1
  const [stem, extension] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, '']
  let candidate = name
  for (let copy = 2; taken.has(candidate.toLowerCase()); copy++) candidate = `${stem} (${copy})${extension}`
  taken.add(candidate.toLowerCase())
  return candidate
}

/** Where each of a link's files goes in its zip, in the manifest's order, under a folder named after the link. */
export const linkPaths = (manifest: ShareManifest): string[] => {
  const root = segment(manifest.name)
  const taken = new Map<string, Set<string>>()
  const place = (dir: string, name: string, file: boolean) => {
    const names = taken.get(dir) ?? new Set<string>()
    taken.set(dir, names)
    return `${dir}/${unique(names, segment(name), file)}`
  }
  const dirs: string[] = []
  for (const [index, folder] of manifest.folders.entries()) dirs.push(index === 0 ? root : place(dirs[folder.parent] ?? root, folder.name, false))
  return manifest.files.map(file => place(dirs[file.folder] ?? root, file.name, true))
}
