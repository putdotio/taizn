import { Effect } from "effect";
import type { TaiznContext } from "./context.js";
import {
  extractAssetUrls,
  probeAssetUrls,
  readConfiguredIndexHtml,
  validateAssetUrls,
} from "./assets.js";
import { InvalidInput } from "./errors.js";
import { emitResult } from "./io.js";

type ProbeOptions = {
  readonly artifact?: string;
  readonly dryRun?: boolean;
  readonly fields?: string;
  readonly json?: boolean;
};

export const probeHostedAssets = Effect.fn("probeHostedAssets")(function* (
  { config, env }: TaiznContext,
  urls: ReadonlyArray<string>,
  options: ProbeOptions = {},
) {
  const variant = config.widget.variants[env.variant];

  const discoveredUrls =
    urls.length > 0 ? [] : extractAssetUrls(yield* readConfiguredIndexHtml(config, variant));

  const selectedUrls = yield* validateAssetUrls(urls.length > 0 ? urls : discoveredUrls);
  const probes = options.dryRun ? [] : yield* probeAssetUrls(selectedUrls);

  const result = {
    dryRun: options.dryRun === true,
    source: urls.length > 0 ? "arguments" : "configured-index-html",
    urls: selectedUrls,
    variant: env.variant,
    probes,
  };

  yield* emitResult(result, options, {
    artifactLabel: "Hosted asset artifact",
    lines: () => [
      options.dryRun
        ? `Hosted asset probe dry-run: ${selectedUrls.length} URLs`
        : `Hosted asset probe: ${probes.filter((probe) => probe.ok).length}/${selectedUrls.length} URLs ok`,
    ],
  });

  if (probes.some((probe) => !probe.ok)) {
    return yield* new InvalidInput({
      details: `${probes.filter((probe) => !probe.ok).length}/${probes.length} probes failed`,
      label: "hosted asset probe",
    });
  }
});
