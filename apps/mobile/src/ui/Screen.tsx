import { useEffect, useState, type ReactNode } from 'react';
import { Keyboard, KeyboardAvoidingView, Platform, StyleSheet, View } from 'react-native';
import { SafeAreaView, type Edge } from 'react-native-safe-area-context';
import { useTheme } from '../theme/theme';

/**
 * Canonical mobile screen container unifying safe-area edges and platform keyboard avoidance.
 *
 * - iOS uses native KeyboardAvoidingView with `padding` behavior.
 * - Android (API 35/36 edge-to-edge where `windowSoftInputMode="adjustResize"` does not resize
 *   the window reliably) listens to real IME height and switches bottom inset between the safe
 *   area and the active keyboard height so there is never double padding or composer occlusion.
 */
export function Screen({
  children,
  edges = ['top', 'bottom'],
  keyboardAvoiding = false,
  header,
}: {
  children: ReactNode;
  edges?: readonly Edge[];
  keyboardAvoiding?: boolean;
  header?: ReactNode;
}) {
  const { theme } = useTheme();
  const [androidImeHeight, setAndroidImeHeight] = useState(0);

  useEffect(() => {
    if (!keyboardAvoiding || Platform.OS !== 'android') return;
    const current = Keyboard.metrics?.();
    if (current && current.height > 0) {
      setAndroidImeHeight(current.height);
    }
    const showSub = Keyboard.addListener('keyboardDidShow', (event) => {
      setAndroidImeHeight(Math.max(0, event.endCoordinates.height));
    });
    const hideSub = Keyboard.addListener('keyboardDidHide', () => {
      setAndroidImeHeight(0);
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, [keyboardAvoiding]);

  const effectiveEdges: readonly Edge[] =
    keyboardAvoiding && Platform.OS === 'android' && androidImeHeight > 0
      ? edges.filter((edge) => edge !== 'bottom')
      : edges;

  return (
    <SafeAreaView
      edges={effectiveEdges as Edge[]}
      style={[styles.root, { backgroundColor: theme.colors.canvas }]}
    >
      {header}
      {keyboardAvoiding ? (
        Platform.OS === 'ios' ? (
          <KeyboardAvoidingView style={styles.flex} behavior="padding" keyboardVerticalOffset={0}>
            {children}
          </KeyboardAvoidingView>
        ) : (
          <View style={[styles.flex, androidImeHeight > 0 && { paddingBottom: androidImeHeight }]}>
            {children}
          </View>
        )
      ) : (
        <View style={styles.flex}>{children}</View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  flex: {
    flex: 1,
  },
});
