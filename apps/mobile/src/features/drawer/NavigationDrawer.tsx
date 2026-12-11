import { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import Animated, {
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocale } from '../../i18n/locale';
import { useTheme } from '../../theme/theme';
import { Divider, HaiAvatar, IconButton, ListRow, MobileIcon, SectionHeader } from '../../ui';
import { getChatFixtures } from '../chat/fixtures';

export type DrawerDestination = 'main-chat' | 'work' | 'notifications' | 'settings' | 'workbench';

export function NavigationDrawer({
  open,
  activeDestination,
  onClose,
  onSelectDestination,
  onSelectConversation,
}: {
  open: boolean;
  activeDestination: DrawerDestination;
  onClose: () => void;
  onSelectDestination: (destination: DrawerDestination) => void;
  onSelectConversation?: (title: string) => void;
}) {
  const { theme } = useTheme();
  const { language, t } = useLocale();
  const insets = useSafeAreaInsets();
  const { width: screenWidth } = useWindowDimensions();
  const drawerWidth = Math.min(
    Math.round(screenWidth * theme.metrics.drawerWidthRatio),
    theme.metrics.drawerMaxWidth,
  );

  const [mounted, setMounted] = useState(open);
  const [goalsCollapsed, setGoalsCollapsed] = useState(false);
  const [sideChatsCollapsed, setSideChatsCollapsed] = useState(false);

  const progress = useSharedValue(open ? 1 : 0);

  useEffect(() => {
    if (open) {
      setMounted(true);
      progress.value = withTiming(1, {
        duration: 220,
        easing: Easing.out(Easing.cubic),
        reduceMotion: ReduceMotion.Never,
      });
    } else {
      progress.value = withTiming(0, {
        duration: 190,
        easing: Easing.in(Easing.cubic),
        reduceMotion: ReduceMotion.Never,
      });
      const timer = setTimeout(() => setMounted(false), 200);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [open, progress]);

  const backdropStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
  }));

  const drawerStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: (progress.value - 1) * drawerWidth }],
  }));

  const fixtures = useMemo(() => getChatFixtures(language), [language]);

  if (!mounted) return null;

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents={open ? 'auto' : 'none'}>
      <Animated.View
        style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.backdrop }, backdropStyle]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close navigation drawer"
          style={StyleSheet.absoluteFill}
          onPress={onClose}
        />
      </Animated.View>

      <Animated.View
        style={[
          styles.drawer,
          {
            width: drawerWidth,
            backgroundColor: theme.colors.drawerCanvas,
            paddingTop: insets.top + 8,
            paddingBottom: Math.max(insets.bottom, 12),
          },
          drawerStyle,
        ]}
      >
        <View style={styles.brandRow}>
          <View style={styles.brandLeft}>
            <HaiAvatar size={30} />
            <Text style={[theme.typography.brandTitle, { color: theme.colors.inkStrong }]}>
              {t('brand')}
            </Text>
          </View>
          <IconButton
            icon="sidebar-close"
            accessibilityLabel="Close drawer"
            size={19}
            color={theme.colors.inkSecondary}
            onPress={onClose}
          />
        </View>

        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
        >
          <ListRow
            icon="chat"
            title={t('nav.mainChat')}
            active={activeDestination === 'main-chat'}
            compact
            onPress={() => {
              onSelectDestination('main-chat');
              onClose();
            }}
          />
          <ListRow
            icon="work"
            title={t('nav.work')}
            active={activeDestination === 'work'}
            compact
            onPress={() => {
              onSelectDestination('work');
              onClose();
            }}
          />
          <ListRow
            icon="bell"
            title={t('nav.notifications')}
            trailingText="2"
            active={activeDestination === 'notifications'}
            compact
            onPress={() => {
              onSelectDestination('notifications');
              onClose();
            }}
          />

          <SectionHeader
            label={t('nav.goalChats')}
            collapsible
            collapsed={goalsCollapsed}
            onToggleCollapse={() => setGoalsCollapsed((value) => !value)}
          />
          {!goalsCollapsed
            ? fixtures.goalChats.map((goal) => (
                <ListRow
                  key={goal.id}
                  title={goal.title}
                  compact
                  onPress={() => {
                    onSelectConversation?.(goal.title);
                    onClose();
                  }}
                />
              ))
            : null}

          <SectionHeader
            label={t('nav.sideChats')}
            collapsible
            collapsed={sideChatsCollapsed}
            onToggleCollapse={() => setSideChatsCollapsed((value) => !value)}
            onAdd={() => {
              onSelectConversation?.(t('nav.sideChats'));
              onClose();
            }}
            addAccessibilityLabel="New side chat"
          />
          {!sideChatsCollapsed
            ? fixtures.sideChats.map((chat) => (
                <ListRow
                  key={chat.id}
                  icon={chat.isFolder ? 'folder' : undefined}
                  title={chat.title}
                  compact
                  trailing={<MobileIcon name="more" size={16} color={theme.colors.inkFaint} />}
                  onPress={() => {
                    onSelectConversation?.(chat.title);
                    onClose();
                  }}
                />
              ))
            : null}
        </ScrollView>

        <View style={styles.footer}>
          <Divider />
          <View style={styles.footerItems}>
            <ListRow
              icon="settings"
              title={t('nav.settings')}
              active={activeDestination === 'settings'}
              compact
              onPress={() => {
                onSelectDestination('settings');
                onClose();
              }}
            />
            {__DEV__ ? (
              <ListRow
                icon="workbench"
                title={t('nav.workbench')}
                active={activeDestination === 'workbench'}
                compact
                onPress={() => {
                  onSelectDestination('workbench');
                  onClose();
                }}
              />
            ) : null}
          </View>
        </View>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  drawer: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    paddingHorizontal: 14,
    shadowColor: '#000',
    shadowOpacity: 0.14,
    shadowRadius: 16,
    shadowOffset: { width: 4, height: 0 },
    elevation: 12,
  },
  brandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
    paddingBottom: 14,
  },
  brandLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    paddingBottom: 16,
    gap: 2,
  },
  footer: {
    paddingTop: 4,
  },
  footerItems: {
    paddingTop: 6,
    gap: 2,
  },
});
