import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

type MigrationRow = { readonly id: number; readonly name: string };

// Previews used V2 ids 53/54; preserve their schema and import progress while reserving main's ids.
function upgradeSource(history: ReadonlyArray<MigrationRow>) {
  const later = history.filter((row) => row.id >= 53);
  const [first, second, third, fourth] = later;
  const snooze = "ProjectionThreadsSnoozedThroughTurn";
  if (
    later.length === 4 &&
    first?.id === 53 &&
    second?.id === 54 &&
    ((first.name === "PullRequestFilesViewed" &&
      second.name === "ProjectionThreadsAutoSettleDisabledAt") ||
      (first.name === snooze && second.name === snooze)) &&
    third?.id === 55 &&
    third.name === snooze &&
    fourth?.id === 56 &&
    fourth.name === "PairedBearerSessionsWithoutExpiry"
  )
    return "fork-v1";
  const legacy = later.find(
    (row) => row.name === "OrchestrationV2" && (row.id === 53 || row.id === 54),
  );
  if (!legacy) return undefined;
  const valid = later.every(
    (row) =>
      row === legacy ||
      (legacy.id === 54 &&
        ((row.id === 53 && row.name === "PullRequestFilesViewed") ||
          (row.id === 55 && row.name === "RemoveRedundantProjectionIndexes"))),
  );
  return valid ? legacy.id : "invalid";
}

/** The history as startup's preview reconciliation leaves it, or null when startup rejects it. */
export function reconciledV2PreviewHistory(
  history: ReadonlyArray<MigrationRow>,
): ReadonlyArray<MigrationRow> | null {
  const previewId = upgradeSource(history);
  if (previewId === undefined) return history;
  if (previewId === "invalid") return null;
  if (previewId === "fork-v1") return history.filter((row) => row.id < 53);
  return [
    ...history.filter((row) => row.id < 53),
    { id: 53, name: "PullRequestFilesViewed" },
    { id: 54, name: "ProjectionThreadsAutoSettleDisabledAt" },
    { id: 55, name: "OrchestrationV2" },
    ...(history.some((row) => row.id === 55)
      ? [{ id: 56, name: "RemoveRedundantProjectionIndexes" }]
      : []),
  ];
}

export const reconcileV2PreviewMigration = Effect.fn("reconcileV2PreviewMigration")(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const tables = yield* sql`
        SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
      `;
      if (tables.length === 0) return [];
      const history = yield* sql<{ readonly migration_id: number; readonly name: string }>`
        SELECT migration_id, name FROM effect_sql_migrations WHERE migration_id >= 53 ORDER BY migration_id
      `;
      const previewId = upgradeSource(
        history.map((row) => ({ id: row.migration_id, name: row.name })),
      );
      if (previewId === undefined) return [];
      if (previewId === "fork-v1") {
        // V1 already applied its own 55/56. Replay idempotent 53/54 and reserve 55/56 for V2 on the copy.
        yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id BETWEEN 53 AND 56`;
        return [];
      }
      if (previewId === "invalid") {
        return yield* new Migrator.MigrationError({
          kind: "BadState",
          message: "Cannot upgrade V2 preview with unexpected later migrations.",
        });
      }
      const executed: Array<readonly [number, string]> = [];
      if (previewId === 53) {
        const pullRequestFilesViewed = yield* Effect.promise(
          () => import("./Migrations/053_PullRequestFilesViewed.ts"),
        );
        yield* pullRequestFilesViewed.default;
        executed.push([53, "PullRequestFilesViewed"]);
      }
      const autoSettleDisabledAt = yield* Effect.promise(
        () => import("./Migrations/054_ProjectionThreadsAutoSettleDisabledAt.ts"),
      );
      yield* autoSettleDisabledAt.default;
      executed.push([54, "ProjectionThreadsAutoSettleDisabledAt"]);
      // Move the later entry first to avoid a primary-key collision.
      yield* sql`UPDATE effect_sql_migrations SET migration_id = 56 WHERE migration_id = 55 AND name = 'RemoveRedundantProjectionIndexes'`;
      yield* sql`UPDATE effect_sql_migrations SET migration_id = 55 WHERE migration_id = ${previewId} AND name = 'OrchestrationV2'`;
      if (previewId === 53) {
        yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (53, 'PullRequestFilesViewed')`;
      }
      yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (54, 'ProjectionThreadsAutoSettleDisabledAt')`;
      return executed;
    }),
  );
});
