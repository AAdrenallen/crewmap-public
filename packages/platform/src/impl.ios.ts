import type {
  AlertBubbleService,
  ExternalNavStatusService,
  NavOverlayService,
  Platform,
  PulseWidgetService,
} from './contracts';
import { iosAudio } from './audio/ios';
import { nativeSodium } from './crypto/android';
import { iosExternalNav } from './externalNav/ios';
import { iosGeofence } from './geofence/ios';
import { androidHaptics } from './haptics/android';
import { androidKeys } from './keys/android';
import { iosLocation } from './location/ios';
import { iosMedia } from './media/ios';
import { iosMotion } from './motion/ios';
import { iosNotifications } from './notifications/ios';
import { iosPhotos } from './photos/ios';
import { iosPower } from './power/ios';
import { WebRtcLinks } from './rtc/android';
import { iosScreen } from './screen/ios';
import { iosSosAlert } from './sosAlert/ios';
import { iosWake } from './wake/ios';
import { nativeIos } from './nativeIos';
import { nativeCaps } from './nativeCaps';

const unsupportedOverlay: NavOverlayService = {
  canDraw: () => false,
  requestPermission: () => false,
  show: () => false,
  hide: () => undefined,
  update: () => undefined,
};

const unsupportedAlertBubble: AlertBubbleService = {
  available: () => false,
  canDraw: () => false,
  requestPermission: () => false,
  show: () => false,
  hide: () => undefined,
  onEnd: () => () => undefined,
};

const unsupportedPulseWidget: PulseWidgetService = {
  available: () => false,
  set: () => false,
  clear: () => undefined,
};

const unsupportedExternalNavStatus: ExternalNavStatusService = {
  hasAccess: () => false,
  requestAccess: () => false,
  onUpdate: () => () => undefined,
  onEnded: () => () => undefined,
};

export const platform: Platform = {
  os: 'ios',
  location: iosLocation,
  motion: iosMotion,
  geofence: iosGeofence,
  keys: androidKeys,
  wake: iosWake,
  audio: iosAudio,
  haptics: androidHaptics,
  power: iosPower,
  screen: iosScreen,
  notifications: iosNotifications,
  externalNav: iosExternalNav,
  navOverlay: unsupportedOverlay,
  sosAlert: iosSosAlert,
  alertBubble: unsupportedAlertBubble,
  pulseWidget: unsupportedPulseWidget,
  externalNavStatus: unsupportedExternalNavStatus,
  media: iosMedia,
  photos: iosPhotos,
  caps: () => nativeCaps(nativeIos),
  sodium: nativeSodium,
  createDirectLinks: (id) => new WebRtcLinks(id),
};
