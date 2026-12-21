import { FeedbackToast } from '../../ui/result-toast.js';
import {
  desktopBridge,
  installedWindows,
  windowsHost,
  windowsRequest,
} from '../../host/desktop-bridge.js';
import { t } from '../../i18n/locale.js';
import { Drawer } from '../../ui/components.js';
import { LoadingSpinner } from '../../ui/loading.js';
import { useEffect, useState } from 'react';
import { desktopIdentity } from '../../host/account-client.js';

export interface Attachment {
  path: string;
  name: string;
  kind: 'file' | 'image';
}
export async function attachmentRequest<T>(
  method: string,
  input: Record<string, unknown> = {},
  expectedIdentity?: string | null,
): Promise<T> {
  const identity = expectedIdentity === undefined ? desktopIdentity() : expectedIdentity;
  if (windowsHost() && typeof input.path === 'string' && identity) {
    const query = new URLSearchParams({ path: input.path });
    if (typeof input.conversationId === 'string') query.set('conversationId', input.conversationId);
    if (method === 'addFileAttachment') {
      const response = await fetch('/hh-attachments/add?' + query, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-hh-identity': identity },
        body: '{}',
      });
      if (!response.ok) throw new Error('file_unavailable');
      const result = (await response.json()) as T;
      if (identity !== desktopIdentity()) throw new Error('identity_changed');
      return result;
    }
    if (
      installedWindows() &&
      ['openLocalFile', 'revealLocalFile', 'copyImage', 'copyMessageImage'].includes(method)
    ) {
      await windowsRequest('windowsFile', JSON.stringify({ ...input, method, identity }));
      return undefined as T;
    }
  }
  const bridge = desktopBridge();
  if (!bridge) throw new Error(t('desktop.attachments.nativeRequired'));
  return (await bridge.postMessage({
    method,
    ...input,
    identity,
  })) as T;
}
export function chooseChatFiles(): Promise<Attachment[]> {
  if (!windowsHost()) return attachmentRequest<Attachment[]>('chooseAttachments');
  const identity = desktopIdentity();
  const picker = document.createElement('input');
  picker.type = 'file';
  picker.multiple = true;
  return new Promise((resolve, reject) => {
    picker.oncancel = () => resolve([]);
    picker.onchange = () =>
      uploadWindowsFiles(Array.from(picker.files ?? []), identity).then(resolve, reject);
    picker.showPicker();
  });
}

async function uploadWindowsFiles(files: File[], identity: string | null): Promise<Attachment[]> {
  if (!identity || identity !== desktopIdentity())
    throw new Error(t('desktop.chat.attachmentUnavailable'));
  if (files.length > 8) throw new Error(t('desktop.attachments.limit'));
  if (files.some((file) => file.size > 20 * 1024 * 1024))
    throw new Error(t('desktop.attachments.sizeLimit'));
  const saved: Attachment[] = [];
  for (const file of files) {
    const response = await fetch(
      '/hh-attachments/import?' + new URLSearchParams({ name: file.name }),
      {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream', 'x-hh-identity': identity },
        body: file,
      },
    );
    if (!response.ok || identity !== desktopIdentity())
      throw new Error(t('desktop.chat.attachmentUnavailable'));
    saved.push((await response.json()) as Attachment);
  }
  return saved;
}

