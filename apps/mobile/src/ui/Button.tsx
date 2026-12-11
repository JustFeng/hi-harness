import { Pressable, StyleSheet, Text, type ViewStyle } from 'react-native';
import { useTheme } from '../theme/theme';

export type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'destructive' | 'ghost';
export type ButtonSize = 'md' | 'pill-sm';

export function Button({
  label,
  onPress,
  variant = 'primary',
  size = 'md',
  disabled = false,
  fullWidth = false,
  style,
}: {
  label: string;
  onPress?: () => void;
  variant?: ButtonVariant;
  size?: ButtonSize;
  disabled?: boolean;
  fullWidth?: boolean;
  style?: ViewStyle;
}) {
  const { theme } = useTheme();

  const backgroundColor =
    variant === 'primary'
      ? theme.colors.primaryButton
      : variant === 'secondary'
        ? theme.colors.secondaryButton
        : variant === 'destructive'
          ? theme.colors.dangerButton
          : variant === 'outline'
            ? theme.colors.surface
            : 'transparent';

  const textColor =
    variant === 'primary'
      ? theme.colors.primaryButtonText
      : variant === 'destructive'
        ? theme.colors.dangerButtonText
        : theme.colors.ink;

  const borderColor = variant === 'outline' ? theme.colors.borderStrong : 'transparent';

  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled || !onPress}
      onPress={onPress}
      style={({ pressed }) => [
        styles.base,
        size === 'pill-sm'
          ? {
              height: 36,
              paddingHorizontal: 16,
              borderRadius: theme.radius.pill,
            }
          : {
              height: theme.metrics.controlHeight,
              paddingHorizontal: 18,
              borderRadius: theme.radius.md,
            },
        {
          backgroundColor,
          borderColor,
          borderWidth: variant === 'outline' ? 1 : 0,
        },
        fullWidth && styles.fullWidth,
        pressed && !disabled && { opacity: 0.78 },
        disabled && { opacity: 0.45 },
        style,
      ]}
    >
      <Text
        numberOfLines={1}
        style={{
          color: textColor,
          fontSize: size === 'pill-sm' ? 14 : 15,
          fontWeight: variant === 'primary' || variant === 'destructive' ? '600' : '500',
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
  },
  fullWidth: {
    width: '100%',
  },
});
