// The MCP server bundles the app's command code (../../src/api …). A few browser-only bits in it never run here
// (Vite hot reload, the backup file's share sheet); these declarations only let the server typecheck it.
interface ImportMeta { hot?: unknown }
interface Navigator { canShare(data?: unknown): boolean; share(data?: unknown): Promise<void> }
declare const document: any; // eslint-disable-line @typescript-eslint/no-explicit-any
