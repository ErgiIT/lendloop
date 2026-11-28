import type { AuthConfig } from "convex/server";

// Tells Convex to trust JWTs issued by our Clerk instance.
// CLERK_JWT_ISSUER_DOMAIN is set as a Convex environment variable
// (e.g. https://your-app.clerk.accounts.dev), not in .env.local.
export default {
  providers: [
    {
      domain: process.env.CLERK_JWT_ISSUER_DOMAIN!,
      applicationID: "convex", // must match the "aud" of the Clerk "convex" JWT template
    },
  ],
} satisfies AuthConfig;
