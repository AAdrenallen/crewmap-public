/** In-memory expo-file-system for the PC preview: file name -> PNG data URL. */
export const store = new Map<string, string>();
export class Directory {
  uri = 'mem:';
  constructor(..._p: unknown[]) {}
  exists = true;
  create(): void {}
  list(): File[] {
    return [];
  }
  delete(): void {}
}
export class File {
  uri: string;
  name: string;
  constructor(...parts: unknown[]) {
    const last = String(parts[parts.length - 1]);
    this.uri = last;
    this.name = last.split('/').pop() ?? last;
  }
  get exists(): boolean {
    return store.has(this.uri);
  }
  delete(): void {
    store.delete(this.uri);
  }
  move(to: File): void {
    store.set(to.uri, store.get(this.uri) ?? '');
    store.delete(this.uri);
  }
  async bytes(): Promise<Uint8Array> {
    return new Uint8Array(await (await fetch(this.uri)).arrayBuffer());
  }
}
export const Paths = { document: 'mem:' };
