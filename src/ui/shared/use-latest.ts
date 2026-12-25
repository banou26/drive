import { useLayoutEffect, useRef } from 'react'

/** The value of the last render, for an effect or a listener that outlives the one it was made in. */
export const useLatest = <T>(value: T) => {
  const ref = useRef(value)
  useLayoutEffect(() => {
    ref.current = value
  })
  return ref
}
