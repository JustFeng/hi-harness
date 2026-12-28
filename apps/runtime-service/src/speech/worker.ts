import { macSpeech } from './macos.js';
import { serveSpeech } from './server.js';

let running: ReturnType<typeof serveSpeech> | undefined;
process.once('disconnect', async () => {
  try {
    await (await running)?.close();
  } finally {
    process.exit(0);
  }
});
process.once('message', ({ token, root }: { token: string; root: string }) => {
  running = serveSpeech(macSpeech(root), token);
  void running.then(
    ({ port }) => {
      if (process.connected) process.send?.({ port });
    },
    () => process.exit(1),
  );
});
