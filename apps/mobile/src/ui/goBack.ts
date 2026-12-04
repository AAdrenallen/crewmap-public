import { useCallback, useRef } from 'react';
import { useNavigation, useRoute, useRouter, type Href } from 'expo-router';

interface RouterLike {
  canGoBack(): boolean;
  back(): void;
  replace(href: Href): void;
}

/**
 * Closes the current screen: pops it when there is history, otherwise replaces it with `fallback`. A bare
 * `router.back()` on a screen opened by a deep link (no history) logs "GO_BACK was not handled by any navigator".
 */
export function goBack(router: RouterLike, fallback: Href = '/'): void {
  if (router.canGoBack()) router.back();
  else router.replace(fallback);
}

/**
 * For transient deep-link screens (dev/errors, dev/state) that do one thing and leave. Pops THIS route (the
 * screen's own navigation tags the action with its key), once: `router.back()` pops whatever is on top, so two links
 * landing together (e.g. clear + dump queued while the bundle loads) popped twice and the second GO_BACK was unhandled.
 */
export function useLeaveSelf(fallback: Href = '/'): () => void {
  const navigation = useNavigation();
  const route = useRoute();
  const router = useRouter();
  const left = useRef(false);
  return useCallback(() => {
    if (left.current) return;
    left.current = true;
    const idx = navigation.getState()?.routes.findIndex((r) => r.key === route.key) ?? -1;
    if (idx > 0) navigation.goBack();
    else if (idx === 0) router.replace(fallback);
    // idx -1: already removed from the stack; nothing to do.
  }, [navigation, route.key, router, fallback]);
}
