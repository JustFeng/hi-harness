import { useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import type {
  ChatProfile,
  MessageReference,
  SessionReferenceItem,
  SessionReferenceSource,
  SidechatFolder,
  SidechatSummary,
} from '@hi-harness/contracts';
import { useTheme } from '../../theme/theme';
import { useLocale } from '../../i18n/locale';
import { AppBottomSheet, Button, ListRow, SearchField } from '../../ui';

export function NewSidechatSheet({
  visible,
  profiles,
  onClose,
  onCreate,
}: {
  visible: boolean;
  profiles: readonly ChatProfile[];
  onClose(): void;
  onCreate(profileId: string): Promise<void>;
}) {
  const { theme } = useTheme();
  const { t } = useLocale();
  const [selectedId, setSelectedId] = useState<string>('');
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    if (visible) {
      const ready = profiles.find((p) => p.availability === 'ready') ?? profiles[0];
      setSelectedId(ready?.profileId ?? '');
    }
  }, [profiles, visible]);

  const handleCreate = async () => {
    if (!selectedId || creating) return;
    setCreating(true);
    try {
      await onCreate(selectedId);
      onClose();
    } finally {
      setCreating(false);
    }
  };

  return (
    <AppBottomSheet visible={visible} title={t('chat.sidechat.new')} onClose={onClose}>
      <View style={styles.content}>
        <Text style={[styles.hint, { color: theme.colors.inkMuted }]}>
          {t('chat.sidechat.chooseHarness')}
        </Text>
        <View style={styles.listBox}>
          {profiles.map((profile, idx) => (
            <ListRow
              key={profile.profileId}
              title={profile.kind}
              subtitle={
                profile.availability === 'ready' ? profile.profileId : profile.unavailableReason
              }
              icon="harness"
              selected={selectedId === profile.profileId}
              showDivider={idx < profiles.length - 1}
              onPress={() => setSelectedId(profile.profileId)}
            />
          ))}
        </View>
        <View style={styles.footer}>
          <Button
            label={t('chat.sidechat.create')}
            variant="primary"
            fullWidth
            disabled={!selectedId || creating}
            onPress={() => void handleCreate()}
          />
        </View>
      </View>
    </AppBottomSheet>
  );
}

export function SidechatActionsSheet({
  session,
  folders,
  onClose,
  onRename,
  onMoveToFolder,
  onToggleArchive,
}: {
  session: SidechatSummary | null;
  folders: readonly SidechatFolder[];
  onClose(): void;
  onRename(conversationId: string, name: string): Promise<void>;
  onMoveToFolder(conversationId: string, folderId: string | null): Promise<void>;
  onToggleArchive(conversationId: string, archived: boolean): Promise<void>;
}) {
  const { theme } = useTheme();
  const { t } = useLocale();
  const [mode, setMode] = useState<'menu' | 'rename' | 'move'>('menu');
  const [nameInput, setNameInput] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (session) {
      setMode('menu');
      setNameInput(session.title);
    }
  }, [session]);

  if (!session) return null;

  const currentFolderName =
    folders.find((f) => f.id === session.folderId)?.name ?? t('chat.sidechat.rootFolder');

  const sheetTitle =
    mode === 'rename'
      ? t('chat.sidechat.renameTitle')
      : mode === 'move'
        ? t('chat.sidechat.moveToFolder')
        : session.title;

  return (
    <AppBottomSheet visible={Boolean(session)} title={sheetTitle} onClose={onClose}>
      {mode === 'menu' ? (
        <View style={styles.menuList}>
          <ListRow
            title={t('chat.sidechat.rename')}
            icon="edit"
            showChevron
            showDivider
            onPress={() => setMode('rename')}
          />
          <ListRow
            title={t('chat.sidechat.moveToFolder')}
            subtitle={currentFolderName}
            icon="folder"
            showChevron
            showDivider
            onPress={() => setMode('move')}
          />
          <ListRow
            title={session.archived ? t('chat.sidechat.unarchive') : t('chat.sidechat.archive')}
            icon="archive"
            onPress={() => {
              setBusy(true);
              void onToggleArchive(session.conversationId, !session.archived).finally(() => {
                setBusy(false);
                onClose();
              });
            }}
          />
        </View>
      ) : mode === 'rename' ? (
        <View style={styles.content}>
          <Text style={[styles.fieldLabel, { color: theme.colors.inkMuted }]}>
            {t('chat.sidechat.nameLabel')}
          </Text>
          <TextInput
            value={nameInput}
            onChangeText={setNameInput}
            autoFocus
            style={[
              styles.input,
              {
                color: theme.colors.ink,
                backgroundColor: theme.colors.surfaceSubtle,
                borderColor: theme.colors.border,
              },
            ]}
          />
          <View style={styles.footer}>
            <Button
              label={t('common.save')}
              variant="primary"
              fullWidth
              disabled={!nameInput.trim() || busy}
              onPress={() => {
                setBusy(true);
                void onRename(session.conversationId, nameInput.trim()).finally(() => {
                  setBusy(false);
                  onClose();
                });
              }}
            />
          </View>
        </View>
      ) : (
        <View style={styles.menuList}>
          <ListRow
            title={t('chat.sidechat.rootFolder')}
            icon="folder"
            selected={session.folderId === null}
            showDivider={folders.length > 0}
            onPress={() => {
              void onMoveToFolder(session.conversationId, null).finally(onClose);
            }}
          />
          {folders.map((folder, idx) => (
            <ListRow
              key={folder.id}
              title={folder.name}
              icon="folder"
              selected={session.folderId === folder.id}
              showDivider={idx < folders.length - 1}
              onPress={() => {
                void onMoveToFolder(session.conversationId, folder.id).finally(onClose);
              }}
            />
          ))}
        </View>
      )}
    </AppBottomSheet>
  );
}

