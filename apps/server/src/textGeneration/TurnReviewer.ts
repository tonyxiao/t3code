import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { isProviderAvailable, isProviderTextGenerationCapable } from "@t3tools/contracts/server";
import { resolveProjectProviderInstanceEnabled } from "@t3tools/contracts/settings";
import { createModelSelection } from "@t3tools/shared/model";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import {
  groundedStep,
  turnReviewPrompt,
  type TurnEvidence,
} from "../orchestration-v2/turnReview.ts";
import { ProviderInstallationGate } from "../provider/ProviderInstallationGate.ts";
import { ProviderInstanceRegistry } from "../provider/ProviderInstanceRegistry.ts";
import { ServerSettingsService } from "../serverSettings.ts";

const astra = { driver: "codex", model: "gpt-6.3-astra" } as const;
const opus = { driver: "claudeAgent", model: "claude-opus-5-5" } as const;
type Reviewer = typeof astra | typeof opus;
type Decision = "stop" | "unavailable" | "ungrounded" | "verify" | "recover" | "finish";

// Proxies can run Claude or GPT under any instance name. A model name takes
// precedence over the underlying driver, which also handles opaque aliases.
function reviewerFor(model: string, driver: string | undefined): Reviewer {
  if (/(?:^|[\s/.:_-])(?:claude|opus|sonnet|haiku|fable)(?:$|[\s/.:_-])/i.test(model)) return astra;
  if (/(?:^|[\s/.:_-])(?:gpt|codex)(?:$|[\s/.:_-])/i.test(model)) return opus;
  return driver === "claudeAgent" ? astra : opus;
}

export class TurnReviewer extends Context.Service<
  TurnReviewer,
  {
    readonly review: (
      turn: TurnEvidence,
      worker: ModelSelection,
      projectId: ProjectId,
    ) => Effect.Effect<{ readonly reviewer: Reviewer["model"]; readonly decision: Decision }>;
  }
>()("t3/textGeneration/TurnReviewer") {}

const make = Effect.gen(function* () {
  const registry = yield* ProviderInstanceRegistry;
  const gate = yield* ProviderInstallationGate;
  const fs = yield* FileSystem.FileSystem;
  const serverSettings = yield* ServerSettingsService;

  const evaluate = Effect.fn("TurnReviewer.evaluate")(
    function* ({ driver, model }: Reviewer, projectId: ProjectId, turn: TurnEvidence) {
      // Use only the named accounts. Another installation can represent a different organization.
      const instanceId = ProviderInstanceId.make(driver);
      if (
        !resolveProjectProviderInstanceEnabled(
          yield* serverSettings.getSettings,
          projectId,
          instanceId,
        )
      )
        return "unavailable" as const;
      const instance = yield* registry.getInstance(instanceId);
      if (!instance?.enabled || instance.driverKind !== driver) return "unavailable" as const;
      const generate = instance.textGeneration.reviewTurn;
      if (!generate) return "unavailable" as const;
      const snapshot = yield* instance.snapshot.getSnapshot;
      if (
        !snapshot.enabled ||
        !snapshot.installed ||
        snapshot.status === "error" ||
        !isProviderAvailable(snapshot) ||
        !isProviderTextGenerationCapable(snapshot) ||
        snapshot.auth.status === "unauthenticated" ||
        exhaustedUsageWindow(snapshot, DateTime.toEpochMillis(yield* DateTime.now), model) ||
        !snapshot.models.some(
          (candidate) =>
            candidate.slug === model &&
            !candidate.isCustom &&
            candidate.supportsTextGeneration !== false,
        )
      )
        return "unavailable" as const;
      const modelSelection = createModelSelection(instanceId, model, [
        { id: driver === "codex" ? "reasoningEffort" : "effort", value: "medium" },
      ]);
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-turn-review-" });
      const proposal = yield* gate.execute(
        instanceId,
        generate({ cwd, modelSelection, prompt: turnReviewPrompt(turn) }),
      );
      if (proposal.action === "stop") return "stop" as const;
      return groundedStep(turn, proposal) ? proposal.action : ("ungrounded" as const);
    },
    Effect.scoped,
    Effect.timeout("60 seconds"),
    Effect.orElseSucceed(() => "unavailable" as const),
  );

  const review = Effect.fn("TurnReviewer.review")(function* (
    turn: TurnEvidence,
    worker: ModelSelection,
    projectId: ProjectId,
  ) {
    const instance = yield* registry.getInstance(worker.instanceId);
    const target = reviewerFor(worker.model, instance?.driverKind);
    const decision = yield* evaluate(target, projectId, turn);
    return { reviewer: target.model, decision };
  });

  return TurnReviewer.of({ review });
});

export const layer = Layer.effect(TurnReviewer, make);
