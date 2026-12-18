import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { userInfo } from "node:os";
import { challenge, issuer, openAIProfile } from "./oauth.ts";
import { AuthFailure } from "./auth-error.ts";

function launch(url: string, failed: () => void) {
  const env: NodeJS.ProcessEnv = {
    PATH: "/usr/bin:/bin",
    HOME: userInfo().homedir,
  };
  for (const name of [
    "XDG_RUNTIME_DIR",
    "DBUS_SESSION_BUS_ADDRESS",
    "XDG_CURRENT_DESKTOP",
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "XAUTHORITY",
  ]) {
    if (process.env[name]) env[name] = process.env[name];
  }
  // Only a one-time loopback URL goes on the command line, never the
  // authorization request, ID-token hint or any token exchange data.
  const child = spawn("/usr/bin/xdg-open", [url], {
    env,
    cwd: "/",
    stdio: "ignore",
  });
  child.once("error", failed);
  child.once("exit", (code) => {
    if (code !== 0) failed();
  });
  child.unref();
}

type Grant = ReturnType<ReturnType<typeof challenge>["consume"]>;
export async function browserGrant<T>(
  host: string,
  accept: (client: string) => T,
  selected?: string,
  hint?: string,
  consent = false,
) {
  // Reject damaged stored client metadata before entering the listen callback.
  if (selected !== undefined) openAIProfile.checkClient(selected);
  const server = createServer({
    maxHeaderSize: 16384,
    headersTimeout: 10000,
    requestTimeout: 15000,
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    return await new Promise<Grant & { registration: T }>((resolve, reject) => {
      const fail = () =>
        reject(new AuthFailure("BROWSER_AUTHORIZATION_FAILED"));
      timer = setTimeout(fail, 300_000);
      server.on("error", fail);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        if (!address || typeof address === "string") return fail();
        const authority = `127.0.0.1:${address.port}`;
        const start = "/start/" + randomBytes(32).toString("hex");
        const pending = challenge(host, address.port, selected, openAIProfile);
        if (selected && hint) pending.params.set("id_token_hint", hint);
        if (selected && consent) pending.params.set("prompt", "consent");
        let opened = false;
        server.on("request", (req, res) => {
          res.setHeader("Cache-Control", "no-store");
          res.setHeader("Referrer-Policy", "no-referrer");
          res.setHeader(
            "Content-Security-Policy",
            "default-src 'none'; frame-ancestors 'none'",
          );
          res.setHeader("Connection", "close");
          const path = req.url ?? "";
          if (req.method !== "GET" || req.headers.host !== authority)
            return res.writeHead(400).end();
          if (!opened && path === start) {
            opened = true;
            return res
              .writeHead(302, {
                Location: `${issuer}/api/accounts/authorize?${pending.params}`,
              })
              .end();
          }
          if (!opened || !path.startsWith("/auth/callback?"))
            return res.writeHead(404).end();
          let grant: Grant;
          try {
            grant = pending.consume(`http://${authority}${path}`);
          } catch {
            return res
              .writeHead(400)
              .end("Sign-in declined or invalid. Return to REM.", () =>
                reject(new AuthFailure("CALLBACK_REJECTED")),
              );
          }
          let registration: T;
          try {
            registration = accept(grant.client);
          } catch {
            return res
              .writeHead(500)
              .end("Registration not saved. Return to REM.", () =>
                reject(new AuthFailure("CLIENT_STORAGE_FAILED")),
              );
          }
          res
            .writeHead(200, { "Content-Type": "text/plain" })
            .end(
              "Return to REM to check authorization. You can close this tab.",
              () => resolve({ ...grant, registration }),
            );
        });
        try {
          launch(`http://${authority}${start}`, fail);
        } catch {
          fail();
        }
      });
    });
  } finally {
    clearTimeout(timer);
    server.close();
    server.closeAllConnections();
  }
}
