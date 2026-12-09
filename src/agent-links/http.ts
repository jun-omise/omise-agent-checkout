import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import { InMemoryCatalog } from './catalog.js';
import { renderCompletePage, renderSimulatedPayPage } from './pages.js';
import type { SimulatedProvider } from './providers/simulated.js';
import {
  serializeBudget,
  serializeMandate,
  serializeMerchant,
  serializeProduct,
  serializePurchase,
} from './serialize.js';
import type { AgentLinksService } from './service.js';
import type { Mandate, Product, ProviderKind, WalletUser } from './types.js';
import { AgentLinksError, safeEqual } from './util.js';

export interface RouterOptions {
  service: AgentLinksService;
  /** Bearer key for /v1/admin routes. Admin routes are disabled without it. */
  adminKey?: string;
  /** Lets anyone create a wallet user via POST /v1/users (demo only). */
  allowOpenSignup?: boolean;
  /** Mounts the simulated hosted payment page when present. */
  simulated?: SimulatedProvider;
  log?: (message: string) => void;
}

type Handler = (req: Request, res: Response) => Promise<unknown>;

const param = (req: Request, name: string): string => {
  const value = (req.params as Record<string, string | string[]>)[name];
  return Array.isArray(value) ? value[0] : value;
};

const queryString = (req: Request, name: string): string | undefined => {
  const value = req.query[name];
  return typeof value === 'string' ? value : undefined;
};

function bearer(req: Request): string | undefined {
  const header = req.header('authorization');
  const match = header?.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim();
}

const optionalInt = (value: unknown, field: string): number | undefined => {
  if (value === undefined || value === null) return undefined;
  if (!Number.isInteger(value)) throw new AgentLinksError(400, 'invalid_request', `${field} must be an integer (satang)`);
  return value as number;
};

function parseProducts(raw: unknown): Product[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new AgentLinksError(400, 'invalid_request', 'products must be an array');
  return raw.map((p: any, idx) => {
    if (!p?.sku || !p?.name || !Number.isInteger(p?.price) || p.price <= 0) {
      throw new AgentLinksError(400, 'invalid_request', `products[${idx}] needs sku, name and a positive integer price`);
    }
    return {
      sku: String(p.sku),
      name: String(p.name),
      description: p.description,
      price: p.price,
      currency: 'THB',
      category: p.category,
      inStock: p.in_stock !== false,
    };
  });
}

