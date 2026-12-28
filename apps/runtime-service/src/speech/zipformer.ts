// The host passes a fixed local installation, then validated data paths.
// "OnlineRecognizer" is sherpa's name for incremental on-device decoding.
import { createInterface } from 'node:readline';
import { createRequire } from 'node:module';
const [modulePath, encoder, decoder, joiner, tokens] = process.argv.slice(2);
if (!modulePath) throw Error('Missing speech adapter');
// Resolve only the fixed, verified adapter directory supplied by the Runtime.
const require = createRequire(modulePath);
const { OnlineRecognizer } = require('./sherpa-onnx-node');
const recognizer = new OnlineRecognizer({
  featConfig: { sampleRate: 16000, featureDim: 80 },
  modelConfig: { transducer: { encoder, decoder, joiner }, tokens, numThreads: 2, provider: 'cpu' },
  decodingMethod: 'greedy_search',
  enableEndpoint: false,
});
const stream = recognizer.createStream();
const input = createInterface({ input: process.stdin });
input.on('line', (line) => {
  // An empty frame flushes the tail once at end of capture.
  const bytes = Buffer.from(line, 'base64');
  const samples = new Float32Array(line ? bytes.length / 2 : 4800);
  for (let i = 0; i < bytes.length; i += 2) samples[i / 2] = bytes.readInt16LE(i) / 32768;
  stream.acceptWaveform({ sampleRate: 16000, samples });
  if (!line) stream.inputFinished();
  while (recognizer.isReady(stream)) recognizer.decode(stream);
  process.stdout.write(JSON.stringify(recognizer.getResult(stream).text) + '\n');
  if (!line) input.close();
});
