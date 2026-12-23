/** A folder of the File System Access API in memory. As on a disk, what is written is seen once it is closed. */
export const directory = (files: Record<string, string> = {}): FileSystemDirectoryHandle => {
  const inside = new Map<string, FileSystemDirectoryHandle | FileSystemFileHandle>()
  const missing = () => new DOMException('It is not there', 'NotFoundError')
  const mismatched = () => new DOMException('It is of the other kind', 'TypeMismatchError')

  const fileHandle = (text: string) => {
    let file = new File([text], 'file')
    return { kind: 'file', getFile: async () => file, createWritable: async () => {
      const parts: BlobPart[] = []
      return { write: async (part: BlobPart) => void parts.push(part), abort: async () => {}, close: async () => {
        file = new File(parts, 'file')
      } }
    } } as unknown as FileSystemFileHandle
  }

  const at = async <T extends FileSystemHandle>(name: string, kind: T['kind'], make: (() => T) | null) => {
    const found = inside.get(name)
    if (found && found.kind !== kind) throw mismatched()
    if (!found && !make) throw missing()
    const handle = (found as T | undefined) ?? make!()
    inside.set(name, handle as unknown as FileSystemFileHandle)
    return handle
  }

  const handle = {
    kind: 'directory',
    entries: async function* () {
      yield* [...inside]
    },
    getDirectoryHandle: (name: string, { create = false } = {}) => at<FileSystemDirectoryHandle>(name, 'directory', create ? () => directory() : null),
    getFileHandle: (name: string, { create = false } = {}) => at<FileSystemFileHandle>(name, 'file', create ? () => fileHandle('') : null),
    removeEntry: async (name: string) => {
      if (!inside.delete(name)) throw missing()
    },
  } as unknown as FileSystemDirectoryHandle

  for (const [path, text] of Object.entries(files)) {
    const [name = '', ...rest] = path.split('/')
    inside.set(name, rest.length > 0 ? directory({ [rest.join('/')]: text }) : fileHandle(text))
  }
  return handle
}
