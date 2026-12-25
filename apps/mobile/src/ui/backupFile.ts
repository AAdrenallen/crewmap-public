interface OutFile {
  write(text: string): Promise<void>;
  delete(): void;
}
interface BackupFile {
  uri: string;
  name: string;
  text(): Promise<string>;
  delete(): void;
}
interface Folder {
  createFile(name: string, mime: string | null): OutFile;
}

/**
 * Hands the encrypted backup over to the person: iOS through its share sheet, Android into a folder they pick. (React
 * Native's `Share` sends no file on Android, only text: the backup never left the cache, which is swept after a day.)
 * False = they backed out, and nothing was saved. The cache copy goes once a copy exists elsewhere.
 */
export async function deliverBackup(file: BackupFile, o: { ios: boolean; share: (uri: string) => Promise<boolean>; pickFolder: () => Promise<Folder> }): Promise<boolean> {
  // On iOS the sheet is done with the file when it reports back, but a "save" may still be copying: the sweep takes it.
  if (o.ios) return o.share(file.uri);
  let folder: Folder;
  try {
    folder = await o.pickFolder();
  } catch (e) {
    if (/cancel/i.test(String(e))) return false;
    throw e;
  }
  const text = await file.text();
  const out = folder.createFile(file.name, 'application/octet-stream');
  try {
    await out.write(text);
  } catch (e) {
    try {
      out.delete();
    } catch {
      // the half-written copy stays where they can see it
    }
    throw e;
  }
  file.delete();
  return true;
}
