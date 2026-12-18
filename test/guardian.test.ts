import { test, expect } from "vitest";
import { guardEdit, site } from "../src/guardian.ts";
import { sha256 } from "../src/archivist.ts";

const base = "\n".repeat(85) + site + "\n";
const hash = sha256(base);
const edit = {
  path: "markdownlint.js",
  before: site,
  after: "      process.exit(exitCodes.unexpectedError);",
};

test("edit key order never changes the proposed source, patch or hashes", () => {
  const keys = Object.keys(edit) as (keyof typeof edit)[];
  const reference = guardEdit(base, hash, edit);
  expect(reference.patch.beforeHash).toBe(hash);
  expect(reference.patch.afterHash).toBe(
    sha256(base.replace(site, edit.after)),
  );
  for (const first of keys) {
    const rest = keys.filter((k) => k !== first);
    for (const order of [
      [first, ...rest],
      [first, ...rest.reverse()],
    ]) {
      const input = Object.fromEntries(order.map((k) => [k, edit[k]]));
      expect(guardEdit(base, hash, input)).toEqual(reference);
    }
  }
});

test("unknown keys and inherited fields cannot imitate a three-key edit", () => {
  const collision = Object.assign(Object.create(edit), {
    "after,before,path": true,
  });
  for (const invalid of [
    collision,
    { ...edit, extra: "not allowed" },
    { before: site, path: edit.path },
    null,
    [],
  ])
    expect(() => guardEdit(base, hash, invalid)).toThrow(
      "Expected one source edit",
    );
});

test("the deterministic key check preserves source-only and immutable preimage controls", () => {
  for (const path of ["test/test.js", "../markdownlint.js", "/markdownlint.js"])
    expect(() => guardEdit(base, hash, { ...edit, path })).toThrow(
      "Unauthorized edit",
    );
  expect(() =>
    guardEdit(base, hash, { ...edit, after: "process.exit(0)" }),
  ).toThrow("Unauthorized edit");
  expect(() => guardEdit(base + "changed", hash, edit)).toThrow(
    "Wrong source preimage",
  );
});