export function createAgentLinksRouter(options: RouterOptions): Router {
  const { service, simulated } = options;
  const log = options.log ?? ((message: string) => console.log(`[agent-links] ${message}`));
  const router = express.Router();
  const json = express.json({ limit: '100kb' });

  const handle =
    (fn: Handler) =>
    (req: Request, res: Response, next: NextFunction): void => {
      fn(req, res).catch(next);
    };

  const requireUser = async (req: Request): Promise<WalletUser> => {
    const token = bearer(req);
    const user = token ? await service.authenticateUser(token) : null;
    if (!user) throw new AgentLinksError(401, 'unauthorized', 'A valid user token is required');
    return user;
  };

  const requireAgent = async (req: Request): Promise<Mandate> => {
    const token = bearer(req);
    const mandate = token ? await service.authenticateAgent(token) : null;
    if (!mandate) throw new AgentLinksError(401, 'unauthorized', 'A valid agent token is required');
    return mandate;
  };

  const requireAdmin = (req: Request): void => {
    if (!options.adminKey) throw new AgentLinksError(503, 'admin_disabled', 'Admin routes are disabled: set AGENT_LINKS_ADMIN_KEY');
    const token = bearer(req);
    if (!token || !safeEqual(token, options.adminKey)) throw new AgentLinksError(401, 'unauthorized', 'Invalid admin key');
  };

  const agentView = (mandate: Mandate) => ({
    includeLinkUrl: mandate.shareLinkWithAgent,
    notificationChannel: service.notificationChannel,
  });
  const userView = { includeLinkUrl: true, notificationChannel: service.notificationChannel, includeEvents: true };

  // ───────────────────────── user (wallet owner) ─────────────────────────

  router.post(
    '/v1/users',
    json,
    handle(async (req, res) => {
      if (!options.allowOpenSignup) throw new AgentLinksError(403, 'signup_disabled', 'Open signup is disabled');
      const { user, userToken } = await service.createUser({
        displayName: req.body?.display_name,
        email: req.body?.email,
        lineUserId: req.body?.line_user_id,
        locale: req.body?.locale,
      });
      res.status(201).json({ user, user_token: userToken });
    })
  );

  router.get(
    '/v1/me',
    handle(async (req, res) => {
      res.json({ user: await requireUser(req) });
    })
  );

  router.post(
    '/v1/mandates',
    json,
    handle(async (req, res) => {
      const user = await requireUser(req);
      const b = req.body ?? {};
      const { mandate, agentToken } = await service.createMandate(user.id, {
        agentName: b.agent_name,
        description: b.description,
        limits: {
          perPurchase: b.limits?.per_purchase,
          daily: optionalInt(b.limits?.daily, 'limits.daily'),
          monthly: optionalInt(b.limits?.monthly, 'limits.monthly'),
          lifetime: optionalInt(b.limits?.lifetime, 'limits.lifetime'),
        },
        merchants: b.merchants
          ? {
              mode: b.merchants.mode,
              merchantIds: b.merchants.merchant_ids,
              blockedCategories: b.merchants.blocked_categories,
            }
          : undefined,
        maxPendingRequests: b.max_pending_requests,
        linkTtlSeconds: b.link_ttl_seconds,
        shareLinkWithAgent: b.share_link_with_agent,
        expiresAt: b.expires_at,
      });
      res.status(201).json({
        mandate: serializeMandate(mandate),
        agent_token: agentToken,
        note: 'Give agent_token to the agent (e.g. the Agent Links+ MCP server). It is shown only once.',
      });
    })
  );

  router.get(
    '/v1/mandates',
    handle(async (req, res) => {
      const user = await requireUser(req);
      const mandates = await service.listMandates(user.id);
      const data = [];
      for (const m of mandates) data.push({ ...serializeMandate(m), budget: serializeBudget(await service.getBudget(m)) });
      res.json({ object: 'list', data });
    })
  );

  router.post(
    '/v1/mandates/:id/revoke',
    handle(async (req, res) => {
      const user = await requireUser(req);
      res.json(serializeMandate(await service.revokeMandate(user.id, param(req, 'id'))));
    })
  );

  router.get(
    '/v1/purchases',
    handle(async (req, res) => {
      const user = await requireUser(req);
      const purchases = await service.listPurchases({ userId: user.id });
      res.json({ object: 'list', data: purchases.map((p) => serializePurchase(p, userView)) });
    })
  );

  router.get(
    '/v1/purchases/:id',
    handle(async (req, res) => {
      const user = await requireUser(req);
      res.json(serializePurchase(await service.getPurchase(param(req, 'id'), { userId: user.id }), userView));
    })
  );

  // ───────────────────────────── agent ─────────────────────────────

  router.get(
    '/v1/agent/mandate',
    handle(async (req, res) => {
      const mandate = await requireAgent(req);
      res.json({ mandate: serializeMandate(mandate), budget: serializeBudget(await service.getBudget(mandate)) });
    })
  );

  router.get(
    '/v1/agent/merchants',
    handle(async (req, res) => {
      const mandate = await requireAgent(req);
      const merchants = await service.listMerchantsForMandate(mandate, queryString(req, 'q'));
      res.json({ object: 'list', data: merchants.map((m) => serializeMerchant(m)) });
    })
  );

  router.get(
    '/v1/agent/merchants/:id/products',
    handle(async (req, res) => {
      const mandate = await requireAgent(req);
      const merchantId = param(req, 'id');
      const allowed = await service.listMerchantsForMandate(mandate);
      if (!allowed.some((m) => m.id === merchantId)) {
        throw new AgentLinksError(404, 'not_found', 'Merchant not found or not allowed by this mandate');
      }
      const limit = Number(queryString(req, 'limit') ?? 20);
      const products = await service.searchProducts(merchantId, queryString(req, 'q'), Number.isFinite(limit) ? limit : 20);
      res.json({ object: 'list', data: products.map(serializeProduct) });
    })
  );

  router.post(
    '/v1/agent/purchases',
    json,
    handle(async (req, res) => {
      const mandate = await requireAgent(req);
      const b = req.body ?? {};
      const result = await service.requestPurchase(mandate, {
        merchantId: b.merchant_id,
        items: b.items,
        purpose: b.purpose,
        idempotencyKey: b.idempotency_key ?? req.header('idempotency-key') ?? undefined,
      });
      if (!result.ok) {
        res.status(422).json({
          error: {
            code: 'policy_violation',
            message: 'This purchase is outside what the user has allowed. Nothing was sent to the user.',
            violations: result.violations,
            budget: serializeBudget(result.budget),
          },
        });
        return;
      }
      res.status(result.created ? 201 : 200).json(serializePurchase(result.purchase, agentView(mandate)));
    })
  );

  router.get(
    '/v1/agent/purchases',
    handle(async (req, res) => {
      const mandate = await requireAgent(req);
      const purchases = await service.listPurchases({ mandateId: mandate.id });
      res.json({ object: 'list', data: purchases.map((p) => serializePurchase(p, agentView(mandate))) });
    })
  );

  router.get(
    '/v1/agent/purchases/:id',
    handle(async (req, res) => {
      const mandate = await requireAgent(req);
      const purchase = await service.getPurchase(param(req, 'id'), { mandateId: mandate.id });
      res.json(serializePurchase(purchase, agentView(mandate)));
    })
  );

  router.post(
    '/v1/agent/purchases/:id/cancel',
    handle(async (req, res) => {
      const mandate = await requireAgent(req);
      res.json(serializePurchase(await service.cancelPurchase(mandate, param(req, 'id')), agentView(mandate)));
    })
  );

  router.post(
    '/v1/agent/purchases/:id/refund_request',
    json,
    handle(async (req, res) => {
      const mandate = await requireAgent(req);
      const purchase = await service.requestRefund(mandate, param(req, 'id'), {
        reason: req.body?.reason,
        amount: optionalInt(req.body?.amount, 'amount'),
      });
      res.json(serializePurchase(purchase, agentView(mandate)));
    })
  );

  // ───────────────────────── admin / merchant ops ─────────────────────────

  router.post(
    '/v1/admin/merchants',
    json,
    handle(async (req, res) => {
      requireAdmin(req);
      const b = req.body ?? {};
      const products = parseProducts(b.products);
      const merchant = await service.registerMerchant(
        {
          id: b.id,
          name: b.name,
          description: b.description,
          category: b.category,
          verified: b.verified === true,
          website: b.website,
          supportEmail: b.support_email,
          paymentMethods: b.payment_methods ?? [],
          linkProvider: b.link_provider as ProviderKind,
          linksPlusTemplateId: b.links_plus_template_id,
          agentRefundWindowDays: b.agent_refund_window_days,
        },
        products.length ? new InMemoryCatalog(products) : undefined
      );
      res.status(201).json(serializeMerchant(merchant, { admin: true }));
    })
  );

  router.get(
    '/v1/admin/merchants',
    handle(async (req, res) => {
      requireAdmin(req);
      const merchants = await service.listAllMerchants();
      res.json({ object: 'list', data: merchants.map((m) => serializeMerchant(m, { admin: true })) });
    })
  );

  router.post(
    '/v1/admin/purchases/:id/refund',
    json,
    handle(async (req, res) => {
      requireAdmin(req);
      const purchase = await service.executeRefund(param(req, 'id'), {
        amount: optionalInt(req.body?.amount, 'amount'),
        reason: req.body?.reason,
        by: 'admin',
      });
      res.json(serializePurchase(purchase, userView));
    })
  );

  // ───────────────────────────── webhooks ─────────────────────────────

  /**
   * Omise account webhook (Dashboard → Webhooks). Only charge events matter.
   * The body is untrusted: the service re-fetches the charge from Omise.
   */
  router.post(
    '/webhooks/omise',
    json,
    handle(async (req, res) => {
      const event = req.body ?? {};
      const charge = event?.data;
      if (typeof event?.key === 'string' && event.key.startsWith('charge.') && charge?.object === 'charge' && charge.id) {
        const linkId = typeof charge.link === 'string' ? charge.link : charge.link?.id;
        const purchaseId = typeof charge.metadata?.purchase_id === 'string' ? charge.metadata.purchase_id : undefined;
        for (const provider of ['omise_links', 'links_plus'] as const) {
          try {
            await service.handleChargeNotification({ provider, chargeId: String(charge.id), linkId, purchaseId });
          } catch (error: any) {
            if (!/not configured/.test(error.message)) throw error;
          }
        }
      }
      res.json({ received: true });
    })
  );

  /** Per-link webhook of Payment Links+ (payload format unconfirmed). */
  router.post(
    '/webhooks/links-plus/:purchaseId',
    json,
    handle(async (req, res) => {
      const purchaseId = param(req, 'purchaseId');
      const b = req.body ?? {};
      const candidates = [b.charge_id, b.charge?.id, b.data?.charge_id, b.data?.charge?.id, b.data?.id];
      const chargeId = candidates.find((c) => typeof c === 'string' && c.startsWith('chrg_'));
      try {
        if (chargeId) await service.handleChargeNotification({ provider: 'links_plus', chargeId, purchaseId });
        else await service.syncPurchase(purchaseId);
      } catch (error: any) {
        if (!(error instanceof AgentLinksError && error.status === 404)) throw error;
      }
      res.json({ received: true });
    })
  );

  // ──────────────────────── user-facing pages ────────────────────────

  router.get(
    '/purchases/:id/complete',
    handle(async (req, res) => {
      const purchase = await service.syncPurchase(param(req, 'id')).catch(() => null);
      res.type('html').send(renderCompletePage(purchase));
    })
  );

  if (simulated) {
    simulated.onCharge(async (charge) => {
      await service.handleChargeNotification({ provider: 'simulated', chargeId: charge.id, linkId: charge.linkId });
    });

    const findPurchaseForLink = async (linkId: string) => {
      const link = simulated.getLink(linkId);
      return link ? service.syncPurchase(link.input.purchaseId).catch(() => null) : null;
    };

    router.get(
      '/simulate/pay/:linkId',
      handle(async (req, res) => {
        const linkId = param(req, 'linkId');
        const purchase = await findPurchaseForLink(linkId);
        const link = simulated.getLink(linkId);
        if (!link) throw new AgentLinksError(404, 'not_found', 'Unknown payment link');
        res.type('html').send(renderSimulatedPayPage(link, purchase));
      })
    );

    router.post(
      '/simulate/pay/:linkId',
      express.urlencoded({ extended: false }),
      handle(async (req, res) => {
        const linkId = param(req, 'linkId');
        if (!simulated.getLink(linkId)) throw new AgentLinksError(404, 'not_found', 'Unknown payment link');
        let notice: string | undefined;
        try {
          await simulated.simulatePayment(linkId, {
            method: typeof req.body?.method === 'string' ? req.body.method : undefined,
            outcome: req.body?.outcome === 'failed' ? 'failed' : 'successful',
          });
          if (req.body?.outcome === 'failed') notice = 'Payment declined (simulated). You can try again.';
        } catch (error: any) {
          notice = error.message;
        }
        const purchase = await findPurchaseForLink(linkId);
        res.type('html').send(renderSimulatedPayPage(simulated.getLink(linkId)!, purchase, notice));
      })
    );
  }

  // ───────────────────────────── errors ─────────────────────────────

  router.use((error: any, req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof AgentLinksError) {
      res.status(error.status).json({ error: { code: error.code, message: error.message, ...(error.details ?? {}) } });
      return;
    }
    if (error?.type === 'entity.parse.failed') {
      res.status(400).json({ error: { code: 'invalid_json', message: 'Request body is not valid JSON' } });
      return;
    }
    log(`unhandled error on ${req.method} ${req.path}: ${error?.stack ?? error}`);
    res.status(500).json({ error: { code: 'internal_error', message: 'Something went wrong' } });
  });

  return router;
}
