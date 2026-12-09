import { afterEach, describe, expect, mock, test } from "bun:test";
import { FeatureToggle } from "../src/index.js";
import {
  createMockFetch,
  createVisibility,
  feature,
  jsonResponse,
} from "./helpers.js";

function sseResponse(events: string): Response {
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(events));
      controller.close();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

describe("FeatureToggle stream", () => {
  afterEach(() => {
    mock.restore();
  });

  test("default fetch opens stream without illegal invocation", async () => {
    const rawFetch = globalThis.fetch;
    let streamCalls = 0;
    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/v1/features/stream")) {
        streamCalls += 1;
        return Promise.resolve(sseResponse(""));
      }
      return Promise.resolve(
        jsonResponse(
          { features: [feature({ key: "alpha" })] },
          { headers: { ETag: '"1"' } },
        ),
      );
    }) as typeof fetch;

    try {
      const ft = new FeatureToggle({
        apiKey: "ft_test_key",
        stream: "auto",
      });

      await ft.init();
      await new Promise((resolve) => setTimeout(resolve, 30));

      expect(streamCalls).toBeGreaterThanOrEqual(1);
      ft.close();
    } finally {
      globalThis.fetch = rawFetch;
    }
  });

  test("stream auto refreshes on features-changed", async () => {
    let featureCalls = 0;
    let refreshHeaders: Headers | null = null;
    let refreshUrl = "";
    const fetchFn = createMockFetch((input, init) => {
      const url = String(input);
      if (url.endsWith("/v1/features/stream")) {
        return sseResponse(
          'event: features-changed\ndata: {"featuresVersion":2}\n\n',
        );
      }

      featureCalls += 1;
      if (featureCalls === 1) {
        return jsonResponse(
          { features: [feature({ key: "alpha" })] },
          { headers: { ETag: '"1"' } },
        );
      }

      refreshUrl = url;
      refreshHeaders = new Headers(init?.headers);
      return jsonResponse(
        { features: [feature({ key: "beta" })] },
        { headers: { ETag: '"2"' } },
      );
    });

    const ft = new FeatureToggle({
      apiKey: "ft_test_key",
      fetch: fetchFn,
      stream: "auto",
    });

    await ft.init();
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(ft.isEnabled("beta")).toBe(true);
    expect(refreshHeaders?.get("If-None-Match")).toBeNull();
    expect(refreshUrl).toContain("_v=2");
    ft.close();
  });

  test("stream refetches when event version equals cached etag", async () => {
    let featureCalls = 0;
    const fetchFn = createMockFetch((input) => {
      const url = String(input);
      if (url.endsWith("/v1/features/stream")) {
        return sseResponse(
          'event: features-changed\ndata: {"featuresVersion":2}\n\n',
        );
      }

      featureCalls += 1;
      if (featureCalls === 1) {
        return jsonResponse(
          { features: [feature({ key: "alpha", value: "old" })] },
          { headers: { ETag: '"2"' } },
        );
      }

      return jsonResponse(
        { features: [feature({ key: "alpha", value: "new" })] },
        { headers: { ETag: '"2"' } },
      );
    });

    const ft = new FeatureToggle({
      apiKey: "ft_test_key",
      fetch: fetchFn,
      stream: "auto",
    });

    await ft.init();
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(featureCalls).toBe(2);
    expect(ft.getValue("alpha")).toBe("new");
    ft.close();
  });

  test("stream connected event catches up stale cache after reconnect", async () => {
    let featureCalls = 0;
    const fetchFn = createMockFetch((input) => {
      const url = String(input);
      if (url.endsWith("/v1/features/stream")) {
        return sseResponse('event: connected\ndata: {"featuresVersion":2}\n\n');
      }

      featureCalls += 1;
      if (featureCalls === 1) {
        return jsonResponse(
          { features: [feature({ key: "alpha" })] },
          { headers: { ETag: '"1"' } },
        );
      }

      return jsonResponse(
        { features: [feature({ key: "beta" })] },
        { headers: { ETag: '"2"' } },
      );
    });

    const ft = new FeatureToggle({
      apiKey: "ft_test_key",
      fetch: fetchFn,
      stream: "auto",
    });

    await ft.init();
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(ft.isEnabled("beta")).toBe(true);
    ft.close();
  });

  test("stream notify fires subscribe without auto refresh", async () => {
    let featureCalls = 0;
    const fetchFn = createMockFetch((input) => {
      const url = String(input);
      if (url.endsWith("/v1/features/stream")) {
        return sseResponse(
          'event: features-changed\ndata: {"featuresVersion":2}\n\n',
        );
      }

      featureCalls += 1;
      return jsonResponse(
        { features: [feature({ key: "alpha" })] },
        { headers: { ETag: '"1"' } },
      );
    });

    const ft = new FeatureToggle({
      apiKey: "ft_test_key",
      fetch: fetchFn,
      stream: "notify",
    });

    let notifications = 0;
    ft.subscribe(() => {
      notifications += 1;
    });

    await ft.init();
    await new Promise((resolve) => setTimeout(resolve, 30));

    expect(notifications).toBeGreaterThanOrEqual(1);
    expect(featureCalls).toBe(1);
    expect(ft.isEnabled("alpha")).toBe(true);
    ft.close();
  });

  test("focus refetch when poll interval is zero", async () => {
    const visibility = createVisibility(false);
    let featureCalls = 0;
    const fetchFn = createMockFetch((input) => {
      const url = String(input);
      if (url.endsWith("/v1/features/stream")) {
        return sseResponse("");
      }

      featureCalls += 1;
      return jsonResponse(
        { features: [feature({ key: `k${featureCalls}` })] },
        {
          headers: {
            "X-FeatureToggle-Poll-Interval-Sec": "0",
            ETag: `"${featureCalls}"`,
          },
        },
      );
    });

    const ft = new FeatureToggle({
      apiKey: "ft_test_key",
      fetch: fetchFn,
      stream: "off",
      pollInterval: 0,
      visibility,
    });

    await ft.init();
    visibility.setHidden(true);
    visibility.setHidden(false);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(featureCalls).toBeGreaterThanOrEqual(2);
    ft.close();
  });
});

