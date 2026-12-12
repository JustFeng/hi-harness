import { File } from 'expo-file-system';
import {
  createHubAuthenticatedTransport as createTransport,
  pairHubWithUri as pair,
  type HubConnection,
} from './hub-e2ee-core';
import { ensureHubCryptoProvider } from './hub-crypto';

export function pairHubWithUri(...args: Parameters<typeof pair>) {
  ensureHubCryptoProvider();
  return pair(...args);
}

export function createHubAuthenticatedTransport(config: HubConnection) {
  ensureHubCryptoProvider();
  return createTransport(config, {
    readBase64: (uri) => new File(uri).base64(),
    async writeBase64(uri, data) {
      new File(uri).write(data, { encoding: 'base64' });
    },
  });
}
