#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

// --- Stripe API helper ---

const STRIPE_BASE = "https://api.stripe.com/v1";

async function stripeRequest(
  method: string,
  path: string,
  params?: Record<string, unknown>
): Promise<unknown> {
  const apiKey = process.env.STRIPE_API_KEY;
  if (!apiKey) {
    throw new Error("STRIPE_API_KEY environment variable is required");
  }

  const url = new URL(`${STRIPE_BASE}${path}`);
  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    "Stripe-Version": "2024-12-18.acacia",
  };

  let body: string | undefined;
  if (params && (method === "POST" || method === "DELETE")) {
    body = new URLSearchParams(params as Record<string, string>).toString();
    headers["Content-Type"] = "application/x-www-form-urlencoded";
  } else if (params && method === "GET") {
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    }
  }

  const resp = await fetch(url.toString(), { method, headers, body });
  const data = (await resp.json()) as Record<string, unknown>;
  if (data.error) {
    throw new Error(`Stripe API error: ${(data.error as Record<string, unknown>).message}`);
  }
  return data;
}

function jsonResult(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
}

// --- MCP Server ---

const server = new McpServer({
  name: "stripe-mcp-server",
  version: "1.0.0",
});

// Helper to register tools with correct typing
function reg(
  name: string,
  description: string,
  inputSchema: Record<string, z.ZodType> | undefined,
  handler: (args: Record<string, unknown>) => Promise<ReturnType<typeof jsonResult>>
) {
  const config: { description: string; inputSchema?: Record<string, z.ZodType> } = { description };
  if (inputSchema) config.inputSchema = inputSchema;
  server.registerTool(name, config as any, handler as any);
}

// ===== BALANCE =====

reg("get_balance", "Retrieve the current Stripe account balance (available and pending)", undefined, async () => jsonResult(await stripeRequest("GET", "/balance")));

// ===== CUSTOMERS =====

reg("list_customers", "List Stripe customers with optional filters", {
  email: z.string().optional().describe("Filter by email address"),
  limit: z.number().optional().describe("Max results (1-100, default 10)"),
  starting_after: z.string().optional().describe("Cursor for pagination (customer ID)"),
}, async (args) => {
  const params: Record<string, unknown> = {};
  if (args.email) params.email = args.email;
  if (args.limit) params.limit = Math.min(args.limit as number, 100);
  if (args.starting_after) params.starting_after = args.starting_after;
  return jsonResult(await stripeRequest("GET", "/customers", params));
});

reg("create_customer", "Create a new Stripe customer", {
  email: z.string().describe("Customer email address"),
  name: z.string().optional().describe("Customer name"),
  description: z.string().optional().describe("Internal description"),
  metadata: z.string().optional().describe("JSON-encoded key-value metadata"),
}, async (args) => {
  const params: Record<string, unknown> = { email: args.email };
  if (args.name) params.name = args.name;
  if (args.description) params.description = args.description;
  if (args.metadata) {
    const meta = JSON.parse(args.metadata as string);
    for (const [k, v] of Object.entries(meta)) {
      params[`metadata[${k}]`] = v;
    }
  }
  return jsonResult(await stripeRequest("POST", "/customers", params));
});

reg("retrieve_customer", "Retrieve a Stripe customer by ID", {
  customer_id: z.string().describe("The customer ID (cus_...)"),
}, async (args) => jsonResult(await stripeRequest("GET", `/customers/${args.customer_id}`)));

reg("update_customer", "Update an existing Stripe customer", {
  customer_id: z.string().describe("The customer ID (cus_...)"),
  email: z.string().optional().describe("New email address"),
  name: z.string().optional().describe("New name"),
  description: z.string().optional().describe("New description"),
  metadata: z.string().optional().describe("JSON-encoded key-value metadata (replaces existing)"),
}, async (args) => {
  const params: Record<string, unknown> = {};
  if (args.email) params.email = args.email;
  if (args.name) params.name = args.name;
  if (args.description) params.description = args.description;
  if (args.metadata) {
    const meta = JSON.parse(args.metadata as string);
    for (const [k, v] of Object.entries(meta)) {
      params[`metadata[${k}]`] = v;
    }
  }
  return jsonResult(await stripeRequest("POST", `/customers/${args.customer_id}`, params));
});