describe("FeatureToggle stream 401", () => {
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const realWarn = console.warn;

  afterEach(() => {
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
    console.warn = realWarn;
  });

  test("a reconnect refused with 401 stops the stream and clears features", async () => {
    // Fake clock: hold each reconnect so the test can fire it on demand.
    const timers: Array<() => void> = [];
    globalThis.setTimeout = ((fn: () => void) => {
      timers.push(fn);
      return timers.length as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout;
    globalThis.clearTimeout = (() => {}) as typeof clearTimeout;
    const warnings: string[] = [];
    console.warn = (...args: unknown[]) => {
      warnings.push(String(args[0]));
    };
    const flush = () => new Promise((resolve) => realSetTimeout(resolve, 0));

    let streamCalls = 0;
    const fetchFn = createMockFetch((input) => {
      if (String(input).endsWith("/v1/features/stream")) {
        streamCalls += 1;
        // The first stream is closed by the server once the key is revoked;
        // every reconnect after that is refused.
        return streamCalls === 1
          ? sseResponse('event: connected\ndata: {"featuresVersion":1}\n\n')
          : new Response('{"error":"Unauthorized"}', { status: 401 });
      }
      return jsonResponse(
        { features: [feature({ key: "alpha" })] },
        { headers: { ETag: '"1"' } },
      );
    });

    const ft = new FeatureToggle({
      apiKey: "ft_test_key",
      fetch: fetchFn,
      stream: "auto",
      visibility: null,
    });
    let notifications = 0;
    ft.subscribe(() => {
      notifications += 1;
    });

    await ft.init();
    await flush();
    expect(streamCalls).toBe(1);
    expect(ft.isEnabled("alpha")).toBe(true);
    const notificationsBefore = notifications;

    // Fire the reconnect: it gets the 401.
    timers.shift()?.();
    await flush();
    expect(streamCalls).toBe(2);

    expect(ft.isEnabled("alpha")).toBe(false);
    expect(ft.getFeatures()).toEqual([]);
    expect(notifications).toBe(notificationsBefore + 1);
    expect(warnings).toContain(
      "FeatureToggle: API key unauthorized; cache cleared",
    );

    // No further reconnects are scheduled.
    expect(timers).toHaveLength(0);

    // A fresh init() opens a new stream rather than staying shut; a 401 on
    // that first connect stops it the same way.
    await ft.init();
    await flush();
    expect(streamCalls).toBe(3);
    expect(timers).toHaveLength(0);
    expect(ft.getFeatures()).toEqual([]);
    ft.close();
  });
});
