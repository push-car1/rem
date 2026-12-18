import type { DatabaseSync } from "node:sqlite";
import { atomic } from "./state.ts";

export const limits = Object.freeze({
  requests: 12,
  retries: 2,
  repairs: 2,
  drafts: 3,
  codingMs: 300_000,
  experimentMs: 120_000,
});
type Kind = "coding" | "repair" | "experiment" | "draft" | "diagnostic";
type Reservation = {
  shift: string;
  task: string;
  kind: Kind;
  defect?: string;
  maxMicros?: number;
  requests?: number;
};
type Outcome = "passed" | "failed" | "timeout" | "uncertain";

// Only a simulation can have a positive authorization in Day 1. No worker
// launcher accepts a simulation ledger or a caller-supplied model command.
export class Ledger {
  private db: DatabaseSync;
  private caps: typeof limits | Record<keyof typeof limits, number>;
  constructor(
    db: DatabaseSync,
    simulation?: {
      micros: number;
      caps?: Partial<Record<keyof typeof limits, number>>;
    },
  ) {
    this.db = db;
    this.caps = { ...limits, ...simulation?.caps };
    for (const [key, value] of Object.entries(this.caps)) {
      if (
        !Number.isSafeInteger(value) ||
        value < 1 ||
        value > limits[key as keyof typeof limits]
      )
        throw new Error("Invalid cap");
    }
    const micros = simulation?.micros ?? 0;
    if (!Number.isSafeInteger(micros) || micros < 0)
      throw new Error("Invalid authorization");
    db.exec(`CREATE TABLE IF NOT EXISTS policy(id INTEGER PRIMARY KEY CHECK(id=1), simulated INTEGER, micros INTEGER, caps TEXT) STRICT;
    CREATE TABLE IF NOT EXISTS attempts(id INTEGER PRIMARY KEY, shift TEXT, task TEXT, kind TEXT, defect TEXT, attempt INTEGER, requests INTEGER, reserved INTEGER, used INTEGER, status TEXT, started INTEGER, deadline INTEGER, UNIQUE(shift,task,attempt)) STRICT;`);
    db.prepare("INSERT OR IGNORE INTO policy VALUES(1,?,?,?)").run(
      Number(!!simulation),
      micros,
      JSON.stringify(this.caps),
    );
    if (
      !db
        .prepare(
          "SELECT 1 FROM policy WHERE simulated=? AND micros=? AND caps=?",
        )
        .get(Number(!!simulation), micros, JSON.stringify(this.caps))
    )
      throw new Error("Policy mismatch");
  }

  reserve({
    shift,
    task,
    kind,
    defect = "",
    maxMicros,
    requests = 0,
  }: Reservation) {
    return atomic(this.db, () => {
      const db = this.db;
      const policy = db.prepare("SELECT * FROM policy").get()!;
      const model = kind === "coding" || kind === "repair";
      if ((model || kind === "draft") && !policy.simulated)
        throw new Error("Disabled");
      if (
        model &&
        (!Number.isSafeInteger(maxMicros) ||
          !maxMicros ||
          maxMicros < 0 ||
          !Number.isSafeInteger(requests) ||
          requests < 1)
      )
        throw new Error("Missing enforceable bound");
      const reserve = model ? maxMicros! : 0;
      const total = db
        .prepare(
          "SELECT coalesce(sum(coalesce(used,reserved)),0) AS amount FROM attempts",
        )
        .get()!;
      if (reserve > Number(policy.micros) - Number(total.amount))
        throw new Error("Budget exhausted");
      if (
        db
          .prepare(
            "SELECT 1 FROM attempts WHERE status IN ('running','uncertain')",
          )
          .get()
      )
        throw new Error("Reconcile outstanding work");
      const previous = db
        .prepare(
          "SELECT * FROM attempts WHERE shift=? AND task=? ORDER BY attempt DESC",
        )
        .all(shift, task);
      if (
        previous.some(
          (row) =>
            row.kind !== kind ||
            row.defect !== defect ||
            row.status === "passed",
        )
      )
        throw new Error("Task conflict");
      if (previous.length > this.caps.retries) throw new Error("Retry limit");
      if (
        model &&
        previous.reduce((n, row) => n + Number(row.requests), requests) >
          this.caps.requests
      )
        throw new Error("Request limit");
      if (
        kind === "repair" &&
        (!defect ||
          Number(
            db
              .prepare(
                "SELECT count(*) AS n FROM attempts WHERE kind='repair' AND defect=?",
              )
              .get(defect)!.n,
          ) >= this.caps.repairs)
      )
        throw new Error("Repair limit");
      if (
        kind === "draft" &&
        Number(
          db
            .prepare(
              "SELECT count(*) AS n FROM attempts WHERE kind='draft' AND shift=?",
            )
            .get(shift)!.n,
        ) >= this.caps.drafts
      )
        throw new Error("Draft limit");
      const now = Date.now();
      const deadline = Number(
        previous[0]?.deadline ??
          now +
            (kind === "experiment"
              ? this.caps.experimentMs
              : this.caps.codingMs),
      );
      if (now >= deadline) throw new Error("Task deadline");
      const id = db
        .prepare(
          `INSERT INTO attempts(shift,task,kind,defect,attempt,requests,reserved,status,started,deadline) VALUES(?,?,?,?,?,?,?,'running',?,?)`,
        )
        .run(
          shift,
          task,
          kind,
          defect,
          previous.length + 1,
          model ? requests : 0,
          reserve,
          now,
          deadline,
        ).lastInsertRowid;
      return { id, deadline };
    });
  }

  finish(id: number | bigint, outcome: Outcome, usageMicros?: number) {
    atomic(this.db, () => {
      const row = this.db
        .prepare("SELECT * FROM attempts WHERE id=? AND status='running'")
        .get(id);
      if (!row) throw new Error("No active reservation");
      const usage = usageMicros ?? (row.reserved === 0 ? 0 : null);
      const unknown =
        outcome === "uncertain" ||
        usage === null ||
        !Number.isSafeInteger(usage) ||
        usage < 0 ||
        usage > Number(row.reserved);
      this.db
        .prepare("UPDATE attempts SET status=?,used=? WHERE id=?")
        .run(unknown ? "uncertain" : outcome, unknown ? null : usage, id);
    });
  }
}
