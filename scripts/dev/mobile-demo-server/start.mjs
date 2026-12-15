import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { createDemoServer } from './server.mjs';

const { values } = parseArgs({
  options: {
    domain: { type: 'string' },
    port: { type: 'string', default: '17643' },
    cert: { type: 'string' },
    key: { type: 'string' },
    'cn-username': { type: 'string', default: 'cn demo' },
    'en-username': { type: 'string', default: 'en demo' },
    'cn-password': { type: 'string' },
    'en-password': { type: 'string' },
  },
});
if (!values.domain) throw new Error('Provide --domain demo.example.com/review');
const origin = values.domain.includes('://') ? values.domain : 'https://' + values.domain;
const port = Number(values.port);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid --port');
if (Boolean(values.cert) !== Boolean(values.key)) throw new Error('Use --cert and --key together.');
const tls = values.cert
  ? { cert: readFileSync(values.cert), key: readFileSync(values.key) }
  : undefined;
const accounts = {
  cn: {
    username: values['cn-username'].trim(),
    password: values['cn-password'] ?? process.env.DEMO_CN_PASSWORD,
  },
  en: {
    username: values['en-username'].trim(),
    password: values['en-password'] ?? process.env.DEMO_EN_PASSWORD,
  },
};
const server = createDemoServer({ origin, tls, accounts });
server.listen(port, '127.0.0.1', () => {
  console.log('Demo page: ' + origin);
  console.log('Manual Direct: ' + new URL(origin).origin);
  console.log('Listening on ' + (tls ? 'https' : 'http') + '://127.0.0.1:' + port);
});
