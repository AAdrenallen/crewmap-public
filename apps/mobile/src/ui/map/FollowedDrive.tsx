import { memo, useMemo } from 'react';
import { LineLayer, ShapeSource, type LineLayerStyle } from '@rnmapbox/maps';
import { useDriveAlong } from '../../core/companions';

// Constant style: the followed crewmate's planned route, solid so it reads apart from drive-along dashes (D93).
const STYLE: LineLayerStyle = { lineColor: '#8E7CFF', lineOpacity: 0.75, lineWidth: 5, lineCap: 'round', lineJoin: 'round', lineEmissiveStrength: 1 };

/** Planned route of the drive I follow (D93). Their live position is the normal friend marker (their sharing policy). */
export const FollowedDrive = memo(function FollowedDrive() {
  const line = useDriveAlong((s) => (s.following ? (s.followLines[s.following]?.line ?? null) : null));
  const shape = useMemo(
    () => (line ? { type: 'Feature' as const, properties: {}, geometry: { type: 'LineString' as const, coordinates: line.map((p) => [p.lng, p.lat]) } } : null),
    [line],
  );
  if (!shape) return null;
  return (
    <ShapeSource id="followed-drive" shape={shape}>
      <LineLayer id="followed-drive-line" slot="middle" style={STYLE} />
    </ShapeSource>
  );
});
