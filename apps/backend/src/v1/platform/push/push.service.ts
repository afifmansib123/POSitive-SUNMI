import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import mqtt, { type MqttClient } from 'mqtt';
import { env } from '../../../config/env.js';

export type PushAction =
  | 'stock.changed'
  | 'payment.updated'
  | 'settings.changed'
  | 'permissions.changed'
  | 'employees.changed'
  | 'terminals.changed'
  | 'shop.changed'
  | 'catalogue.changed';

@Injectable()
export class PushService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Push');
  private client?: MqttClient;

  onModuleInit() {
    // connect() returns at once and keeps retrying in the background.
    this.client = mqtt.connect(env.MQTT_URL, { reconnectPeriod: 2000 });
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

  async onModuleDestroy() {
    await this.client?.endAsync(true);
  }
}
