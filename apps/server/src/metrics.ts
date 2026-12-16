import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

export function createMetrics() {
  const registry = new Registry();
  collectDefaultMetrics({ register: registry });
  const m = {
    registry,
    rooms: new Gauge({ name: 'syncwave_rooms', help: 'Live rooms on this instance', registers: [registry] }),
    devices: new Gauge({ name: 'syncwave_devices', help: 'Connected devices', registers: [registry] }),
    packetsRelayed: new Counter({ name: 'syncwave_packets_relayed_total', help: 'Audio packets sent to devices', registers: [registry] }),
    packetsDropped: new Counter({
      name: 'syncwave_packets_dropped_total',
      help: 'Audio packets not delivered',
      labelNames: ['reason'],
      registers: [registry],
    }),
    bytesRelayed: new Counter({ name: 'syncwave_bytes_relayed_total', help: 'Audio bytes sent', registers: [registry] }),
    joins: new Counter({ name: 'syncwave_joins_total', help: 'Join attempts', labelNames: ['result'], registers: [registry] }),
    adminDenied: new Counter({ name: 'syncwave_admin_denied_total', help: 'Admin actions rejected', registers: [registry] }),
    syncError: new Histogram({
      name: 'syncwave_sync_error_ms',
      help: 'Reported listener sync error (abs, ms)',
      buckets: [1, 2, 5, 10, 20, 40, 80, 160],
      registers: [registry],
    }),
    rtt: new Histogram({
      name: 'syncwave_rtt_ms',
      help: 'Reported listener RTT',
      buckets: [10, 20, 40, 80, 150, 300, 600, 1200],
      registers: [registry],
    }),
  };
  return m;
}
export type Metrics = ReturnType<typeof createMetrics>;