// ===== CHARGES =====

reg("list_charges", "List Stripe charges with optional filters", {
  customer: z.string().optional().describe("Filter by customer ID"),
  limit: z.number().optional().describe("Max results (1-100, default 10)"),
  starting_after: z.string().optional().describe("Cursor for pagination (charge ID)"),
  created_gte: z.number().optional().describe("Filter charges created after (Unix timestamp)"),
  created_lte: z.number().optional().describe("Filter charges created before (Unix timestamp)"),
}, async (args) => {
  const params: Record<string, unknown> = {};
  if (args.customer) params.customer = args.customer;
  if (args.limit) params.limit = Math.min(args.limit as number, 100);
  if (args.starting_after) params.starting_after = args.starting_after;
  if (args.created_gte || args.created_lte) {
    const created: Record<string, number> = {};
    if (args.created_gte) created.gte = args.created_gte as number;
    if (args.created_lte) created.lte = args.created_lte as number;
    params.created = created;
  }
  return jsonResult(await stripeRequest("GET", "/charges", params));
});

reg("retrieve_charge", "Retrieve a specific charge by ID", {
  charge_id: z.string().describe("The charge ID (ch_...)"),
}, async (args) => jsonResult(await stripeRequest("GET", `/charges/${args.charge_id}`)));

// ===== PAYMENT INTENTS =====

reg("create_payment_intent", "Create a PaymentIntent to collect a payment", {
  amount: z.number().describe("Amount in smallest currency unit (e.g., cents for USD)"),
  currency: z.string().describe("Three-letter ISO currency code (e.g., usd, eur)"),
  customer: z.string().optional().describe("Customer ID to associate"),
  description: z.string().optional().describe("Payment description"),
  metadata: z.string().optional().describe("JSON-encoded key-value metadata"),
  automatic_payment_methods: z.boolean().optional().describe("Enable automatic payment methods (default true)"),
}, async (args) => {
  const params: Record<string, unknown> = {
    amount: args.amount,
    currency: (args.currency as string).toLowerCase(),
  };
  if (args.customer) params.customer = args.customer;
  if (args.description) params.description = args.description;
  if (args.metadata) {
    const meta = JSON.parse(args.metadata as string);
    for (const [k, v] of Object.entries(meta)) {
      params[`metadata[${k}]`] = v;
    }
  }
  if (args.automatic_payment_methods !== false) {
    params.automatic_payment_methods = { enabled: true };
  }
  return jsonResult(await stripeRequest("POST", "/payment_intents", params));
});

reg("list_payment_intents", "List PaymentIntents with optional filters", {
  customer: z.string().optional().describe("Filter by customer ID"),
  limit: z.number().optional().describe("Max results (1-100, default 10)"),
  starting_after: z.string().optional().describe("Cursor for pagination"),
}, async (args) => {
  const params: Record<string, unknown> = {};
  if (args.customer) params.customer = args.customer;
  if (args.limit) params.limit = Math.min(args.limit as number, 100);
  if (args.starting_after) params.starting_after = args.starting_after;
  return jsonResult(await stripeRequest("GET", "/payment_intents", params));
});

// ===== PRODUCTS =====

reg("list_products", "List Stripe products", {
  limit: z.number().optional().describe("Max results (1-100, default 10)"),
  starting_after: z.string().optional().describe("Cursor for pagination"),
  active: z.boolean().optional().describe("Filter by active status"),
}, async (args) => {
  const params: Record<string, unknown> = {};
  if (args.limit) params.limit = Math.min(args.limit as number, 100);
  if (args.starting_after) params.starting_after = args.starting_after;
  if (args.active !== undefined) params.active = args.active;
  return jsonResult(await stripeRequest("GET", "/products", params));
});

