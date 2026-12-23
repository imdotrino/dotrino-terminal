// Tipos de los pilares que usa el agente y no publican .d.ts (@dotrino/remote-agent, @dotrino/vault,
// @dotrino/update y una subruta de @dotrino/identity). Solo lo que se usa, copiado de su JSDoc.
// Cuando el pilar traiga sus tipos, se borra de aquí.

/** El enlace de un aparato con su bóveda, como lo guarda @dotrino/remote-agent (`link.json`). */
interface DotrinoDeviceLink {
  device: { publickey: string, privateJwk: import('node:crypto').JsonWebKey, publicJwk?: import('node:crypto').JsonWebKey }
  cert: { seq?: number, exp?: number, scope?: string[], [k: string]: unknown }
  iss: string
  proxy?: string
  label?: string
  at?: number
  acta?: object
  [k: string]: unknown
}

declare module '@dotrino/remote-agent/link' {
  export function dataDir (name?: string): string
  /** null si no existe; lanza `link-unreadable` si existe y no se puede leer. */
  export function loadLink (dir?: string): DotrinoDeviceLink | null
  export function parseQr (text: string): Promise<object | string>
  export function enroll (args: {
    qr: object | string
    label?: string
    dir?: string
    ns?: string | null
    onChallenge?: (c: { deviceId: string, code: string }) => void
    timeoutMs?: number
  }): Promise<DotrinoDeviceLink>
  /** El enlace guardado o, con Dotrino Identity en esta computadora, el de su cuenta. */
  export function openLink (dir: string, o: { app: string, waitMs?: number, onWaiting?: () => void }): Promise<DotrinoDeviceLink | null>
  /** Enlaza preguntando en la terminal, si hace falta. */
  export function enrollInteractive (o: { dir: string, label: string }): Promise<DotrinoDeviceLink>
  /** El enlace como lo esperan `RemoteAgentClient` y `ContentClient`. */
  export function clientLink (link: DotrinoDeviceLink, opts?: { dir?: string }): { id: object, cert: object, iss: string, proxy: string }
}

declare module '@dotrino/remote-agent/instances' {
  export const DEFAULT_NAME: string
  export function isValidName (n: unknown): n is string
  export function instancesRoot (kind: string): string
  /** Nombres de las instancias enlazadas (las que tienen `link.json`). */
  export function listInstances (kind: string): string[]
  export function resolveInstance (kind: string, name?: string | null): { name: string, dir: string }
  /** Candado de la instancia; devuelve cómo soltarlo. */
  export function lockInstance (dir: string): () => void
}

declare module '@dotrino/remote-agent/client' {
  export class RemoteAgentClient {
    constructor (link: object, opts: { agentPubkey: string, kind?: string, proxyUrl?: string, trustedActa?: () => object | null })
    key: CryptoKey | null
    on (ev: 'message', cb: (payload: any) => void): () => void
    on (ev: 'error', cb: (err: Error & { code?: string }) => void): () => void
    on (ev: 'resumed', cb: () => void): () => void
    connect (): Promise<void>
    send (payload: object): Promise<void>
    close (): Promise<void>
  }
}

declare module '@dotrino/remote-agent/discover' {
  export interface AgentMember { sub: string, label: string, cn: string | null }
  /** `fresh`: pedir el acta a la bóveda en vez de usar la guardada. */
  export function listAgentsByLabel (id: unknown, label?: string, opts?: { fresh?: boolean }): Promise<AgentMember[]>
  export function probeAgents (
    client: { on: Function, sendByPubkey: Function },
    subs: string[],
    opts?: { timeoutMs?: number, kind?: string },
  ): Promise<Map<string, { kind: string | null }>>
}

declare module '@dotrino/remote-agent/agent' {
  /** Una sesión cifrada con un aparato autorizado. */
  export interface AgentSession {
    sid: string
    /** El token del cliente en el proxio. */
    from: string
    /** La pubkey del aparato cliente. */
    device: string
    on (ev: 'message', cb: (payload: any) => void): void
    on (ev: 'close', cb: () => void): void
    send (payload: object): Promise<void>
    /** ¿Va por un canal directo (WebRTC) ahora mismo? */
    direct (): boolean
    /** Espera a que abra el canal directo, como mucho `ms`. */
    whenDirect (ms?: number): Promise<boolean>
  }
  /** Un archivo entre aparatos de la cuenta (remote-agent ≥ 0.41.0, own.js). */
  export interface OwnFile { name: string, mime: string, data: Uint8Array, w?: number, h?: number }
  /** Lo que llega de otro aparato de la cuenta, ya autenticado contra el acta. */
  /** `re` (remote-agent ≥ 0.46.0): el mensaje al que contesta («Responder» del messenger). */
  export interface OwnMessage { id: string, from: string, label: string | null, text: string, ts: number, file: OwnFile | null, queued: boolean, re: string | null, chat: OwnChat | null }
  /** Un hilo aparte del messenger (remote-agent ≥ 0.56.0): por `id`, con ese título. */
  export interface OwnChat { id: string, title: string }
  export interface OwnDevice { pub: string, label: string | null }
  export interface RemoteAgent {
    machine: string
    machineId: string
    master: string
    client: import('@dotrino/proxy-client').WebSocketProxyClient
    reportIncident (i: { kind: string, about: string, tries: number }): Promise<{ id: string | null, approvers: number, blocked: boolean }>
    sendOwn (msg: { text?: string, file?: OwnFile | null, to?: string | null, ctx?: { title: string } | null, chat?: OwnChat | null, mid?: string | null }): Promise<{ id: string, sentTo: OwnDevice[], failed: Array<OwnDevice & { code: string, error: string }> }>
    ownDevices (): OwnDevice[]
    /** La bóveda del perfil propio, si la carpeta la tiene (remote-agent ≥ 0.53.0). */
    ownVault: import('@dotrino/remote-agent/own-profile').OwnVault | null
    close (): void
  }
  export function startRemoteAgent (opts?: {
    dir?: string
    proxyUrl?: string
    quiet?: boolean
    label?: string
    /** Con Dotrino Identity: cómo se llama su chat, y si recibe lo que no dice para qué app es. */
    name?: string
    ownInbox?: boolean
    sessionTtlMs?: number
    onRevoked?: () => void
    onSession?: (session: AgentSession) => void
    product?: string
    version?: string
    needs?: string[]
    onOwnMessage?: (m: OwnMessage) => void
    onOwnAck?: (id: string, from: string) => void
  }): Promise<RemoteAgent>
}

