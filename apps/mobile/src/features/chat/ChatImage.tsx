import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  ActionSheetIOS,
  Alert,
  Image,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { requireNativeModule } from 'expo';
import * as Sharing from 'expo-sharing';
import { useLocale } from '../../i18n/locale';
import { useTheme } from '../../theme/theme';
import { AppBar, IconButton, Screen } from '../../ui';
import { imageBytes, withImageFile, type ChatImageSource } from './image-file';

export const ImageReferenceContext = createContext<((image: ChatImageSource) => void) | undefined>(
  undefined,
);

type ImageAction = { label: string; run(): void };

export function ChatImage({
  image,
  children,
  style,
}: {
  image: ChatImageSource;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const { t } = useLocale();
  const reference = useContext(ImageReferenceContext);
  const [open, setOpen] = useState(false);
  const busy = useRef(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const save = async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const photos = requireNativeModule<{
        saveImage(base64: string): Promise<'denied' | 'saved'>;
      }>('HhPhotos');
      const result = await photos.saveImage(imageBytes(image).base64);
      if (result === 'denied') {
        Alert.alert(t('chat.saveImage'), t('chat.imageSaveDenied'), [
          { text: t('common.cancel'), style: 'cancel' },
          { text: t('chat.openSettings'), onPress: () => void Linking.openSettings() },
        ]);
      } else {
        Alert.alert(t('chat.imageSaved'));
      }
    } catch {
      Alert.alert(t('chat.imageSaveFailed'));
    } finally {
      busy.current = false;
    }
  };

  const share = async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing unavailable');
      await withImageFile(image, (file) =>
        Sharing.shareAsync(file.uri, { dialogTitle: image.label }),
      );
    } catch {
      Alert.alert(t('chat.imageShareFailed'));
    } finally {
      busy.current = false;
    }
  };

  const actions: ImageAction[] = [];
  if (Platform.OS === 'ios') actions.push({ label: t('chat.saveImage'), run: save });
  if (reference) {
    actions.push({
      label: t('chat.referenceImage'),
      run: () => {
        setOpen(false);
        reference(image);
      },
    });
  }
  const menu = () => {
    const items = [...actions, { label: t('chat.artifactShare'), run: share }];
    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions(
        {
          options: [...items.map((item) => item.label), t('common.cancel')],
          cancelButtonIndex: items.length,
        },
        (index) => {
          if (mounted.current) items[index]?.run();
        },
      );
    } else {
      Alert.alert(image.label, undefined, [
        ...items.map((item) => ({ text: item.label, onPress: item.run })),
        { text: t('common.cancel'), style: 'cancel' },
      ]);
    }
  };

  return (
    <>
      <Pressable
        style={style}
        accessibilityRole="imagebutton"
        accessibilityLabel={image.label}
        onPress={() => setOpen(true)}
        onLongPress={menu}
      >
        {children}
      </Pressable>
      {open ? (
        <Modal animationType="fade" onRequestClose={() => setOpen(false)}>
          <SafeAreaProvider>
            <Screen
              header={
                <AppBar
                  title={image.label}
                  left={
                    <IconButton
                      icon="share"
                      accessibilityLabel={t('chat.artifactShare')}
                      onPress={share}
                    />
                  }
                  right={
                    <IconButton
                      icon="close"
                      accessibilityLabel={t('common.close')}
                      onPress={() => setOpen(false)}
                    />
                  }
                />
              }
            >
              <ZoomableImage image={image} actions={actions} onLongPress={menu} />
            </Screen>
          </SafeAreaProvider>
        </Modal>
      ) : null}
    </>
  );
}

function ZoomableImage({
  image,
  actions,
  onLongPress,
}: {
  image: ChatImageSource;
  actions: ImageAction[];
  onLongPress(): void;
}) {
  const { t } = useLocale();
  const { theme } = useTheme();
  const scroll = useRef<ScrollView>(null);
  const size = useRef({ width: 0, height: 0 });
  const lastTap = useRef(0);
  const [zoomed, setZoomed] = useState(false);
  const toggleZoom = (x = size.current.width / 2, y = size.current.height / 2) => {
    const { width, height } = size.current;
    if (!width || !height || Platform.OS !== 'ios') return;
    const scale = zoomed ? 1 : 2.5;
    const w = width / scale;
    const h = height / scale;
    scroll.current?.scrollResponderZoomTo({
      x: Math.max(0, Math.min(width - w, x - w / 2)),
      y: Math.max(0, Math.min(height - h, y - h / 2)),
      width: w,
      height: h,
      animated: true,
    });
  };
  const toolbar =
    Platform.OS === 'ios'
      ? [
          { label: t(zoomed ? 'chat.resetZoom' : 'chat.zoomIn'), run: () => toggleZoom() },
          ...actions,
        ]
      : actions;
  return (
    <>
      <ScrollView
        ref={scroll}
        style={styles.fill}
        contentContainerStyle={styles.fill}
        onLayout={(event) => {
          size.current = event.nativeEvent.layout;
        }}
        minimumZoomScale={1}
        maximumZoomScale={5}
        pinchGestureEnabled
        showsHorizontalScrollIndicator={false}
        showsVerticalScrollIndicator={false}
        scrollEventThrottle={32}
        onScroll={(event) => setZoomed(event.nativeEvent.zoomScale > 1.01)}
      >
        <Pressable
          style={styles.fill}
          onLongPress={onLongPress}
          onPress={({ nativeEvent }) => {
            const now = Date.now();
            if (now - lastTap.current < 300) {
              lastTap.current = 0;
              toggleZoom(nativeEvent.locationX, nativeEvent.locationY);
            } else {
              lastTap.current = now;
            }
          }}
        >
          <Image
            source={{ uri: image.uri }}
            accessibilityLabel={image.label}
            style={styles.fill}
            resizeMode="contain"
          />
        </Pressable>
      </ScrollView>
      <View style={[styles.toolbar, { borderTopColor: theme.colors.border }]}>
        {toolbar.map((action) => (
          <Pressable
            key={action.label}
            accessibilityRole="button"
            style={({ pressed }) => [styles.action, pressed && { opacity: 0.55 }]}
            onPress={action.run}
          >
            <Text style={[styles.label, { color: theme.colors.inkStrong }]}>{action.label}</Text>
          </Pressable>
        ))}
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  toolbar: { flexDirection: 'row', borderTopWidth: StyleSheet.hairlineWidth },
  action: { flex: 1, minHeight: 52, alignItems: 'center', justifyContent: 'center', padding: 4 },
  label: { fontSize: 15, fontWeight: '500', textAlign: 'center' },
});
