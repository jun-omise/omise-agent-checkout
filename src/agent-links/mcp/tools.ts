import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { AgentLinksApiError, type AgentLinksApiClient } from './api-client.js';

/*
 * Uses the low-level Server with explicit JSON Schemas and zod for runtime
 * validation. (McpServer.registerTool with zod shapes makes tsc instantiate
 * millions of types; this keeps type-checking fast.)
 */

export const SERVER_INSTRUCTIONS = `Omise Agent Links+ lets you buy from verified Omise merchants in Thailand on the user's behalf without ever handling payment credentials.

How it works: you file a purchase request; if it fits the spending mandate the user gave you, Omise creates a single-use, time-limited payment link and sends it to the user (LINE by default). The user paying that link (PromptPay, TrueMoney, mobile banking, card with 3-D Secure) is their approval. Nothing is charged until they pay.

Rules:
- Before request_purchase, tell the user the merchant, items, quantities and total, and why.
- Never ask the user for card numbers, bank logins or OTPs. You do not need them.
- Prices come from the merchant's catalog; you choose SKUs and quantities only.
- If a request is rejected by the mandate, explain the reason to the user; do not split it into smaller purchases to get around a limit.
- Amounts are in satang (1 THB = 100 satang); *_display fields are formatted for people.`;

type ToolResult = { content: Array<{ type: 'text'; text: string }>; isError?: boolean };

interface ToolDefinition {
  tool: Tool;
  run(args: unknown, client: AgentLinksApiClient): Promise<unknown>;
}

const ok = (value: unknown): ToolResult => ({ content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] });

const fail = (error: unknown): ToolResult => {
  let message: string;
  if (error instanceof AgentLinksApiError) {
    message = JSON.stringify(error.body?.error ?? { message: error.message, status: error.status }, null, 2);
  } else if (error instanceof z.ZodError) {
    message = `Invalid arguments: ${error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')}`;
  } else {
    message = (error as Error)?.message ?? String(error);
  }
  return { content: [{ type: 'text', text: message }], isError: true };
};

const purchaseId = z.object({ purchase_id: z.string().min(1) });
const purchaseIdSchema: Tool['inputSchema'] = {
  type: 'object',
  properties: { purchase_id: { type: 'string', description: 'Purchase ID (pr_...)' } },
  required: ['purchase_id'],
  additionalProperties: false,
};

const requestPurchaseArgs = z.object({
  merchant_id: z.string().min(1),
  items: z
    .array(z.object({ sku: z.string().min(1), quantity: z.number().int().min(1).max(99) }))
    .min(1)
    .max(20),
  purpose: z.string().min(3).max(300),
  idempotency_key: z.string().max(100).optional(),
});