reg("create_product", "Create a new Stripe product", {
  name: z.string().describe("Product name"),
  description: z.string().optional().describe("Product description"),
  metadata: z.string().optional().describe("JSON-encoded key-value metadata"),
  active: z.boolean().optional().describe("Whether the product is active (default true)"),
}, async (args) => {
  const params: Record<string, unknown> = { name: args.name };
  if (args.description) params.description = args.description;
  if (args.active !== undefined) params.active = args.active;
  if (args.metadata) {
    const meta = JSON.parse(args.metadata as string);
    for (const [k, v] of Object.entries(meta)) {
      params[`metadata[${k}]`] = v;
    }
  }
  return jsonResult(await stripeRequest("POST", "/products", params));
});

// ===== PRICES =====

reg("list_prices", "List Stripe prices", {
  product: z.string().optional().describe("Filter by product ID"),
  limit: z.number().optional().describe("Max results (1-100, default 10)"),
  starting_after: z.string().optional().describe("Cursor for pagination"),
  active: z.boolean().optional().describe("Filter by active status"),
}, async (args) => {
  const params: Record<string, unknown> = {};
  if (args.product) params.product = args.product;
  if (args.limit) params.limit = Math.min(args.limit as number, 100);
  if (args.starting_after) params.starting_after = args.starting_after;
  if (args.active !== undefined) params.active = args.active;
  return jsonResult(await stripeRequest("GET", "/prices", params));
});

reg("create_price", "Create a new price for a product", {
  product: z.string().describe("Product ID to attach this price to"),
  unit_amount: z.number().describe("Price in smallest currency unit (e.g., cents)"),
  currency: z.string().describe("Three-letter ISO currency code"),
  recurring_interval: z.enum(["day", "week", "month", "year"]).optional().describe("Set for recurring prices"),
  metadata: z.string().optional().describe("JSON-encoded key-value metadata"),
}, async (args) => {
  const params: Record<string, unknown> = {
    product: args.product,
    unit_amount: args.unit_amount,
    currency: (args.currency as string).toLowerCase(),
  };
  if (args.recurring_interval) {
    params.recurring = { interval: args.recurring_interval };
  }
  if (args.metadata) {
    const meta = JSON.parse(args.metadata as string);
    for (const [k, v] of Object.entries(meta)) {
      params[`metadata[${k}]`] = v;
    }
  }
  return jsonResult(await stripeRequest("POST", "/prices", params));
});

// ===== SUBSCRIPTIONS =====

reg("list_subscriptions", "List Stripe subscriptions", {
  customer: z.string().optional().describe("Filter by customer ID"),
  status: z.enum(["active", "canceled", "incomplete", "incomplete_expired", "past_due", "trialing", "unpaid"]).optional().describe("Filter by status"),
  limit: z.number().optional().describe("Max results (1-100, default 10)"),
  starting_after: z.string().optional().describe("Cursor for pagination"),
}, async (args) => {
  const params: Record<string, unknown> = {};
  if (args.customer) params.customer = args.customer;
  if (args.status) params.status = args.status;
  if (args.limit) params.limit = Math.min(args.limit as number, 100);
  if (args.starting_after) params.starting_after = args.starting_after;
  return jsonResult(await stripeRequest("GET", "/subscriptions", params));
});

reg("create_subscription", "Create a subscription for a customer", {
  customer: z.string().describe("Customer ID"),
  price: z.string().describe("Price ID to subscribe to"),
  trial_period_days: z.number().optional().describe("Number of trial days"),
  metadata: z.string().optional().describe("JSON-encoded key-value metadata"),
}, async (args) => {
  const params: Record<string, unknown> = {
    customer: args.customer,
    items: [{ price: args.price }],
  };
  if (args.trial_period_days) params.trial_period_days = args.trial_period_days;
  if (args.metadata) {
    const meta = JSON.parse(args.metadata as string);
    for (const [k, v] of Object.entries(meta)) {
      params[`metadata[${k}]`] = v;
    }
  }
  return jsonResult(await stripeRequest("POST", "/subscriptions", params));
});

