// Prints every push message the backend sends, as the devices of a shop would receive it.
//   pnpm push:listen
import mqtt from 'mqtt';
import { env } from '../src/config/env.js';

const client = mqtt.connect(env.MQTT_URL);
client.on('connect', () => {
  client.subscribe('shop/#');
  console.log(`listening on ${env.MQTT_URL}, topic shop/#  (Ctrl+C to stop)`);
});
client.on('message', (topic, message) => console.log(topic, message.toString()));
client.on('error', (e) => console.error('broker:', e.message));
