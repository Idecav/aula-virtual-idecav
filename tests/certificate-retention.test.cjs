const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { stripTypeScriptTypes } = require("node:module");
const { runInNewContext } = require("node:vm");
const path = require("node:path");

const source = readFileSync(path.join(__dirname, "..", "supabase", "functions", "assignment-files", "index.ts"), "utf8")
  .replace(/^import .*;\r?\n/gm, "");
const javascript = stripTypeScriptTypes(source, { mode: "transform" });

function fixture() {
  const removed = [];
  let handler;
  runInNewContext(javascript, {
    Deno: {
      env: { get: name => ({ SUPABASE_URL: "https://example.test", SUPABASE_SERVICE_ROLE_KEY: "test-key" })[name] },
      serve: fn => { handler = fn; }
    },
    createClient: () => ({ storage: { from: () => ({ remove: async paths => { removed.push(...paths); return { error: null }; } }) } }),
    createRemoteJWKSet: () => ({}),
    jwtVerify: async token => ({ payload: { sub: token } }),
    fetch: async input => {
      const uid = new URL(input).pathname.split("/").pop();
      const role = uid === "admin" ? "admin" : "student";
      return Response.json({ fields: { role: { stringValue: role } } });
    },
    URL, Headers, Request, Response, console
  });
  return {
    removed,
    request: (uid, body) => handler(new Request("https://example.test", {
      method: "POST",
      headers: { Authorization: `Bearer ${uid}`, "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }))
  };
}

test("una solicitud antigua de eliminación conserva el archivo", async () => {
  const f = fixture();
  const response = await f.request("admin", {
    operation: "delete-certificate", rutKey: "12345678K", path: "certificates/12345678K/diploma.pdf"
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { deleted: false });
  assert.deepEqual(f.removed, []);
});

test("la conservación no permite que otro rol solicite la operación", async () => {
  const f = fixture();
  const response = await f.request("student", {
    operation: "delete-certificate", rutKey: "12345678K", path: "certificates/12345678K/diploma.pdf"
  });
  assert.equal(response.status, 403);
  assert.deepEqual(f.removed, []);
});

test("se rechazan rutas ajenas al certificado", async () => {
  const f = fixture();
  const response = await f.request("admin", {
    operation: "delete-certificate", rutKey: "12345678K", path: "certificates/123456789/diploma.pdf"
  });
  assert.equal(response.status, 403);
  assert.deepEqual(f.removed, []);
});
