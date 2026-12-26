/** Whether a person closed one of the system's pickers. */
export const cancelled = (error: unknown) => error instanceof DOMException && error.name === 'AbortError'
