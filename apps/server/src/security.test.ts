import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import test from "node:test";
import {
  isAllowedOrigin,
  isBearerAuthorized,
  isOwnerAuthorized,
} from "./security.js";

const request = (
  headers: Record<string, string | undefined>,
): IncomingMessage =>
  ({
    headers,
  }) as unknown as IncomingMessage;

test("bearer authorization compares the complete configured secret", () => {
  const secret = "a".repeat(32);
  assert.equal(
    isBearerAuthorized(
      request({ authorization: `Bearer ${secret}` }),
      secret,
    ),
    true,
  );
  assert.equal(
    isBearerAuthorized(
      request({ authorization: `Bearer ${"b".repeat(32)}` }),
      secret,
    ),
    false,
  );
  assert.equal(isBearerAuthorized(request({}), undefined), false);
});

test("owner authorization keeps development mode anonymous only when unset", () => {
  assert.equal(isOwnerAuthorized(request({}), undefined), true);
  assert.equal(isOwnerAuthorized(request({}), "configured-secret"), false);
});

test("origin policy accepts service calls without Origin and same-host browsers", () => {
  assert.equal(isAllowedOrigin(request({ host: "life.example" })), true);
  assert.equal(
    isAllowedOrigin(
      request({
        host: "life.example",
        origin: "https://life.example",
      }),
    ),
    true,
  );
  assert.equal(
    isAllowedOrigin(
      request({
        host: "life.example",
        origin: "https://attacker.example",
      }),
    ),
    false,
  );
});
