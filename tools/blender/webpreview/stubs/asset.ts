export const Asset = {
  fromModule: (m: unknown) => ({ localUri: String(m), uri: String(m), downloadAsync: async () => undefined }),
};
