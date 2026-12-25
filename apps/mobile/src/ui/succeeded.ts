/** Runs an action and says whether it worked: a throw, a rejection or an explicit `false` means it did not. */
export async function succeeded(run: () => unknown): Promise<boolean> {
  try {
    return (await run()) !== false;
  } catch {
    return false;
  }
}
