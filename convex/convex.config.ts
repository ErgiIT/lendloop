import { defineApp } from "convex/server";
import { v } from "convex/values";

// Typed environment variables, read via `env` from "./_generated/server".
// Set them with `npx convex env set NAME value` (never committed).
//
// Optional on purpose: the app still deploys and works without automation
// configured; a missing value just records a "failed" automation event.
const app = defineApp({
  env: {
    // Full n8n webhook URL, e.g. https://<tunnel>.trycloudflare.com/webhook/lendloop-loan-event
    N8N_WEBHOOK_URL: v.optional(v.string()),
    // Shared HMAC secret. Same value as LENDLOOP_WEBHOOK_SECRET in n8n/.env.
    LENDLOOP_WEBHOOK_SECRET: v.optional(v.string()),
  },
});

export default app;
