/** For what a storage answers: each of its errors becomes the one that `translate` makes of it. */
export const guards = (translate: (error: unknown) => unknown) => {
  const guard = <T>(promise: Promise<T>): Promise<T> =>
    promise.catch((error: unknown) => {
      throw translate(error)
    })
  const guardStream = (stream: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> => {
    const reader = stream.getReader()
    return new ReadableStream({
      pull: async controller => {
        const next = await guard(reader.read())
        if (next.done) controller.close()
        else controller.enqueue(next.value)
      },
      cancel: reason => reader.cancel(reason),
    })
  }
  return { guard, guardStream }
}
