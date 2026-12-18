// Only the server operator can select the signing topic for this deployment.
export function apnsTopic(env) {
  const topic = env.HH_APNS_TOPIC ?? 'com.hiharness.mobile';
  if (topic.length > 255 || !/^[a-zA-Z0-9-]+(?:[.][a-zA-Z0-9-]+)+$/.test(topic))
    throw new Error('HH_APNS_TOPIC must be an explicit bundle identifier.');
  return topic;
}
export const alert = { title: 'hi harness', body: 'This is a test notification.' };
