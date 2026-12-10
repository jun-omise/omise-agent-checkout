#!/usr/bin/env node
import { config as loadEnv } from 'dotenv';
import { buildAgentLinksApp, loadConfig } from './app.js';
import { seedDemoMerchants, seedDemoWallet } from './seed.js';

loadEnv();

const config = loadConfig();
const { app, service, providers, startSweeper } = buildAgentLinksApp(config);

if (providers.kinds().length === 0) {
  console.error(
    'No payment link provider is configured. Set OMISE_SECRET_KEY (Omise Links), or AGENT_LINKS_SIMULATED=true for the simulator.'
  );
  process.exit(1);
}

async function main() {
  if (config.seedDemo) {
    const provider = providers.has('omise_links') ? 'omise_links' : 'simulated';
    await seedDemoMerchants(service, provider);
    const demo = await seedDemoWallet(service, { agentToken: config.demoAgentToken });
    console.log(
      [
        '',
        `Demo data seeded (payment links via "${provider}")`,
        `  user token : ${demo.userToken}`,
        `  agent token: ${demo.agentToken}   ← AGENT_LINKS_AGENT_TOKEN for the MCP server`,
        `  mandate    : ${demo.mandate.id} (฿3,000 per purchase, ฿5,000/day, ฿20,000/month)`,
        '',
      ].join('\n')
    );
  }

  startSweeper();
  app.listen(config.port, () => {
    console.log(`Omise Agent Links+ API listening on ${config.publicBaseUrl}`);
    console.log(`  providers: ${providers.kinds().join(', ')} · notifications: ${service.notificationChannel}`);
    console.log(`  interactive demo: ${config.publicBaseUrl}/demo`);
  });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
