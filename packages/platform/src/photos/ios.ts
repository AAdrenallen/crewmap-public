import { Share } from 'react-native';
import { File } from 'expo-file-system';
import type { PhotoService } from '../contracts';
import { nativeIos } from '../nativeIos';

export const iosPhotos: PhotoService = {
  compress: async (uri, maxEdge, maxBytes) => {
    if (nativeIos?.photoCompress) {
      try {
        return (await nativeIos.photoCompress(uri, Math.round(maxEdge), Math.round(maxBytes))) ?? null;
      } catch {
        return null;
      }
    }
    try {
      const f = new File(uri);
      const bytes = f.size ?? 0;
      if (bytes <= 0 || bytes > maxBytes) return null;
      return { uri, width: 0, height: 0, bytes };
    } catch {
      return null;
    }
  },
  share: async (uri, _mime, title) => {
    try {
      const res = await Share.share({ url: uri, title });
      return res.action !== Share.dismissedAction;
    } catch {
      return false;
    }
  },
};
