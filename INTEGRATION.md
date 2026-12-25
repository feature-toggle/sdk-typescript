# TypeScript cookbook

Recipes for `@feature-toggle-dev/sdk-typescript` and `@feature-toggle-dev/sdk-typescript/server`. Using React? See [`@feature-toggle-dev/sdk-react`](https://www.npmjs.com/package/@feature-toggle-dev/sdk-react) and its [Cookbook](https://github.com/feature-toggle/sdk-react/blob/main/INTEGRATION.md).

Install and API surface: [README](./README.md). Platform rules (keys, authz, sanitization): [Security](https://featuretoggle.com/docs/security). Transport and refresh cost: [Caching and syncs](https://featuretoggle.com/docs/caching).

## Which entry

| Your runtime | Import |
|--------------|--------|
| Browser SPA (no framework) | `@feature-toggle-dev/sdk-typescript` |
| Node server / SSR loader / API route | `@feature-toggle-dev/sdk-typescript/server` |
| React UI | [`@feature-toggle-dev/sdk-react`](https://www.npmjs.com/package/@feature-toggle-dev/sdk-react) (peers this package) |
| SSR + hydrated React | Server entry in loader **and** React adapter in client tree |

---

## Client patterns (browser)

### SPA singleton (imperative)

One instance at app bootstrap; call methods anywhere. Use a non-production key in the browser ([Security](https://featuretoggle.com/docs/security)).

```typescript
import { FeatureToggle } from "@feature-toggle-dev/sdk-typescript";

const ft = new FeatureToggle({
  apiKey: import.meta.env.VITE_FT_API_KEY!,
});

await ft.init();

if (ft.isEnabled("new-checkout")) {
  // ...
}

const theme = ft.getValue<string>("theme-variant");
const features = ft.getFeatures({ type: "boolean" });

ft.close();
```

### Subscribe without a framework

```typescript
const ft = new FeatureToggle({ apiKey });
await ft.init();

ft.subscribe(() => {
  renderUI(ft.isEnabled("new-checkout"));
});
```

### Seeded cache (SSR handoff to client)

Pre-populate when the server already fetched features. Pairs with [SSR split](#ssr-split-server-loader--client-ui). Do not seed flags that must stay server-only ([Security](https://featuretoggle.com/docs/security)).

```typescript
const ft = new FeatureToggle({
  apiKey,
  initialFeatures: loaderFeatures,
  initialEtag: loaderEtag,
});

await ft.init(); // opens stream; may 304 on first fetch
```

### Manual lifecycle

```typescript
const ft = new FeatureToggle({ apiKey, stream: "off" });
// ... later
await ft.init();
// ... on unload
ft.close();
```

`stream` values, poll behavior and how often streams reconnect: [Caching and syncs](https://featuretoggle.com/docs/caching). Each stream open or reconnect uses one sync; use `stream: "off"` to use fewer, since unchanged polls return `304` and don't count.

If the API answers `429`, the SDK logs the API's reason once (`FeatureToggle: live updates paused: <reason>`), then waits for `Retry-After` (plus up to 10% at random, at most an hour) before reconnecting, never faster than its usual backoff. It warns again only after the stream has reconnected. Today the reason is a plan without live updates; features still refresh on load and when the tab regains focus. After an upgrade, it tries again within the hour.

If the API answers `401` (an invalid or revoked key), from a feature read or the live stream, the SDK clears its cached features, notifies subscribers, logs `FeatureToggle: API key unauthorized; cache cleared`, and stops: the stream doesn't reconnect.

Reconnects wait a random part of a backoff that doubles from 1 s to 30 s (between half and all of it), so many clients dropped at once don't all come back at the same moment. If the live connection keeps closing within about a minute (often a proxy, a `fetch` timeout or a flaky network), reconnects back off to save syncs and the SDK logs one warning saying so.

---

## Server patterns (Node)

### Module singleton (default)

One instance per process. **Await `refresh()`** before reads under concurrent requests, or use a [per-request instance](#per-request-server-instance).

```typescript
import { FeatureToggleServer } from "@feature-toggle-dev/sdk-typescript/server";

let ft: FeatureToggleServer | null = null;

export async function getServerFt() {
  if (!ft) {
    ft = new FeatureToggleServer({ apiKey: process.env.FT_API_KEY! });
    await ft.init();
  }
  return ft;
}

const ft = await getServerFt();
await ft.refresh();
if (ft.isEnabled("beta")) {
  /* branch */
}
```

### Per-request server instance

One bulk fetch per request. Strict isolation; higher origin load.

```typescript
export async function handleRequest() {
  const ft = new FeatureToggleServer({ apiKey: process.env.FT_API_KEY! });
  await ft.init();
  return ft.isEnabled("feature-x");
}
```

### API route / middleware gate

Authorize protected routes with your own session and permission checks. A server-side feature flag controls availability, not who may access the route; client `isEnabled()` is UX only ([Security](https://featuretoggle.com/docs/security)).

```typescript
// authorizeRequest is your app's own identity and permission check.
if (!(await authorizeRequest(request))) {
  return new Response("Forbidden", { status: 403 });
}

const ft = await getServerFt();
await ft.refresh();
if (!ft.isEnabled("api-v2")) {
  return new Response("Not found", { status: 404 });
}
```

### TTL refresh (singleton variant)

Refresh only when cache age exceeds your TTL.

```typescript
let lastRefreshAt = 0;
const TTL_MS = 30_000;

const ft = await getServerFt();
if (Date.now() - lastRefreshAt > TTL_MS) {
  await ft.refresh();
  lastRefreshAt = Date.now();
}
```

---

## SSR split (server loader + client UI)

Full-stack apps combine **server core** and a **client adapter** — there is no server provider package.

| Step | Entry | Role |
|------|-------|------|
| Loader / middleware | `@feature-toggle-dev/sdk-typescript/server` | Redirects, SSR branches, seed data |
| Client layout | `@feature-toggle-dev/sdk-typescript` or `@feature-toggle-dev/sdk-react` | Live updates in the browser |
| Optional seed | `initialFeatures` on client or React provider | Match SSR without loading flash |

```
Route loader          FeatureToggleServer
      │                      │
      ├──── refresh() ───────┤
      │                      │
      ▼                      ▼
  SSR HTML / loader data ──► FeatureToggle or FeatureToggleProvider
```

Server reads stay imperative in loaders and route handlers. The client handles hydration and subscriptions.

For React apps, use [`@feature-toggle-dev/sdk-react`](https://www.npmjs.com/package/@feature-toggle-dev/sdk-react) on the client — see its [SSR seed pattern](https://github.com/feature-toggle/sdk-react/blob/main/INTEGRATION.md#ssr-seed-no-flash).

---

## React adapter

Prefer [`@feature-toggle-dev/sdk-react`](https://www.npmjs.com/package/@feature-toggle-dev/sdk-react) for `FeatureToggleProvider`, `useFeature`, and `useFeatureToggle`. Recipes: [React cookbook](https://github.com/feature-toggle/sdk-react/blob/main/INTEGRATION.md).
