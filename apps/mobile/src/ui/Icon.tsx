import Svg, { Circle, Line, Path, Polyline, Rect } from 'react-native-svg';
import { hhMobileMetrics } from '@hh/design-tokens';

export type MobileIconName =
  | 'menu'
  | 'chevron-down'
  | 'chevron-right'
  | 'chevron-left'
  | 'close'
  | 'history'
  | 'chat'
  | 'work'
  | 'bell'
  | 'folder'
  | 'plus'
  | 'more'
  | 'settings'
  | 'sidebar-close'
  | 'check-circle'
  | 'check'
  | 'copy'
  | 'arrow-up'
  | 'arrow-down'
  | 'shield'
  | 'shield-check'
  | 'shield-alert'
  | 'shield-question'
  | 'quote'
  | 'photo'
  | 'file'
  | 'reference-chat'
  | 'model'
  | 'harness'
  | 'stop'
  | 'pause-circle'
  | 'spinner'
  | 'workbench';

export function MobileIcon({
  name,
  size = hhMobileMetrics.iconSize,
  color,
  strokeWidth = hhMobileMetrics.iconStroke,
}: {
  name: MobileIconName;
  size?: number;
  color: string;
  strokeWidth?: number;
}) {
  const stroke = {
    stroke: color,
    strokeWidth,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    fill: 'none',
  };

  switch (name) {
    case 'menu':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Line x1="4" y1="7" x2="20" y2="7" {...stroke} />
          <Line x1="4" y1="12" x2="20" y2="12" {...stroke} />
          <Line x1="4" y1="17" x2="20" y2="17" {...stroke} />
        </Svg>
      );
    case 'chevron-down':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Polyline points="6 9 12 15 18 9" {...stroke} />
        </Svg>
      );
    case 'chevron-right':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Polyline points="9 6 15 12 9 18" {...stroke} />
        </Svg>
      );
    case 'chevron-left':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Polyline points="15 6 9 12 15 18" {...stroke} />
        </Svg>
      );
    case 'close':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Line x1="6" y1="6" x2="18" y2="18" {...stroke} />
          <Line x1="18" y1="6" x2="6" y2="18" {...stroke} />
        </Svg>
      );
    case 'history':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path d="M3 12a9 9 0 1 0 3-6.7L3 8" {...stroke} />
          <Path d="M3 3v5h5" {...stroke} />
          <Polyline points="12 7 12 12 15 14" {...stroke} />
        </Svg>
      );
    case 'chat':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path
            d="M20 11.5a8 8 0 0 1-8 8 8.4 8.4 0 0 1-3.8-.9L4 20l1.4-3.9A7.9 7.9 0 0 1 4 11.5a8 8 0 1 1 16 0Z"
            {...stroke}
          />
        </Svg>
      );
    case 'work':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x="3" y="7" width="18" height="13" rx="2" {...stroke} />
          <Path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" {...stroke} />
          <Line x1="3" y1="12" x2="21" y2="12" {...stroke} />
        </Svg>
      );
    case 'bell':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path d="M18 8a6 6 0 0 0-12 0c0 7-3 8.5-3 8.5h18s-3-1.5-3-8.5" {...stroke} />
          <Path d="M10.3 20a2 2 0 0 0 3.4 0" {...stroke} />
        </Svg>
      );
    case 'folder':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path
            d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"
            {...stroke}
          />
        </Svg>
      );
    case 'plus':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Line x1="12" y1="5" x2="12" y2="19" {...stroke} />
          <Line x1="5" y1="12" x2="19" y2="12" {...stroke} />
        </Svg>
      );
    case 'more':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Circle cx="6" cy="12" r="1.2" fill={color} />
          <Circle cx="12" cy="12" r="1.2" fill={color} />
          <Circle cx="18" cy="12" r="1.2" fill={color} />
        </Svg>
      );
    case 'settings':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Line x1="4" y1="8" x2="13" y2="8" {...stroke} />
          <Circle cx="16" cy="8" r="2.5" {...stroke} />
          <Line x1="11" y1="16" x2="20" y2="16" {...stroke} />
          <Circle cx="8" cy="16" r="2.5" {...stroke} />
        </Svg>
      );
    case 'sidebar-close':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x="3" y="4" width="18" height="16" rx="2.5" {...stroke} />
          <Line x1="9" y1="4" x2="9" y2="20" {...stroke} />
          <Polyline points="15 9.5 12.5 12 15 14.5" {...stroke} />
        </Svg>
      );
    case 'check-circle':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Circle cx="12" cy="12" r="9" {...stroke} />
          <Polyline points="8.5 12.3 10.9 14.7 15.6 9.5" {...stroke} />
        </Svg>
      );
    case 'check':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Polyline points="5 12.5 10 17.5 19 7.5" {...stroke} />
        </Svg>
      );
    case 'copy':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x="9" y="9" width="11" height="11" rx="2" {...stroke} />
          <Path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" {...stroke} />
        </Svg>
      );
    case 'arrow-up':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Line x1="12" y1="19" x2="12" y2="6" {...stroke} />
          <Polyline points="6.5 11.5 12 6 17.5 11.5" {...stroke} />
        </Svg>
      );
    case 'arrow-down':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Line x1="12" y1="5" x2="12" y2="18" {...stroke} />
          <Polyline points="6.5 12.5 12 18 17.5 12.5" {...stroke} />
        </Svg>
      );
    case 'shield':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path d="M12 3 5 6v6c0 4.5 3 7.8 7 9 4-1.2 7-4.5 7-9V6l-7-3Z" {...stroke} />
        </Svg>
      );
    case 'shield-check':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path d="M12 3 5 6v6c0 4.5 3 7.8 7 9 4-1.2 7-4.5 7-9V6l-7-3Z" {...stroke} />
          <Polyline points="9 12 11 14 15.5 9.5" {...stroke} />
        </Svg>
      );
    case 'shield-alert':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path d="M12 3 5 6v6c0 4.5 3 7.8 7 9 4-1.2 7-4.5 7-9V6l-7-3Z" {...stroke} />
          <Line x1="12" y1="8.5" x2="12" y2="12.5" {...stroke} />
          <Circle cx="12" cy="15.5" r="0.8" fill={color} />
        </Svg>
      );
    case 'shield-question':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path d="M12 3 5 6v6c0 4.5 3 7.8 7 9 4-1.2 7-4.5 7-9V6l-7-3Z" {...stroke} />
          <Path d="M10.2 9.8a1.9 1.9 0 0 1 3.6.7c0 1.3-1.8 1.6-1.8 2.8" {...stroke} />
          <Circle cx="12" cy="16" r="0.7" fill={color} />
        </Svg>
      );
    case 'quote':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Polyline points="9 14 4 9 9 4" {...stroke} />
          <Path d="M20 20v-7a4 4 0 0 0-4-4H4" {...stroke} />
        </Svg>
      );
    case 'photo':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x="3" y="4" width="18" height="16" rx="2.5" {...stroke} />
          <Circle cx="8.5" cy="9.5" r="1.5" {...stroke} />
          <Path d="m21 16-5-5-6 6-2-2-5 5" {...stroke} />
        </Svg>
      );
    case 'file':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z" {...stroke} />
          <Polyline points="14 3 14 8 19 8" {...stroke} />
        </Svg>
      );
    case 'reference-chat':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path d="M19 14a2 2 0 0 1-2 2H9l-4 3V7a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v7Z" {...stroke} />
          <Line x1="9" y1="9.5" x2="15" y2="9.5" {...stroke} />
          <Line x1="9" y1="12.5" x2="13" y2="12.5" {...stroke} />
        </Svg>
      );
    case 'model':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path d="m12 3 9 4.5-9 4.5-9-4.5L12 3Z" {...stroke} />
          <Path d="m3 12 9 4.5 9-4.5" {...stroke} />
          <Path d="m3 16.5 9 4.5 9-4.5" {...stroke} />
        </Svg>
      );
    case 'harness':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x="7" y="7" width="10" height="10" rx="2" {...stroke} />
          <Line x1="10" y1="3" x2="10" y2="7" {...stroke} />
          <Line x1="14" y1="3" x2="14" y2="7" {...stroke} />
          <Line x1="10" y1="17" x2="10" y2="21" {...stroke} />
          <Line x1="14" y1="17" x2="14" y2="21" {...stroke} />
          <Line x1="3" y1="10" x2="7" y2="10" {...stroke} />
          <Line x1="3" y1="14" x2="7" y2="14" {...stroke} />
          <Line x1="17" y1="10" x2="21" y2="10" {...stroke} />
          <Line x1="17" y1="14" x2="21" y2="14" {...stroke} />
        </Svg>
      );
    case 'stop':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x="6.5" y="6.5" width="11" height="11" rx="2" {...stroke} />
        </Svg>
      );
    case 'pause-circle':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Circle cx="12" cy="12" r="9" {...stroke} />
          <Line x1="10" y1="9" x2="10" y2="15" {...stroke} />
          <Line x1="14" y1="9" x2="14" y2="15" {...stroke} />
        </Svg>
      );
    case 'spinner':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path d="M21 12a9 9 0 1 1-6.2-8.56" {...stroke} />
        </Svg>
      );
    case 'workbench':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x="3" y="3" width="7" height="7" rx="1.5" {...stroke} />
          <Rect x="14" y="3" width="7" height="7" rx="1.5" {...stroke} />
          <Rect x="3" y="14" width="7" height="7" rx="1.5" {...stroke} />
          <Rect x="14" y="14" width="7" height="7" rx="1.5" {...stroke} />
        </Svg>
      );
  }
}
