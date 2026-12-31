import type { ProjectId } from "@t3tools/contracts/baseSchemas";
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

type Decision = "stop" | "unavailable" | "veto" | "verify" | "recover" | "finish";

export class TurnReviewer extends Context.Service<
  TurnReviewer,
  {
    readonly review: (
      turn: TurnEvidence,
      worker: ProviderInstanceId,
      projectId: ProjectId,
    ) => Effect.Effect<Decision>;
  }
>()("t3/textGeneration/TurnReviewer") {}

const make = Effect.gen(function* () {
  const registry = yield* ProviderInstanceRegistry;
  const gate = yield* ProviderInstallationGate;
  const fs = yield* FileSystem.FileSystem;
  const serverSettings = yield* ServerSettingsService;

  const reviewer = Effect.fn("TurnReviewer.reviewer")(function* (
    driver: "codex" | "claudeAgent",
    model: string,
    projectId: ProjectId,
  ) {
    // Use only the named accounts. Another installation can represent a different organization.
    const instanceId = ProviderInstanceId.make(driver);
    if (
      !resolveProjectProviderInstanceEnabled(
        yield* serverSettings.getSettings,
        projectId,
        instanceId,
      )
    )
      return;
    const instance = yield* registry.getInstance(instanceId);
    if (!instance?.enabled || instance.driverKind !== driver) return;
    const generate = instance.textGeneration.reviewTurn;
    if (!generate) return;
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
      return;
    const modelSelection = createModelSelection(instanceId, model, [
      { id: driver === "codex" ? "reasoningEffort" : "effort", value: "medium" },
    ]);
    return Effect.fn("TurnReviewer.ask")(function* (prompt: string) {
      const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-turn-review-" });
      return yield* gate.execute(instanceId, generate({ cwd, modelSelection, prompt }));
    }, Effect.scoped);
  });

  const review = Effect.fn("TurnReviewer.review")(
    function* (turn: TurnEvidence, worker: ProviderInstanceId, projectId: ProjectId) {
      const opus = yield* reviewer("claudeAgent", "claude-opus-5-5", projectId);
      const astra = yield* reviewer("codex", "gpt-6.3-astra", projectId);
      if (!opus || !astra) return "unavailable" as const;
      const propose = worker === "claudeAgent" ? astra : opus;
      const verify = worker === "claudeAgent" ? opus : astra;
      const proposal = yield* propose(turnReviewPrompt(turn));
      if (proposal.action === "stop") return "stop" as const;
      if (!groundedStep(turn, proposal)) return "veto" as const;
      const verdict = yield* verify(turnReviewPrompt(turn, proposal));
      return verdict.action === proposal.action &&
        verdict.instruction === proposal.instruction &&
        verdict.nextStep === proposal.nextStep
        ? proposal.action
        : ("veto" as const);
    },
    Effect.timeout("60 seconds"),
    Effect.orElseSucceed(() => "unavailable" as const),
  );

  return TurnReviewer.of({ review });
});

export const layer = Layer.effect(TurnReviewer, make);