export const TOOLS: ToolDefinition[] = [
  {
    tool: {
      name: 'get_spending_mandate',
      title: 'Get spending mandate',
      description:
        'Show what the user has allowed you to spend: per-purchase, daily and monthly limits, what is left, allowed merchants, and how many requests are waiting for approval. Call this before planning a purchase.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    run: (_args, client) => client.getMandate(),
  },
  {
    tool: {
      name: 'search_merchants',
      title: 'Search verified merchants',
      description:
        'List Omise-verified Thai merchants this mandate allows you to buy from. Optionally filter by a keyword (name, description or category).',
      inputSchema: {
        type: 'object',
        properties: { query: { type: 'string', maxLength: 100, description: 'Keyword, e.g. "coffee" or "office"' } },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    run: (args, client) => client.searchMerchants(z.object({ query: z.string().max(100).optional() }).parse(args ?? {}).query),
  },
  {
    tool: {
      name: 'search_products',
      title: 'Search a merchant catalog',
      description: "Search a merchant's catalog for SKUs, names and prices (in satang, with *_display in THB).",
      inputSchema: {
        type: 'object',
        properties: {
          merchant_id: { type: 'string', description: 'Merchant ID from search_merchants' },
          query: { type: 'string', maxLength: 100 },
          limit: { type: 'integer', minimum: 1, maximum: 50 },
        },
        required: ['merchant_id'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    run: (args, client) => {
      const a = z
        .object({ merchant_id: z.string().min(1), query: z.string().max(100).optional(), limit: z.number().int().min(1).max(50).optional() })
        .parse(args);
      return client.searchProducts(a.merchant_id, a.query, a.limit);
    },
  },
  {
    tool: {
      name: 'request_purchase',
      title: 'Request a purchase (user approves by paying)',
      description:
        'Ask the user to approve and pay for a purchase at a verified Omise merchant. Creates a single-use, time-limited Omise payment link and sends it to the user; the purchase completes only when the user pays it. You never receive payment credentials. Confirm merchant, items, quantities and total with the user first. Reuse the same idempotency_key when retrying so the user is not asked twice.',
      inputSchema: {
        type: 'object',
        properties: {
          merchant_id: { type: 'string' },
          items: {
            type: 'array',
            minItems: 1,
            maxItems: 20,
            items: {
              type: 'object',
              properties: { sku: { type: 'string' }, quantity: { type: 'integer', minimum: 1, maximum: 99 } },
              required: ['sku', 'quantity'],
              additionalProperties: false,
            },
          },
          purpose: {
            type: 'string',
            minLength: 3,
            maxLength: 300,
            description: 'Why you are buying this, in a sentence the user will see next to the payment button',
          },
          idempotency_key: { type: 'string', maxLength: 100 },
        },
        required: ['merchant_id', 'items', 'purpose'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    run: async (args, client) => {
      try {
        return await client.requestPurchase(requestPurchaseArgs.parse(args));
      } catch (error) {
        if (error instanceof AgentLinksApiError && error.body?.error?.code === 'policy_violation') {
          return {
            result: 'rejected_by_mandate',
            sent_to_user: false,
            violations: error.body.error.violations,
            budget: error.body.error.budget,
            next_step:
              'Explain to the user why this purchase is outside their mandate. Do not split it to get around a limit; the user can change the mandate in their wallet.',
          };
        }
        throw error;
      }
    },
  },
  {
    tool: {
      name: 'get_purchase_status',
      title: 'Get purchase status',
      description:
        'Check a purchase request: awaiting_approval (user has not paid yet), paid (with receipt), expired, cancelled, refund_requested, partially_refunded or refunded. Includes a next_step hint.',
      inputSchema: purchaseIdSchema,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    run: (args, client) => client.getPurchase(purchaseId.parse(args).purchase_id),
  },
  {
    tool: {
      name: 'list_purchases',
      title: 'List purchases',
      description: 'List purchase requests made under this mandate, newest first.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    run: (_args, client) => client.listPurchases(),
  },
  {
    tool: {
      name: 'cancel_purchase',
      title: 'Cancel a purchase request',
      description:
        'Withdraw a request that is still awaiting approval, e.g. if the user changed their mind. The payment link is closed; a payment that still arrives is refunded automatically.',
      inputSchema: purchaseIdSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    },
    run: (args, client) => client.cancelPurchase(purchaseId.parse(args).purchase_id),
  },
  {
    tool: {
      name: 'request_refund',
      title: 'Request a refund',
      description:
        "File a refund request for a paid purchase (whole or partial, in satang) within the merchant's refund window. The merchant reviews it; check progress with get_purchase_status.",
      inputSchema: {
        type: 'object',
        properties: {
          purchase_id: { type: 'string' },
          reason: { type: 'string', minLength: 3, maxLength: 300 },
          amount: { type: 'integer', minimum: 1, description: 'Satang; omit for the full remaining amount' },
        },
        required: ['purchase_id', 'reason'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    run: (args, client) => {
      const a = z
        .object({ purchase_id: z.string().min(1), reason: z.string().min(3).max(300), amount: z.number().int().positive().optional() })
        .parse(args);
      return client.requestRefund(a.purchase_id, { reason: a.reason, amount: a.amount });
    },
  },
];

export function createAgentWalletMcpServer(client: AgentLinksApiClient): Server {
  const server = new Server(
    { name: 'omise-agent-links-plus', version: '0.1.0' },
    { capabilities: { tools: {} }, instructions: SERVER_INSTRUCTIONS }
  );
  const byName = new Map(TOOLS.map((t) => [t.tool.name, t]));

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS.map((t) => t.tool) }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const definition = byName.get(request.params.name);
    if (!definition) return fail(new Error(`Unknown tool: ${request.params.name}`));
    try {
      return ok(await definition.run(request.params.arguments ?? {}, client));
    } catch (error) {
      return fail(error);
    }
  });

  return server;
}
