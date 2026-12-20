import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { isMissingConfigError } from "../config/config.js";
import { ACTIVITY_STATUS_KEY, STATUS_KEY } from "../domain/constants.js";
import { errorMessage } from "../utils/json-utils.js";
import { isStaleContextError } from "./reload-guard.js";

/**
 * Schedule startup auto-sync on the next macrotask so it never blocks
 * `session_start`, and ensure no rejection can escape as unhandled.
 *
 * @param ctx Pi extension context captured at `session_start`.
 * @param run Async auto-sync body to execute.
 */
export function startAutoSyncInBackground(
  ctx: ExtensionContext,
  run: () => Promise<void>,
): void {
  setTimeout(() => {
    void runAutoSyncSafely(ctx, run).catch((error: unknown) => {
      if (!isStaleContextError(error)) {
        process.stderr.write(
          `pi-sync auto sync failed: ${errorMessage(error)}\n`,
        );
      }
    });
  }, 0);
}

/**
 * Run startup auto-sync and report errors without touching a retired context.
 *
 * @param ctx Pi extension context captured at `session_start`.
 * @param run Async auto-sync body to execute.
 */
export async function runAutoSyncSafely(
  ctx: ExtensionContext,
  run: () => Promise<void>,
): Promise<void> {
  try {
    await run();
  } catch (error) {
    if (isStaleContextError(error)) {
      return;
    }

    if (isMissingConfigError(error)) {
      ignoreStaleContext(() => {
        ctx.ui.setStatus(STATUS_KEY, undefined);
      });

      return;
    }

    ignoreStaleContext(() => {
      ctx.ui.setStatus(ACTIVITY_STATUS_KEY, undefined);
      ctx.ui.setStatus(STATUS_KEY, undefined);
      ctx.ui.notify(
        `pi-sync auto sync skipped: ${errorMessage(error)}`,
        "warning",
      );
    });
  }
}

function ignoreStaleContext(action: () => void): void {
  try {
    action();
  } catch (error) {
    if (!isStaleContextError(error)) {
      throw error;
    }
  }
}
