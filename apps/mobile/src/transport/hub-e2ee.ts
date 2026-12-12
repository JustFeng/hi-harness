import { File } from 'expo-file-system';
import {
  createHubAuthenticatedTransport as createTransport,
  type HubConnection,
} from './hub-e2ee-core';
export { pairHubWithUri } from './hub-e2ee-core';
export function createHubAuthenticatedTransport(config: HubConnection) {
  return createTransport(config, {
    readBase64: (uri) => new File(uri).base64(),
    async writeBase64(uri, data) {
      new File(uri).write(data, { encoding: 'base64' });
    },
  });
}
