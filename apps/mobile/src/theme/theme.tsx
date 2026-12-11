import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { Platform, useColorScheme } from 'react-native';
import { getHhMobileTheme, type HhMobileColorMode, type HhMobileTheme } from '@hh/design-tokens';

export type AppearancePreference = 'system' | HhMobileColorMode;

interface ThemeContextValue {
  readonly theme: HhMobileTheme;
  readonly mode: HhMobileColorMode;
  readonly preference: AppearancePreference;
  readonly editorialSerifFamily: string | undefined;
  readonly monoFamily: string | undefined;
  setPreference(preference: AppearancePreference): void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

const editorialSerifFamily = Platform.select({
  ios: 'Georgia',
  android: 'serif',
  default: 'serif',
});

const monoFamily = Platform.select({
  ios: 'Menlo',
  android: 'monospace',
  default: 'monospace',
});

export function ThemeProvider({
  initialPreference = 'light',
  children,
}: {
  initialPreference?: AppearancePreference;
  children: ReactNode;
}) {
  const systemScheme = useColorScheme();
  const [preference, setPreference] = useState<AppearancePreference>(initialPreference);
  const mode: HhMobileColorMode =
    preference === 'system' ? (systemScheme === 'dark' ? 'dark' : 'light') : preference;

  const value = useMemo<ThemeContextValue>(
    () => ({
      theme: getHhMobileTheme(mode),
      mode,
      preference,
      editorialSerifFamily,
      monoFamily,
      setPreference,
    }),
    [mode, preference],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const context = useContext(ThemeContext);
  if (!context) throw new Error('useTheme must be used within ThemeProvider');
  return context;
}
