import assert from "node:assert/strict";
import { test } from "node:test";

import type {
  ExtensionContext,
  ExtensionUIContext,
} from "@earendil-works/pi-coding-agent";

import {
  runAutoSyncSafely,
  startAutoSyncInBackground,
} from "../src/commands/auto-sync.js";
import { ACTIVITY_STATUS_KEY, STATUS_KEY } from "../src/domain/constants.js";

const STALE_ERROR =
  "This extension ctx is stale after session replacement or reload. Do not use a captured pi or command ctx after ctx.newSession(), ctx.fork(), ctx.switchSession(), or ctx.reload().";

type RecordedCall =
  | {
      readonly type: "setStatus";
      readonly key: string;
      readonly value: string | undefined;
    }
  | {
      readonly type: "notify";
      readonly message: string;
      readonly level: string | undefined;
    };

function createHealthyContext(): {
  readonly ctx: ExtensionContext;
  readonly calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const ui = {
    setStatus: (key: string, value: string | undefined): void => {
      calls.push({ type: "setStatus", key, value });
    },
    notify: (message: string, level?: string): void => {
      calls.push({ type: "notify", message, level });
    },
  } as unknown as ExtensionUIContext;

  return {
    ctx: { ui } as ExtensionContext,
    calls,
  };
}

function createStaleUiMethodsContext(): ExtensionContext {
  const throwStale = (): never => {
    throw new Error(STALE_ERROR);
  };

  const ui = {
    setStatus: throwStale,
    notify: throwStale,
  } as unknown as ExtensionUIContext;

  return { ui } as ExtensionContext;
}

function createStaleGetterContext(): ExtensionContext {
  return {
    get ui(): ExtensionUIContext {
      throw new Error(STALE_ERROR);
    },
  } as ExtensionContext;
}

function flushMacrotask(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 25);
  });
}

await test("runAutoSyncSafely skips UI calls when ctx ui methods throw stale error", async (): Promise<void> => {
  const ctx = createStaleUiMethodsContext();

  await assert.doesNotReject(async () => {
    await runAutoSyncSafely(ctx, async () => {
      await Promise.resolve();

      throw new Error("git fetch failed");
    });
  });
});

await test("runAutoSyncSafely skips UI calls when ctx getter throws stale error", async (): Promise<void> => {
  const ctx = createStaleGetterContext();

  await assert.doesNotReject(async () => {
    await runAutoSyncSafely(ctx, async () => {
      await Promise.resolve();

      throw new Error(STALE_ERROR);
    });
  });
});

await test("startAutoSyncInBackground produces no unhandled rejection with a stale ctx", async (): Promise<void> => {
  const ctx = createStaleUiMethodsContext();
  const unhandled: unknown[] = [];

  const onUnhandled = (reason: unknown): void => {
    unhandled.push(reason);
  };

  process.on("unhandledRejection", onUnhandled);

  try {
    startAutoSyncInBackground(ctx, async () => {
      await Promise.resolve();

      throw new Error("git fetch failed");
    });
    await flushMacrotask();
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }

  assert.deepEqual(unhandled, []);
});

await test("runAutoSyncSafely clears status and notifies warning on a healthy ctx", async (): Promise<void> => {
  const { ctx, calls } = createHealthyContext();

  await runAutoSyncSafely(ctx, async () => {
    await Promise.resolve();

    throw new Error("remote unreachable");
  });

  assert.deepEqual(calls, [
    { type: "setStatus", key: ACTIVITY_STATUS_KEY, value: undefined },
    { type: "setStatus", key: STATUS_KEY, value: undefined },
    {
      type: "notify",
      message: "pi-sync auto sync skipped: remote unreachable",
      level: "warning",
    },
  ]);
});
