import { cases, regression, type CaseName } from "./dreamer.ts";
import { createHash } from "node:crypto";
import { readFileSync, lstatSync } from "node:fs";
import { spawnSync } from "node:child_process";
import {
  blob,
  files,
  fix,
  lockHash,
  sha256,
  snapshot,
  snapshotLock,
} from "./archivist.ts";
import {
  engineEnv,
  fence,
  image,
  podman,
  requireRootless,
} from "./isolation.ts";

type Entry = {
  dev?: boolean;
  link?: boolean;
  resolved: string;
  integrity: string;
};
export function dependencies(current = false) {
  const lock = blob(current ? snapshot : fix, "package-lock.json");
  if (sha256(lock) !== (current ? snapshotLock : lockHash))
    throw new Error("Unexpected lockfile");
  const entries = Object.entries(
    JSON.parse(lock).packages as Record<string, Entry>,
  ).filter(([name, p]) => name && !p.dev && !p.link);
  for (const [name, p] of entries) {
    if (
      !name.startsWith("node_modules/") ||
      !p.resolved.startsWith("https://registry.npmjs.org/") ||
      !p.integrity.startsWith("sha512-")
    )
      throw new Error("Unapproved dependency");
  }
  return entries;
}
export function verifyArchive(
  entries: ReturnType<typeof dependencies>,
  archive: unknown,
): asserts archive is string[] {
  if (!Array.isArray(archive) || archive.length !== entries.length)
    throw new Error("Unexpected archive count");
  for (const [i, [, p]] of entries.entries()) {
    const value = archive[i];
    if (
      typeof value !== "string" ||
      "sha512-" +
        createHash("sha512")
          .update(Buffer.from(value, "base64"))
          .digest("base64") !==
        p.integrity
    )
      throw new Error("Dependency integrity failure");
  }
}

// Only this fixed bootstrap handles the transfer. No target file is run or unpacked on the host.
const bootstrap = `
 const fs=require('node:fs');
 const {spawnSync}=require('node:child_process');
 const bundle=JSON.parse(fs.readFileSync(0,'utf8'));
 for(const [path,data] of Object.entries(bundle.files))fs.writeFileSync(path,data);
 for(const [i,dir] of bundle.paths.entries()){
  fs.mkdirSync(dir,{recursive:true});
  const unpack=spawnSync('/usr/bin/tar',['-xzf','-','--strip-components=1','-C',dir],{input:Buffer.from(bundle.archive[i],'base64')});
  if(unpack.status!==0)process.exit(10);
 }
 const run=args=>spawnSync(process.execPath,args,{encoding:'utf8',timeout:10000,killSignal:'SIGKILL',maxBuffer:65536});
 const version=run(['markdownlint.js','--version']);
 if(version.status!==0||version.stdout.trim()!==bundle.version)process.exit(11);
 if(bundle.replay){
  fs.mkdirSync('test');
  process.chdir('test');
  for(const [path,text] of Object.entries(bundle.tests))fs.writeFileSync(path,text,{flag:'wx',mode:0o444});
  const matches=()=>[...Object.entries(bundle.tests),['../markdownlint.js',bundle.files['markdownlint.js']]].every(([path,text])=>fs.lstatSync(path).isFile()&&fs.readFileSync(path,'utf8')===text)&&!fs.existsSync('non-existent-file-path.yaml');
  if(!matches())process.exit(13);
  const result=run(bundle.args);
  if(result.error||result.signal||result.status===null)process.exit(14);
  if(!matches())process.exit(15);
  console.log(JSON.stringify({node:process.version,exit:result.status,stdout:result.stdout,stderr:result.stderr,integrity:true}));
 }else{
  fs.writeFileSync('baseline.md','# Baseline\\n');
  const lint=run(['markdownlint.js','baseline.md']);
  if(lint.status!==0||lint.stderr||lint.stdout)process.exit(12);
  console.log('baseline-ok');
 }`;
export const harnessHash = sha256(bootstrap);
export function prepareTarget(current = false) {
  requireRootless();
  const entries = dependencies(current);
  const cache = current ? ".rem/snapshot.json" : ".rem/baseline.json";
  const stat = lstatSync(cache);
  if (!stat.isFile() || stat.size > 24 * 1024 * 1024)
    throw new Error("Unsafe dependency cache");
  const archive: unknown = JSON.parse(readFileSync(cache, "utf8"));
  verifyArchive(entries, archive);
  return {
    tarballs: archive.length,
    run(
      revision: string,
      replay: boolean,
      deadline: number,
      check: CaseName | "regression" = "missing",
      candidate?: string,
    ) {
      if ((revision === snapshot) !== current)
        throw new Error("Wrong dependency set");
      const source = files(revision);
      if (candidate !== undefined) source["markdownlint.js"] = candidate;
      const tests: Record<string, string> = {};
      if (replay) {
        tests["incorrect.md"] = blob(revision, "test/incorrect.md");
        if (check === "clean") tests["clean.md"] = "# Baseline\n";
        if (check === "malformed" || check === "regression")
          tests["malformed-config.yaml"] = blob(
            revision,
            "test/malformed-config.yaml",
          );
        if (check === "regression") tests["rem.test.mjs"] = regression();
      }
      const input = JSON.stringify({
        files: source,
        version: current ? "0.50.1" : "0.50.0",
        paths: entries.map(([path]) => path),
        archive,
        replay,
        tests,
        args:
          check === "regression"
            ? ["--test", "--test-reporter=tap", "rem.test.mjs"]
            : cases[check],
      });
      const timeout = deadline - Date.now();
      if (timeout <= 0) throw new Error("Task deadline");
      return spawnSync(
        podman,
        [
          ...fence("experiment"),
          "--interactive",
          "--entrypoint=/usr/local/bin/node",
          image,
          "-e",
          bootstrap,
        ],
        {
          env: engineEnv(),
          encoding: "utf8",
          timeout,
          killSignal: "SIGKILL",
          maxBuffer: 256 * 1024,
          input,
        },
      );
    },
  };
}
