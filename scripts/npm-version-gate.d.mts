export type GateDecision = {
  action: 'publish' | 'skip' | 'refuse'
  reason: string
}

export type Packument = {
  versions?: Record<string, unknown>
  time?: Record<string, string>
}

export declare const decide: (packument: Packument | null, version: string) => GateDecision

export declare const fetchPackument: (
  name: string,
  fetchImpl?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>,
) => Promise<Packument | null>
