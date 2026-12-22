export interface Embedded {
  state(): { available: boolean }
  unsaved(): boolean
  toggle(): void
  check(): Promise<boolean>
  stop(): void
  subscribe(listener: () => void): () => void
}
export declare function embedAnnotations(options: { [option: string]: any; open?: (address: string) => void }): Embedded
export declare function cleanAddress(address: string): string
export declare function webAddress(address: string): URL | null
export declare function unsentNotes(project: string): { total: number; old: number }
export declare function deleteUnsent(project: string, which?: 'all' | 'old'): void
export declare function sendUnsent(project: string): void
export declare function onUnsent(listener: () => void): () => void
