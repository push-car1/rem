import type { KeyObject } from "node:crypto";
import {
  challenge as begin,
  exchange,
  refreshForm as refresh,
  type Credentials,
  type Profile,
  type TokenEndpoint,
} from "./oauth.ts";

export type { Credentials };
export type MockEndpoint = TokenEndpoint;
export function checkClient(client: unknown): asserts client is string {
  if (
    typeof client !== "string" ||
    !/^oaiapp_mock_[A-Za-z0-9_-]{1,96}$/.test(client)
  )
    throw new Error("Invalid mock registration");
}
const fixture: Profile = {
  checkClient,
  opaque(value: unknown): value is string {
    return (
      typeof value === "string" && /^mock-[A-Za-z0-9_-]{1,256}$/.test(value)
    );
  },
};
export function challenge(host: string, port: number, selected?: string) {
  return begin(host, port, selected, fixture);
}
export function refreshForm(client: string, token: string) {
  return refresh(client, token, fixture);
}
export function exchangeMock(
  endpoint: MockEndpoint,
  form: URLSearchParams,
  key: KeyObject,
  nonce: string,
  previous?: Credentials,
) {
  return exchange(
    fixture,
    endpoint,
    form,
    async (kid) => {
      if (kid !== "rem-fixture") throw new Error("Unknown signing key");
      return key;
    },
    nonce,
    previous,
  );
}
