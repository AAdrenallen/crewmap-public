import { create } from 'zustand';

export type MusicCardMode = 'full' | 'circle' | 'hidden';

interface MusicUiState {
  /** Slide-in in-app music player drawer open state. */
  drawerOpen: boolean;
  /** Compact navigation MusicCard mode: full pill, shrunk circle (swipe left), or hidden for the rest of the drive (swipe right). */
  cardMode: MusicCardMode;
  /** Legacy mirror of `cardMode === 'hidden'`. */
  cardDismissed: boolean;
  openDrawer: () => void;
  closeDrawer: () => void;
  toggleDrawer: () => void;
  shrinkCard: () => void;
  dismissCard: () => void;
  restoreCard: () => void;
}

export const useMusicUi = create<MusicUiState>((set) => ({
  drawerOpen: false,
  cardMode: 'full',
  cardDismissed: false,
  openDrawer: () => set({ drawerOpen: true }),
  closeDrawer: () => set({ drawerOpen: false }),
  toggleDrawer: () => set((s) => ({ drawerOpen: !s.drawerOpen })),
  shrinkCard: () => set({ cardMode: 'circle', cardDismissed: false, drawerOpen: false }),
  dismissCard: () => set({ cardMode: 'hidden', cardDismissed: true, drawerOpen: false }),
  restoreCard: () => set({ cardMode: 'full', cardDismissed: false }),
}));
