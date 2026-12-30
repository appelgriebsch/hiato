declare module 'cloudflare:workers' {
  export class DurableObject {
    ctx: {
      storage: {
        sql: {
          exec: (
            query: string,
            ...params: unknown[]
          ) => { toArray: () => Record<string, unknown>[] }
        }
      }
    }

    constructor(ctx: unknown, env: unknown)
  }
}