reg("cancel_subscription", "Cancel a subscription", {
  subscription_id: z.string().describe("Subscription ID (sub_...)"),
  at_period_end: z.boolean().optional().describe("Cancel at period end instead of immediately (default false)"),
}, async (args) => {
  const params: Record<string, unknown> = {};
  if (args.at_period_end) params.cancel_at_period_end = true;
  return jsonResult(await stripeRequest("DELETE", `/subscriptions/${args.subscription_id}`, params));
});

// ===== INVOICES =====

reg("list_invoices", "List Stripe invoices", {
  customer: z.string().optional().describe("Filter by customer ID"),
  status: z.enum(["draft", "open", "paid", "uncollectible", "void"]).optional().describe("Filter by status"),
  limit: z.number().optional().describe("Max results (1-100, default 10)"),
  starting_after: z.string().optional().describe("Cursor for pagination"),
}, async (args) => {
  const params: Record<string, unknown> = {};
  if (args.customer) params.customer = args.customer;
  if (args.status) params.status = args.status;
  if (args.limit) params.limit = Math.min(args.limit as number, 100);
  if (args.starting_after) params.starting_after = args.starting_after;
  return jsonResult(await stripeRequest("GET", "/invoices", params));
});

// ===== REFUNDS =====

reg("create_refund", "Refund a charge (full or partial)", {
  charge: z.string().describe("Charge ID to refund (ch_...)"),
  amount: z.number().optional().describe("Amount to refund in cents (omit for full refund)"),
  reason: z.enum(["duplicate", "fraudulent", "requested_by_customer"]).optional().describe("Reason for refund"),
}, async (args) => {
  const params: Record<string, unknown> = { charge: args.charge };
  if (args.amount) params.amount = args.amount;
  if (args.reason) params.reason = args.reason;
  return jsonResult(await stripeRequest("POST", "/refunds", params));
});

// ===== TRANSFERS =====

reg("list_transfers", "List Stripe transfers (for Connect platforms)", {
  destination: z.string().optional().describe("Filter by connected account ID"),
  limit: z.number().optional().describe("Max results (1-100, default 10)"),
  starting_after: z.string().optional().describe("Cursor for pagination"),
}, async (args) => {
  const params: Record<string, unknown> = {};
  if (args.destination) params.destination = args.destination;
  if (args.limit) params.limit = Math.min(args.limit as number, 100);
  if (args.starting_after) params.starting_after = args.starting_after;
  return jsonResult(await stripeRequest("GET", "/transfers", params));
});

// ===== WEBHOOK ENDPOINTS =====

reg("list_webhook_endpoints", "List configured webhook endpoints", {
  limit: z.number().optional().describe("Max results (1-100, default 10)"),
}, async (args) => {
  const params: Record<string, unknown> = {};
  if (args.limit) params.limit = Math.min(args.limit as number, 100);
  return jsonResult(await stripeRequest("GET", "/webhook_endpoints", params));
});

reg("create_webhook_endpoint", "Create a webhook endpoint to receive Stripe events", {
  url: z.string().describe("HTTPS URL to receive webhook events"),
  enabled_events: z.string().describe("JSON array of event types (e.g., '[\"payment_intent.succeeded\"]')"),
}, async (args) => {
  const params: Record<string, unknown> = { url: args.url };
  const events = JSON.parse(args.enabled_events as string) as string[];
  events.forEach((event, i) => {
    params[`enabled_events[${i}]`] = event;
  });
  return jsonResult(await stripeRequest("POST", "/webhook_endpoints", params));
});

// ===== START SERVER =====

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Stripe MCP server running on stdio");
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
