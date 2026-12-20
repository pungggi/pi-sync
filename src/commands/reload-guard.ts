import type {
  ExtensionCommandContext,
  ExtensionContext,
  ExtensionUIContext,
} from "@earendil-works/pi-coding-agent";

import { errorMessage } from "../utils/json-utils.js";

const STALE_CONTEXT_PATTERN = /extension ctx is stale/i;

/**
 * Return true when an error indicates Pi retired the extension context after a
 * session replacement or reload.
 *
 * @param error Thrown value to inspect.
 */
export function isStaleContextError(error: unknown): boolean {
  return STALE_CONTEXT_PATTERN.test(errorMessage(error));
}

/**
 * A context that stays safe to use after `ctx.reload()`.
 *
 * pi retires a command's context the moment `ctx.reload()` resolves: every
 * later use throws "This extension ctx is stale after session replacement or
 * reload". pi-sync offers that reload at the end of a pull or a checkout, and
 * the code that runs after it (the secrets step of a pull, the error report
 * in the command handler) used to trip that guard, so a successful
 * `/pisync pull` ended in an extension error.
 *
 * The guarded context forwards everything to the real one until `reload()`
 * resolves. After that its UI calls are dropped instead of thrown: the new
 * session's `session_start` redraws the footer and its auto-sync reports the
 * drift, so the old session has nothing left to say.
 */
export type ReloadGuard<T extends ExtensionContext> = {
  /** The guarded context: the real one until `reload()` resolves, inert afterwards. */
  readonly ctx: T;
  /** True once `reload()` resolved on the guarded context. */
  readonly reloaded: () => boolean;
};

/** Stands in for `ctx.ui` once the old session is gone. Every call is a no-op. */
function inertUi(): ExtensionUIContext {
  const node: unknown = new Proxy((): undefined => undefined, {
    get: (_target: unknown, prop: PropertyKey): unknown =>
      prop === Symbol.toPrimitive ? (): string => "" : node,
    apply: (): unknown => node,
  });

  return node as ExtensionUIContext;
}

/**
 * Wrap `ctx` so that nothing after `await ctx.reload()` can reach the retired
 * context. Accessors and methods turn into no-ops too, not only `ui`.
 * @param ctx
 */
export function guardReload<T extends ExtensionContext>(
  ctx: T,
): ReloadGuard<T> {
  let reloaded = false;
  // Read once, while the context is still active: after the reload the real
  // getter itself throws.
  const liveUi = ctx.ui;
  const inert = inertUi();

  const descriptors: PropertyDescriptorMap = {};

  for (const [name, descriptor] of Object.entries(
    Object.getOwnPropertyDescriptors(ctx),
  )) {
    if (name === "ui") {
      descriptors[name] = {
        enumerable: true,
        configurable: true,
        get: (): ExtensionUIContext => (reloaded ? inert : liveUi),
      };

      continue;
    }

    if (name === "reload") {
      descriptors[name] = {
        ...descriptor,
        value: async (): Promise<void> => {
          await (ctx as unknown as ExtensionCommandContext).reload();
          reloaded = true;
        },
      };

      continue;
    }

    if (typeof descriptor.get === "function") {
      const read = descriptor.get.bind(ctx) as () => unknown;

      descriptors[name] = {
        ...descriptor,
        get: (): unknown => (reloaded ? undefined : read()),
      };

      continue;
    }

    if (typeof descriptor.value === "function") {
      const call = (descriptor.value as (...args: unknown[]) => unknown).bind(
        ctx,
      );

      descriptors[name] = {
        ...descriptor,
        value: (...args: unknown[]): unknown =>
          reloaded ? undefined : call(...args),
      };

      continue;
    }

    descriptors[name] = descriptor;
  }

  return {
    ctx: Object.defineProperties({}, descriptors) as T,
    reloaded: (): boolean => reloaded,
  };
}
