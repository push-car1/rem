import { randomUUID } from "node:crypto";
import { fix } from "./archivist.ts";
import { image } from "./isolation.ts";
import { Ledger } from "./limits.ts";
import { openState } from "./state.ts";
import { dependencies, prepareTarget, verifyArchive } from "./target.ts";

if (process.argv[2] === "fetch" || process.argv[2] === "fetch-snapshot") {
  const entries = dependencies(process.argv[2] === "fetch-snapshot");
  const archive: string[] = [];
  const signal = AbortSignal.timeout(90000);
  let total = 0;
  for (const [, p] of entries) {
    const response = await fetch(p.resolved, { redirect: "error", signal });
    if (!response.ok || !response.body)
      throw new Error(`Registry error ${response.status}`);
    const chunks: Uint8Array[] = [];
    for await (const chunk of response.body) {
      total += chunk.length;
      if (total > 16 * 1024 * 1024)
        throw new Error("Dependency transfer limit");
      chunks.push(chunk);
    }
    archive.push(Buffer.concat(chunks).toString("base64"));
  }
  verifyArchive(entries, archive);
  process.stdout.write(JSON.stringify(archive));
} else if (process.argv[2] === "check") {
  const target = prepareTarget();
  const db = openState();
  try {
    const ledger = new Ledger(db);
    const { id, deadline } = ledger.reserve({
      shift: randomUUID(),
      task: "baseline",
      kind: "experiment",
    });
    const result = target.run(fix, false, deadline);
    const passed =
      result.status === 0 && result.stdout.trim() === "baseline-ok";
    ledger.finish(
      id,
      result.signal ? "uncertain" : passed ? "passed" : "failed",
    );
    console.log(
      JSON.stringify({
        revision: fix,
        image,
        tarballs: target.tarballs,
        exit: result.status,
        passed,
      }),
    );
    if (!passed) process.exitCode = 1;
  } finally {
    db.close();
  }
} else throw new Error("Use fetch, fetch-snapshot or check");
