import express, { type Express } from 'express';
import { existsSync } from 'fs';
import { fileURLToPath } from 'url';
import { ConsoleNotifier, LineNotifier, type Notifier } from './notifier.js';
import { createAgentLinksRouter } from './http.js';
import { LinksPlusProvider } from './providers/links-plus.js';
import { createOmiseCoreClient, OmiseLinksProvider, type OmiseCoreClient } from './providers/omise-links.js';
import { SimulatedProvider } from './providers/simulated.js';
import { ProviderRegistry, type PaymentLinkProvider } from './providers/types.js';
import { AgentLinksService } from './service.js';
import { InMemoryAgentLinksStore, type AgentLinksStore } from './store.js';

/** The interactive concept demo, built by `npm run build:demo`. */
const DEMO_PAGE = fileURLToPath(new URL('../../public/agent-links-demo.html', import.meta.url));

export interface AgentLinksConfig {
  port: number;
  publicBaseUrl: string;
  /** Simulated hosted page for demos and tests (no Omise keys needed). */
  enableSimulated: boolean;
  omiseSecretKey?: string;
  omiseApiBase?: string;
  linksPlus?: { baseUrl: string; apiKey: string; defaultTemplateId?: string; authHeader?: string; authScheme?: string };
  lineChannelAccessToken?: string;
  adminKey?: string;
  allowOpenSignup: boolean;
  seedDemo: boolean;
  /** Fixed agent token for the seeded demo mandate, so MCP config survives restarts. */
  demoAgentToken?: string;
  sweepIntervalMs: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AgentLinksConfig {
  const port = Number(env.AGENT_LINKS_PORT ?? 3100);
  const production = env.NODE_ENV === 'production';
  const flag = (value: string | undefined, fallback: boolean) =>
    value === undefined ? fallback : ['1', 'true', 'yes'].includes(value.toLowerCase());
  return {
    port,
    publicBaseUrl: env.AGENT_LINKS_PUBLIC_URL ?? `http://localhost:${port}`,
    enableSimulated: flag(env.AGENT_LINKS_SIMULATED, !production),
    omiseSecretKey: env.OMISE_SECRET_KEY || undefined,
    omiseApiBase: env.OMISE_API_BASE || undefined,
    linksPlus:
      env.LINKS_PLUS_API_KEY
        ? {
            baseUrl: env.LINKS_PLUS_API_URL ?? 'https://linksplus-api.omise.co',
            apiKey: env.LINKS_PLUS_API_KEY,
            defaultTemplateId: env.LINKS_PLUS_TEMPLATE_ID,
            authHeader: env.LINKS_PLUS_AUTH_HEADER,
            authScheme: env.LINKS_PLUS_AUTH_SCHEME,
          }
        : undefined,
    lineChannelAccessToken: env.LINE_CHANNEL_ACCESS_TOKEN || undefined,
    adminKey: env.AGENT_LINKS_ADMIN_KEY || undefined,
    allowOpenSignup: flag(env.AGENT_LINKS_OPEN_SIGNUP, !production),
    seedDemo: flag(env.AGENT_LINKS_SEED_DEMO, !production),
    demoAgentToken: env.AGENT_LINKS_DEMO_AGENT_TOKEN || undefined,
    sweepIntervalMs: Number(env.AGENT_LINKS_SWEEP_INTERVAL_MS ?? 30_000),
  };
}

export interface AgentLinksApp {
  app: Express;
  service: AgentLinksService;
  providers: ProviderRegistry;
  simulated?: SimulatedProvider;
  /** Starts the periodic expiry / late-payment sweep. Returns a stop function. */
  startSweeper(): () => void;
}

export interface BuildOptions {
  store?: AgentLinksStore;
  notifier?: Notifier;
  clock?: () => Date;
  log?: (message: string) => void;
  /** Extra or replacement providers (e.g. fakes in tests). */
  providers?: PaymentLinkProvider[];
  /** Override how an Omise account is chosen per merchant. */
  omiseClientFor?: () => OmiseCoreClient;
}

export function buildAgentLinksApp(config: AgentLinksConfig, options: BuildOptions = {}): AgentLinksApp {
  const log = options.log ?? ((message: string) => console.log(`[agent-links] ${message}`));
  const providers = new ProviderRegistry();

  let simulated: SimulatedProvider | undefined;
  if (config.enableSimulated) {
    simulated = new SimulatedProvider({ baseUrl: config.publicBaseUrl, now: options.clock });
    providers.register(simulated);
  }

  // MVP: one Omise account stands in for every merchant. In production the
  // Omise platform resolves each merchant's own account here.
  const omiseClient =
    options.omiseClientFor ??
    (config.omiseSecretKey
      ? (() => {
          const client = createOmiseCoreClient(config.omiseSecretKey!, config.omiseApiBase);
          return () => client;
        })()
      : undefined);
  if (omiseClient) {
    providers.register(new OmiseLinksProvider(omiseClient));
    if (config.linksPlus) providers.register(new LinksPlusProvider({ ...config.linksPlus, core: omiseClient }));
  }
  for (const provider of options.providers ?? []) providers.register(provider);

  const notifier =
    options.notifier ??
    (config.lineChannelAccessToken ? new LineNotifier(config.lineChannelAccessToken) : new ConsoleNotifier());

  const service = new AgentLinksService({
    store: options.store ?? new InMemoryAgentLinksStore(),
    providers,
    notifier,
    publicBaseUrl: config.publicBaseUrl,
    clock: options.clock,
    log,
  });

  const app = express();
  app.disable('x-powered-by');
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', providers: providers.kinds(), notifier: notifier.channel });
  });
  app.get('/demo', (_req, res) => {
    if (!existsSync(DEMO_PAGE)) {
      res.status(404).type('text/plain').send('The demo page has not been built. Run `npm run build:demo`.');
      return;
    }
    res.sendFile(DEMO_PAGE);
  });
  app.use(
    createAgentLinksRouter({
      service,
      adminKey: config.adminKey,
      allowOpenSignup: config.allowOpenSignup,
      simulated,
      log,
    })
  );

  return {
    app,
    service,
    providers,
    simulated,
    startSweeper() {
      const timer = setInterval(() => {
        service.sweep().catch((error) => log(`sweep failed: ${error.message}`));
      }, config.sweepIntervalMs);
      timer.unref();
      return () => clearInterval(timer);
    },
  };
}