export function ReferenceChatSheet({
  visible,
  onClose,
  loadSources,
  listSessions,
  prepareReference,
  onPickReference,
}: {
  visible: boolean;
  onClose(): void;
  loadSources(): Promise<SessionReferenceSource[]>;
  listSessions(sourceId: string, query?: string): Promise<SessionReferenceItem[]>;
  prepareReference(sourceId: string, id: string): Promise<MessageReference | null>;
  onPickReference(ref: MessageReference): void;
}) {
  const { theme } = useTheme();
  const { t } = useLocale();
  const [sources, setSources] = useState<SessionReferenceSource[]>([]);
  const [activeSourceId, setActiveSourceId] = useState<string>('');
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<SessionReferenceItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [preparingId, setPreparingId] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) return;
    setLoading(true);
    void loadSources()
      .then((list) => {
        setSources(list);
        const first = list[0]?.id ?? '';
        setActiveSourceId(first);
        if (first) return listSessions(first);
        return [];
      })
      .then((sessions) => setItems(sessions))
      .finally(() => setLoading(false));
  }, [listSessions, loadSources, visible]);

  useEffect(() => {
    if (!visible || !activeSourceId) return;
    const timer = setTimeout(() => {
      setLoading(true);
      void listSessions(activeSourceId, query)
        .then(setItems)
        .finally(() => setLoading(false));
    }, 220);
    return () => clearTimeout(timer);
  }, [activeSourceId, listSessions, query, visible]);

  const handleSelect = async (item: SessionReferenceItem) => {
    if (!activeSourceId || preparingId) return;
    setPreparingId(item.id);
    try {
      const prepared = await prepareReference(activeSourceId, item.id);
      if (prepared) {
        onPickReference(prepared);
        onClose();
      }
    } finally {
      setPreparingId(null);
    }
  };

  return (
    <AppBottomSheet visible={visible} title={t('chat.sheet.referenceChat')} onClose={onClose}>
      <View style={styles.content}>
        <SearchField
          value={query}
          onChangeText={setQuery}
          placeholder={t('chat.sheet.searchChats')}
        />
        {sources.length > 1 ? (
          <View style={styles.sourceTabs}>
            {sources.map((src) => (
              <Button
                key={src.id}
                label={src.label}
                size="pill-sm"
                variant={activeSourceId === src.id ? 'primary' : 'secondary'}
                onPress={() => setActiveSourceId(src.id)}
              />
            ))}
          </View>
        ) : null}
        <ScrollView style={styles.refScroll}>
          {loading ? (
            <View style={styles.loadingWrap}>
              <ActivityIndicator size="small" color={theme.colors.inkMuted} />
            </View>
          ) : items.length === 0 ? (
            <Text style={[styles.emptyText, { color: theme.colors.inkMuted }]}>
              {t('common.empty')}
            </Text>
          ) : (
            items.map((item, idx) => (
              <ListRow
                key={item.id}
                title={item.title || item.id}
                subtitle={item.project?.name}
                icon="reference-chat"
                showDivider={idx < items.length - 1}
                trailing={
                  preparingId === item.id ? (
                    <ActivityIndicator size="small" color={theme.colors.inkMuted} />
                  ) : undefined
                }
                onPress={() => void handleSelect(item)}
              />
            ))
          )}
        </ScrollView>
      </View>
    </AppBottomSheet>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: 20,
    paddingBottom: 14,
    gap: 12,
  },
  menuList: {
    paddingBottom: 10,
  },
  hint: {
    fontSize: 13.5,
  },
  listBox: {
    marginHorizontal: -20,
  },
  footer: {
    marginTop: 6,
  },
  fieldLabel: {
    fontSize: 13,
    fontWeight: '500',
  },
  input: {
    height: 46,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 14,
    fontSize: 15,
  },
  sourceTabs: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  refScroll: {
    maxHeight: 300,
    marginHorizontal: -20,
  },
  loadingWrap: {
    paddingVertical: 28,
    alignItems: 'center',
  },
  emptyText: {
    textAlign: 'center',
    paddingVertical: 24,
    fontSize: 14,
  },
});
