#!/usr/bin/env node
// External AG-UI registration for OpenBot v1.2.3. Node 18+, no dependencies.
// Reuses the existing AI Bridge AG-UI server; does not grant execution authority.
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";

const required = (env, key) => {
  const value = env[key]?.trim();
  if (!value || /[\r\n]/.test(value)) throw new Error(key + "_REQUIRED");
  return value;
};
function address(value, originOnly = false) {
  const u = new URL(value);
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname);
  if (!(u.protocol === "https:" || (u.protocol === "http:" && loopback)) ||
      u.username || u.password || u.hash || u.search ||
      (originOnly && u.pathname !== "/")) throw new Error("UNSAFE_ENDPOINT");
  return u;
}
export async function connect(env, { register = false, fetchImpl = fetch } = {}) {
  const origin = address(required(env, "OPENBOT_ORIGIN"), true);
  const endpoint = address(required(env, "OPENBOT_AGENT_ENDPOINT")).href;
  const apiKey = required(env, "OPENBOT_API_KEY");
  const token = required(env, "OPENBOT_AGENT_TOKEN");
  const organization = env.OPENBOT_ORGANIZATION || "default";
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(organization)) throw new Error("INVALID_ORGANIZATION");
  const base = new URL("/api/v2/organizations/" + organization + "/bots", origin).href;
  const key = register ? required(env, "OPENBOT_REGISTRATION_KEY") : randomUUID();
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(key)) throw new Error("INVALID_IDEMPOTENCY_KEY");
  async function post(url, body, idempotencyKey) {
    const response = await fetchImpl(url, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(60000),
      headers: { authorization: "Bearer " + apiKey, "content-type": "application/json",
        "Idempotency-Key": idempotencyKey },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error("OPENBOT_HTTP_" + response.status);
    return response.json();
  }
  const result = await post(base + "/test-connection", {
    endpoint, headers: { Authorization: "Bearer " + token },
  }, randomUUID());
  if (result?.ok !== true || !Array.isArray(result.events) ||
      result.events[0] !== "RUN_STARTED" ||
      result.events.at(-1) !== "RUN_FINISHED" ||
      result.events.includes("RUN_ERROR") ||
      !result.events.includes("TEXT_MESSAGE_CONTENT")) throw new Error("AGUI_CONNECTION_FAILED");
  if (!register) return { connected: true, registered: false, events: result.events };
  const created = await post(base, {
    name: env.OPENBOT_AGENT_NAME || "Hermes Unlimited",
    title: "External agent runtime",
    roleDescription: "External AG-UI agent. Execution authority remains with the agent host.",
    visibility: "private", endpoint,
    auth: { header: "Authorization", value: "Bearer " + token },
  }, key);
  const bot = created?.bot;
  if (typeof bot?.id !== "string" || bot.endpoint !== endpoint ||
      bot.visibility !== "private" || bot.hasAuth !== true) throw new Error("REGISTRATION_NOT_VERIFIED");
  return { connected: true, registered: true, botId: bot.id };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== "--register")) {
    console.error("Usage: node scripts/reht-external-agent.mjs [--register]");
    process.exitCode = 2;
  } else {
    try {
      console.log(JSON.stringify(await connect(process.env, { register: args[0] === "--register" })));
    } catch (e) {
      const message = String(e?.message);
      console.error(/^[A-Z0-9_]+$/.test(message) ? message : "OPENBOT_CONNECTION_ERROR");
      process.exitCode = 1;
    }
  }
}
