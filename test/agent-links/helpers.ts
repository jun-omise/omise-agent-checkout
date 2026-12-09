import type { Notification, Notifier } from '../../src/agent-links/notifier.js';
import { SimulatedProvider } from '../../src/agent-links/providers/simulated.js';
import { ProviderRegistry } from '../../src/agent-links/providers/types.js';
import { seedDemoMerchants, seedDemoWallet } from '../../src/agent-links/seed.js';
import { AgentLinksService } from '../../src/agent-links/service.js';
import { InMemoryAgentLinksStore } from '../../src/agent-links/store.js';

export class RecordingNotifier implements Notifier {
  readonly channel = 'test';
  sent: Notification[] = [];
  async notify(n: Notification): Promise<void> {
    this.sent.push(structuredClone(n));
  }
  kinds(): string[] {
    return this.sent.map((n) => n.kind);
  }
}

export class TestClock {
  constructor(public current = new Date('2026-12-10T03:00:00.000Z')) {} // 10:00 in Bangkok
  now = () => new Date(this.current);
  advance(ms: number) {
    this.current = new Date(this.current.getTime() + ms);
  }
}

export const MINUTE = 60_000;
export const COFFEE = 'mch_demo_ratchada_roasters';
export const STATIONERY = 'mch_demo_sukhumvit_stationery';
export const TRIPS = 'mch_demo_andaman_day_trips';
export const UNVERIFIED = 'mch_demo_unverified_gadgets';

export async function setup(options: { supportsDisable?: boolean } = {}) {
  const clock = new TestClock();
  const notifier = new RecordingNotifier();
  const store = new InMemoryAgentLinksStore();
  const simulated = new SimulatedProvider({
    baseUrl: 'http://test.local',
    supportsDisable: options.supportsDisable,
    now: clock.now,
  });
  const providers = new ProviderRegistry().register(simulated);
  const logs: string[] = [];
  const service = new AgentLinksService({
    store,
    providers,
    notifier,
    publicBaseUrl: 'http://test.local',
    clock: clock.now,
    log: (m) => logs.push(m),
  });
  simulated.onCharge((charge) =>
    service.handleChargeNotification({ provider: 'simulated', chargeId: charge.id, linkId: charge.linkId }).then(() => undefined)
  );
  await seedDemoMerchants(service, 'simulated');
  const wallet = await seedDemoWallet(service);
  return { clock, notifier, store, simulated, service, logs, ...wallet };
}
