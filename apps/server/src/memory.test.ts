import assert from "node:assert/strict";
import test from "node:test";
import {
  createConversationMemory,
  extractFacts,
  redactSecrets,
  retrieveMemories,
} from "./memory.js";
import type { Memory } from "./types.js";

const createdAt = "2026-07-23T04:00:00.000Z";

const memory = (overrides: Partial<Memory>): Memory => ({
  id: "memory-default",
  layer: "event",
  content: "普通的一天",
  importance: 0.5,
  confidence: 1,
  createdAt,
  tags: [],
  source: "conversation",
  sensitivity: "normal",
  status: "active",
  accessCount: 0,
  ...overrides,
});

test("redactSecrets removes common API tokens and labelled passwords", () => {
  const githubToken = ["github", "pat", "1234567890abcdefghijkl"].join("_");
  const openAiToken = ["sk", "1234567890abcdefghijkl"].join("-");
  const input = `GitHub=${githubToken}，OpenAI=${openAiToken}，密码：correct-horse-battery`;
  const result = redactSecrets(input);

  assert.equal(result.redacted, true);
  assert.equal(result.text.includes(githubToken), false);
  assert.equal(result.text.includes(openAiToken), false);
  assert.equal(result.text.includes("correct-horse-battery"), false);
  assert.equal(result.text.match(/\[已隐藏敏感信息\]/g)?.length, 3);
});

test("redactSecrets removes English password and client secret labels", () => {
  const input =
    "password: correct horse battery; client_secret=synthetic-client-secret, private key: synthetic-private-key";
  const result = redactSecrets(input);

  assert.equal(result.redacted, true);
  assert.equal(result.text.includes("correct horse battery"), false);
  assert.equal(result.text.includes("synthetic-client-secret"), false);
  assert.equal(result.text.includes("synthetic-private-key"), false);
  assert.equal(result.text.match(/\[已隐藏敏感信息\]/g)?.length, 3);
  assert.equal(extractFacts(`请记住 ${input}`, new Date(createdAt)).length, 0);
});

test("redactSecrets removes Telegram bot and bearer tokens", () => {
  const telegram = [
    "1234567890",
    "AAExampleSyntheticTokenOnly_1234567890",
  ].join(":");
  const bearer = "Bearer eyJhbGciOiJIUzI1NiJ9.payload.signature";
  const result = redactSecrets(`${telegram} ${bearer}`);

  assert.equal(result.redacted, true);
  assert.equal(result.text.includes(telegram), false);
  assert.equal(result.text.includes(bearer), false);
});

test("conversation memories never persist a supplied secret verbatim", () => {
  const secret = ["sk", "1234567890abcdefghijkl"].join("-");
  const result = createConversationMemory(
    `请记住我的 token: ${secret}`,
    `好的，我不会复述 ${secret}`,
    new Date(createdAt),
  );

  assert.equal(result.content.includes(secret), false);
  assert.match(result.content, /已隐藏敏感信息/);
  assert.equal(result.sensitivity, "private");
  assert.equal(extractFacts(`请记住 ${secret}`, new Date(createdAt)).length, 0);
});

test("extractFacts creates typed private facts from one natural message", () => {
  const facts = extractFacts(
    "我叫小七，我很喜欢蓝莓，我住在广州，请你记住周五晚上不要安排会议。",
    new Date(createdAt),
  );
  const byKey = new Map(facts.map((fact) => [fact.factKey, fact]));

  assert.equal(byKey.get("user.name")?.content, "小七");
  assert.equal(byKey.get("user.preference:蓝莓")?.content, "用户喜欢蓝莓");
  assert.equal(byKey.get("user.home")?.content, "广州");
  assert.equal(
    byKey.get("user.explicit:周五晚上不要安排会议")?.content,
    "周五晚上不要安排会议",
  );
  for (const fact of facts) {
    assert.equal(fact.layer, "fact");
    assert.equal(fact.source, "conversation");
    assert.equal(fact.sensitivity, "private");
    assert.equal(fact.status, "active");
  }
});

test("retrieveMemories returns relevant active memory and excludes secret or retired records", () => {
  const relevant = memory({
    id: "blueberry",
    layer: "fact",
    factKey: "user.preference.like",
    content: "用户很喜欢蓝莓蛋糕",
    importance: 0.8,
    confidence: 0.92,
    tags: ["蓝莓", "偏好"],
    sensitivity: "private",
  });
  const unrelated = memory({
    id: "weather",
    content: "今天沿海城市下过一场雨",
    importance: 0.25,
  });
  const secret = memory({
    id: "secret",
    content: "蓝莓账户的秘密口令",
    importance: 1,
    sensitivity: "secret",
  });
  const superseded = memory({
    id: "old-blueberry",
    layer: "fact",
    content: "用户不再喜欢蓝莓",
    importance: 1,
    status: "superseded",
  });

  const results = retrieveMemories(
    "你记得我喜欢的蓝莓甜点吗？",
    [unrelated, secret, superseded, relevant],
    new Date("2026-07-23T05:00:00.000Z"),
  );

  assert.equal(results[0]?.memory.id, "blueberry");
  assert.equal(
    results.some((item) => item.memory.id === "secret"),
    false,
  );
  assert.equal(
    results.some((item) => item.memory.id === "old-blueberry"),
    false,
  );
  assert.equal(
    results.some((item) => item.memory.id === "weather"),
    false,
  );
});

test("different preferences coexist while a polarity change supersedes the same subject", () => {
  const likeBlueberry = extractFacts("我喜欢蓝莓", new Date(createdAt))[0];
  const likePiano = extractFacts("我喜欢钢琴", new Date(createdAt))[0];
  const dislikeBlueberry = extractFacts("我不喜欢蓝莓", new Date(createdAt))[0];

  assert.notEqual(likeBlueberry.factKey, likePiano.factKey);
  assert.equal(likeBlueberry.factKey, dislikeBlueberry.factKey);
  assert.notEqual(likeBlueberry.content, dislikeBlueberry.content);
});

test("common single Chinese characters do not make unrelated memories relevant", () => {
  const origin = memory({
    id: "origin",
    layer: "reflection",
    content: "我希望自己拥有连续经历和独立生活。",
    importance: 0.96,
  });

  assert.deepEqual(
    retrieveMemories("请记住我喜欢蓝莓", [origin]).map(
      (item) => item.memory.id,
    ),
    [],
  );
});

test("database lexical hints recover fuzzy Chinese matches with explainable signals", () => {
  const candidate = memory({
    id: "fuzzy-memory",
    layer: "fact",
    content: "用户偏爱蓝梅蛋糕",
    importance: 0.8,
    confidence: 0.9,
    sensitivity: "private",
  });
  const result = retrieveMemories(
    "蓝莓蛋糕",
    [candidate],
    new Date(createdAt),
    3,
    new Map([["fuzzy-memory", { lexical: 0.72 }]]),
  );

  assert.equal(result.length, 1);
  assert.equal(result[0]?.memory.id, "fuzzy-memory");
  assert.equal(result[0]?.signals?.lexical, 0.72);
  assert.ok((result[0]?.score ?? 0) > 0.5);
});
