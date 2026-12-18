import { probe } from "./isolation.ts";
for (const role of ["experiment", "coding"] as const)
  console.log(JSON.stringify(probe(role)));