declare module '@dotrino/identity/capabilities' {
  /** El id corto de una llave, como lo enseña la bóveda: `AB12-CD34`. */
  export function keyLabel (publickey: string): Promise<string>
}

declare module '@dotrino/vault/device-info' {
  export interface DeviceInfo { id: string, vault: string | null, scope: string[], record: number | null, legacyExpires: number | null, proxy: string | null, publickey: string, [k: string]: unknown }
  export function deviceInfo (link: { device?: { publickey?: string }, cert?: object, iss?: string, proxy?: string }, extra?: Record<string, unknown>): Promise<DeviceInfo>
  export function formatDeviceInfo (info: DeviceInfo): string
}

declare module '@dotrino/vault/terminal-qr' {
  /** El QR listo para imprimir en la terminal, negro sobre blanco (@dotrino/vault ≥ 0.129.0). */
  export function qrToString (text: string, quiet?: number): string
}

declare module '@dotrino/vault/service' {
  export interface UpdateHooks {
    mayUpdate: (u: { version: string, from?: string }) => Promise<boolean>
    onUpdated: (u: { version: string, from?: string }) => Promise<void>
    onNeedsRoot: (u: { version: string, from?: string }) => Promise<void>
  }
  export function vaultUpdateHooks (o: { product: string, log?: (m: string) => void, dir?: string, proxyUrl?: string, masterPubkey?: string, device?: object, cert?: object, acta?: object | null }): UpdateHooks
}

declare module '@dotrino/update' {
  export type LatestResult =
    | { ok: true, version: string, source: 'npm', pkg: string }
    | { ok: true, version: string, source: 'github', repo: string, assets: { name: string, url: string, size?: number }[], url: string }
    | { ok: false, reason: string, code?: string }
  export function latestVersion (o: { source?: string, repo?: string, pkg?: string, tagPrefix?: string, product?: string, version?: string, timeoutMs?: number }): Promise<LatestResult>
  /** ¿`a` es más nueva que `b`? */
  export function isNewer (a: string, b: string): boolean
}

declare module '@dotrino/update/sources' {
  export interface SourcesDirectory { default: { npm: readonly string[], releases: readonly string[] }, packages: Record<string, { npm?: string[], releases?: string[] }> }
  export function loadSources (o?: { home?: string, env?: NodeJS.ProcessEnv }): { sources: SourcesDirectory }
  export function sourcesFor (sources: SourcesDirectory, who?: { pkg?: string, repo?: string }): { npm: readonly string[], releases: readonly string[] }
  export function installCommand (pkg: string, o?: { version?: string, sudo?: boolean }): string
}

declare module '@dotrino/update/fetch' {
  export interface ReleaseAsset { name: string, url: string, size?: number }
  export function pickAsset (assets: ReleaseAsset[], match: { kind: string, re: RegExp, when?: () => boolean }[]):
    | { ok: true, asset: ReleaseAsset, kind: string }
    | { ok: false, reason: string }
  export function fetchVerified (asset: ReleaseAsset, opts?: { repo?: string, product?: string, version?: string, dir?: string | null }):
    Promise<({ ok: true, out: string } | { ok: false, code?: string, reason: string }) & { file?: string }>
}

declare module '@dotrino/update/npm' {
  export function watchSelfUpdateNpm (o: {
    pkg: string
    current: string
    repo?: string
    /** El tag de la release de una versión (`agent-v1.2.3`). */
    tag?: (version: string) => string
    dir?: string
    mayUpdate?: (u: { version: string, from?: string }) => Promise<boolean>
    onUpdated?: (u: { version: string, from?: string }) => Promise<void>
    onNeedsRoot?: (u: { version: string, from?: string }) => Promise<void>
    onInstalled?: (r: { version: string, restart: boolean }) => void
    onResult?: (r: object) => void
    log?: (m: string) => void
  }): () => void
  export function updatePrefsCommand (args?: string[], opts?: { dir?: string, lang?: string }): {
    handled: boolean
    ok: boolean
    text: string
    prefs?: { approval: boolean, notify: boolean }
  }
  export function updateStatusText (o: { dir?: string, current: string, lang?: string, now?: () => number }): string
}

declare module '@dotrino/update/notice' {
  /** Imprime por stderr si hay versión nueva (una vez al día). Devuelve si imprimió algo. */
  export function printUpdateNotice (opts?: { current?: string, source?: string, pkg?: string, product?: string, how?: string }): Promise<boolean>
}

declare module '@dotrino/vault/atrest' {
  export function atRestFor (dir: string): { encrypt (s: string): string, decrypt (s: string): string }
}
