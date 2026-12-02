import assert from "node:assert/strict";
import { test } from "node:test";

import type {
  ExtensionCommandContext,
  ExtensionUIContext,
} from "@earendil-works/pi-coding-agent";

import { guardReload } from "../src/commands/reload-guard.js";

const STALE =
  "This extension ctx is stale after session replacement or reload.";

type Fake = {
  readonly ctx: ExtensionCommandContext;
  readonly calls: string[];
};

/**
 * A context that mimics the host: every use throws once it is retired.
 * @param withReload
 */
function fakeContext(withReload = true): Fake {
  const calls: string[] = [];
  let active = true;

  const guard = (): void => {
    if (!active) {
      throw new Error(STALE);
    }
  };

  const ui = {
    notify: (message: string): void => {
      guard();
      calls.push(`notify:${message}`);
    },
    setStatus: (key: string, text: string | undefined): void => {
      guard();
      calls.push(`status:${key}=${text}`);
    },
    theme: {
      fg: (_style: string, text: string): string => {
        guard();

        return `[${text}]`;
      },
    },
  } as unknown as ExtensionUIContext;

  const retire = (): void => {
    active = false;
  };

  const ctx = {
    get ui(): ExtensionUIContext {
      guard();

      return ui;
    },
    get hasUI(): boolean {
      guard();

      return true;
    },
    get cwd(): string {
      guard();

      return "C:/project";
    },
    waitForIdle: (): Promise<void> => {
      guard();
      calls.push("waitForIdle");

      return Promise.resolve();
    },
    ...(withReload
      ? {
          reload: (): Promise<void> => {
            guard();
            calls.push("reload");
            retire();

            return Promise.resolve();
          },
        }
      : {}),
  } as unknown as ExtensionCommandContext;

  return { ctx, calls };
}

await test("forwards to the real context until reload", async (): Promise<void> => {
  const { ctx, calls } = fakeContext();
  const { ctx: safe } = guardReload(ctx);

  assert.equal(safe.hasUI, true);
  assert.equal(safe.cwd, "C:/project");
  safe.ui.notify("pulled 3 files");
  safe.ui.setStatus("pisync-activity", "pulling");
  assert.equal(safe.ui.theme.fg("muted", "PI-SYNC:"), "[PI-SYNC:]");
  await safe.waitForIdle();

  assert.deepEqual(calls, [
    "notify:pulled 3 files",
    "status:pisync-activity=pulling",
    "waitForIdle",
  ]);
});

await test("drops every use after reload instead of throwing", async (): Promise<void> => {
  const { ctx, calls } = fakeContext();
  const { ctx: safe, reloaded } = guardReload(ctx);

  assert.equal(reloaded(), false);
  await safe.reload();
  assert.equal(reloaded(), true);
  assert.ok(calls.includes("reload"));

  // The host would throw on each of these.
  assert.throws(() => ctx.ui, /stale after session replacement/);

  const before = calls.length;

  safe.ui.setStatus("pisync-activity", undefined);
  safe.ui.notify("Encrypted secrets pull skipped: …", "warning");
  // A theme call inside a template literal must still produce a string.
  const footer = `PI-SYNC: ${safe.ui.theme.fg("error", "↑3")}`;

  assert.equal(safe.hasUI, undefined);
  assert.equal(safe.cwd, undefined);
  await safe.waitForIdle();

  assert.equal(footer, "PI-SYNC: ");
  assert.equal(calls.length, before);
});

await test("leaves a context without reload alone", (): void => {
  const { ctx, calls } = fakeContext(false);
  const { ctx: safe, reloaded } = guardReload(ctx);

  assert.equal("reload" in safe, false);
  safe.ui.notify("still loading");
  assert.equal(reloaded(), false);
  assert.deepEqual(calls, ["notify:still loading"]);
});