export { attachmentMarkdown } from '@hi-harness/contracts/chat-attachment';
export function attachmentSummary(text: string): string {
  return text.replace(
    /(!?)\[((?:\\.|[^\]\\])*)\]\(<((?:\/|[A-Za-z]:\/)[^>\r\n]+)>\)/g,
    (source, image, name, path) =>
      image || path.includes('/.hh-attachments/')
        ? `${image ? t('desktop.attachments.imageMarker') : t('desktop.attachments.fileMarker')} ${name.replace(/\\([\[\]\\])/g, '$1')}`
        : source,
  );
}
// The draft and the sent bubble share the authorized local image.
const imagePreviews = new Map<string, string>();
const imageRequests = new Map<string, Promise<string>>();
let previewBytes = 0;
function readImagePreview(
  key: string,
  path: string,
  identity: string | null,
  messageImage: boolean,
  conversationId: string | undefined,
  gateway: boolean,
) {
  const pending = imageRequests.get(key);
  if (pending) return pending;
  async function load() {
    if (gateway) {
      const { readChatImage } = await import('../../host/chat-client.js');
      return readChatImage(path, identity);
    }
    if (windowsHost() && identity) {
      const query = new URLSearchParams({
        path,
        ...(messageImage && { message: 'true' }),
        ...(conversationId && { conversationId }),
      });
      const response = await fetch('/hh-attachments/image?' + query, {
        headers: { 'x-hh-identity': identity },
      });
      if (!response.ok) throw new Error('image_unavailable');
      return (await response.json()) as string;
    }
    return attachmentRequest<string>(
      messageImage ? 'readMessageImage' : 'readImage',
      { path, ...(conversationId ? { conversationId } : {}) },
      identity,
    );
  }
  const request = load()
    .then((source) => {
      if (identity !== desktopIdentity()) throw new Error('identity_changed');
      if (source.length > 28_000_000) return source;
      while (imagePreviews.size >= 24 || previewBytes + source.length > 28_000_000) {
        const oldest = imagePreviews.keys().next().value!;
        previewBytes -= imagePreviews.get(oldest)!.length;
        imagePreviews.delete(oldest);
      }
      imagePreviews.set(key, source);
      previewBytes += source.length;
      return source;
    })
    .finally(() => imageRequests.delete(key));
  imageRequests.set(key, request);
  return request;
}
export function ChatImage({
  path,
  name,
  conversationId,
  messageImage = false,
  gateway = false,
  linked = false,
}: {
  path: string;
  name: string;
  conversationId?: string | undefined;
  messageImage?: boolean;
  gateway?: boolean;
  linked?: boolean;
}) {
  const identity = desktopIdentity();
  const key = JSON.stringify([identity, path, messageImage, conversationId, gateway]);
  const [loaded, setLoaded] = useState<{ key: string; source: string }>();
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState(false);
  const source = (loaded?.key === key ? loaded.source : undefined) ?? imagePreviews.get(key);
  useEffect(() => {
    if (source) return;
    let active = true;
    setError('');
    readImagePreview(key, path, identity, messageImage, conversationId, gateway).then(
      (value) => {
        if (active && identity === desktopIdentity()) setLoaded({ key, source: value });
      },
      () => {
        if (active) setError(t('desktop.attachments.imageUnavailable'));
      },
    );
    return () => {
      active = false;
    };
  }, [identity, key, path, source, messageImage, conversationId, gateway]);
  if (gateway && error && !source) return <span title={error}>{name}</span>;
  const content = source ? (
    <img src={source} alt={name} />
  ) : (
    <span
      className="chat-image-placeholder"
      aria-label={error || t('desktop.attachments.loadingImage')}
    >
      {!error && <LoadingSpinner />}
    </span>
  );
  // Gateway resources must never reach native context-menu actions as filesystem paths.
  const imageData = gateway
    ? {}
    : { 'data-image-path': path, 'data-message-image': messageImage || undefined };
  function preview() {
    if (!source || identity !== desktopIdentity()) return;
    if (windowsHost() || !desktopBridge()) return setExpanded(true);
    const request = gateway
      ? attachmentRequest(
          'previewArtifactImage',
          {
            name:
              /^[^/\x00-\x1f\x7f]{1,255}$/.test(name) && name !== '.' && name !== '..'
                ? name
                : t('desktop.markdown.image'),
            mimeType: source.slice(5, source.indexOf(';')),
            base64: source.slice(source.indexOf(',') + 1),
          },
          identity,
        )
      : attachmentRequest(
          messageImage ? 'previewMessageImage' : 'previewImage',
          {
            path,
            ...(conversationId ? { conversationId } : {}),
          },
          identity,
        );
    void request.catch(() => setError(t('desktop.attachments.previewUnavailable')));
  }
  return (
    <span className="chat-image" {...(linked ? imageData : {})}>
      {linked ? (
        content
      ) : (
        <button
          type="button"
          {...imageData}
          aria-label={t('desktop.attachments.openImagePreview', { name })}
          disabled={!source}
          onClick={preview}
        >
          {content}
        </button>
      )}
      {expanded && source && (
        <Drawer title={name} onClose={() => setExpanded(false)}>
          <img className="artifact-image" src={source} alt={name} />
        </Drawer>
      )}
      {error && <FeedbackToast tone="danger">{error}</FeedbackToast>}
    </span>
  );
}
export async function savePastedFiles(files: File[], clipboard = false): Promise<Attachment[]> {
  const { desktopIdentity } = await import('../../host/account-client.js');
  const identity = desktopIdentity();
  if (windowsHost()) return uploadWindowsFiles(files, identity);
  if (files.length > 8) throw new Error(t('desktop.attachments.limit'));
  if (clipboard && files.length === 1) {
    const gif = await attachmentRequest<Attachment | null>('pasteGif', {}, identity);
    if (gif) return [gif];
  }
  // Read sequentially so multiple large clipboard images do not multiply peak memory.
  const result: Attachment[] = [];
  for (const file of files) {
    if (file.size > 20 * 1024 * 1024) throw new Error(t('desktop.attachments.sizeLimit'));
    const base64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1]!);
      reader.onerror = () => reject(new Error(t('desktop.attachments.readFailed')));
      reader.readAsDataURL(file);
    });
    result.push(
      await attachmentRequest<Attachment>(
        'saveAttachment',
        {
          name: file.name || t('desktop.attachments.pastedImageName'),
          base64,
        },
        identity,
      ),
    );
  }
  return result;
}
