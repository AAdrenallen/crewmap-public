/**
 * D137: whether a Keychain identity belongs to this install. iOS keeps Keychain items after the app is deleted, so a
 * reinstall came back as the old device id: a crew that had removed it could never re-add it (every build rejects
 * re-adding a removed id in replay) and the join waited 10 minutes for nothing. App storage is wiped on uninstall, so
 * "identity but no install marker and no app data" means a reinstall: start as a new device. Installs from before the
 * marker have app data (profile or crews) and keep their identity.
 */
export function keepStoredIdentity(bound: boolean, hasAppData: boolean): boolean {
  return bound || hasAppData;
}
