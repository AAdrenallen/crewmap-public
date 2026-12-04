import { useEffect } from 'react';
import { useLocalSearchParams, useRouter, type Href } from 'expo-router';

/**
 * Dev-only deep link: crewmapdev://dev/goto?path=/stats replaces this route with `path` (an in-app route).
 * Logs `CMSTATE goto {path}` for tools/device/dev-link.sh. Renders nothing; release builds go home.
 */
export default function DevGoto() {
  const { path } = useLocalSearchParams<{ path?: string }>();
  const router = useRouter();
  useEffect(() => {
    const target = __DEV__ && path && path.startsWith('/') && !path.startsWith('//') ? path : '/';
    if (__DEV__) console.log(`CMSTATE ${JSON.stringify({ goto: target })}`);
    router.replace(target as Href);
  }, [path, router]);
  return null;
}
