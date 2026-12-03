import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import mqtt, { type MqttClient } from 'mqtt';
import { AppError } from '../../../common/app-error.js';
import { env } from '../../../config/env.js';
import { BrokerAccounts } from './broker-accounts.js';

export type PushAction =
  | 'stock.changed'
  | 'payment.updated'
  | 'settings.changed'
  | 'permissions.changed'
  | 'employees.changed'
  | 'terminals.changed'
  | 'shop.changed'
  | 'catalogue.changed'
  | 'paper.changed'; // templates, stations, pictures (chapter 29)

@Injectable()
export class PushService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Push');
  private client?: MqttClient;
  // With accounts at the broker (production), the class that makes one per shop. Without: nothing.
  private readonly accounts = env.MQTT_ACCOUNTS === 'dynsec'
    ? new BrokerAccounts({ url: env.MQTT_URL, username: env.MQTT_USERNAME!, password: env.MQTT_PASSWORD!, secret: env.MQTT_DEVICE_SECRET! })
    : null;

  onModuleInit() {
    // connect() returns at once and keeps retrying in the background.
    this.client = mqtt.connect(env.MQTT_URL, { reconnectPeriod: 2000, ...(env.MQTT_USERNAME ? { username: env.MQTT_USERNAME, password: env.MQTT_PASSWORD } : {}) });
    this.client.on('connect', () => this.logger.log(`connected to ${env.MQTT_URL}`));
    this.client.on('error', (e) => this.logger.warn(`broker: ${e.message}`));
  }

  // Tell every device of a shop that something changed. Never throws: if the broker
  // is down the change is still saved, and devices catch up by polling.
  publish(shopId: string, action: PushAction, payload: Record<string, unknown> = {}) {
    const message = JSON.stringify({ id: randomUUID(), action, at: new Date().toISOString(), payload });
    this.client?.publish(`shop/${shopId}`, message, { qos: 1 }, (err) => {
      if (err) this.logger.warn(`publish ${action} failed: ${err.message}`);
    });
  }

  // How a device of this shop listens (chapter 41): where the broker is for a device, the one
  // topic it may hear, and what to sign in with when the broker asks. A terminal that gets no
  // answer here simply goes on polling.
  async access(shopId: string) {
    const account = this.accounts ? await this.accounts.ensure(shopId).catch((e: Error) => { this.logger.warn(`broker account: ${e.message}`); throw new AppError('PUSH_UNAVAILABLE'); }) : null;
    return { url: env.MQTT_DEVICE_URL, topic: `shop/${shopId}`, username: account?.username ?? null, password: account?.password ?? null };
  }

  async onModuleDestroy() {
    await this.accounts?.close();
    await this.client?.endAsync(true);
  }
}
