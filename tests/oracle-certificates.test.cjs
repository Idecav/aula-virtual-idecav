const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { stripTypeScriptTypes } = require("node:module");
const { runInNewContext } = require("node:vm");
const path = require("node:path");

const source = readFileSync(path.join(__dirname, "..", "supabase", "functions", "assignment-files", "index.ts"), "utf8")
  .replace(/^import .*;\r?\n/gm, "");
const javascript = stripTypeScriptTypes(source, { mode: "transform" });

function fixture({ enabled = true, item = null, namespace = "testnamespace" } = {}) {
  const calls = [];
  let handler;
  const env = {
    SUPABASE_URL: "https://example.test",
    SUPABASE_SERVICE_ROLE_KEY: "supabase-test-key",
    ORACLE_ACCESS_KEY_ID: "oracle-test-id",
    ORACLE_SECRET_ACCESS_KEY: "oracle-test-secret",
    ORACLE_NAMESPACE: namespace,
    ORACLE_CERTIFICATE_UPLOADS: enabled ? "enabled" : ""
  };
  runInNewContext(javascript, {
    Deno: { env: { get: name => env[name] }, serve: fn => { handler = fn; } },
    createClient: () => ({ storage: { from: () => ({
      createSignedUploadUrl: async () => ({ data: { token: "supabase-token" }, error: null }),
      createSignedUrl: async () => ({ data: { signedUrl: "https://example.test/old-file" }, error: null })
    }) } }),
    createRemoteJWKSet: () => ({}),
    jwtVerify: async token => ({ payload: { sub: token } }),
    S3Client: class { constructor(config) { calls.push({ kind: "client", config }); } },
    GetObjectCommand: class { constructor(input) { this.input = input; } },
    createPresignedPost: async (_, input) => {
      calls.push({ kind: "post", input });
      return { url: "https://testnamespace.compat.objectstorage.sa-santiago-1.oraclecloud.com/idecav-archivos", fields: { key: input.Key } };
    },
    getSignedUrl: async (_, command, options) => {
      calls.push({ kind: "get", input: command.input, options });
      return "https://testnamespace.compat.objectstorage.sa-santiago-1.oraclecloud.com/idecav-archivos/file";
    },
    fetch: async input => {
      const url = new URL(input);
      if (url.pathname.includes("/certificates/")) {
        return item ? Response.json({ fields: Object.fromEntries(Object.entries(item).map(([k, v]) => [k, { stringValue: v }])) }) : new Response(null, { status: 404 });
      }
      const role = url.pathname.endsWith("/admin") ? "admin" : "student";
      return Response.json({ fields: { role: { stringValue: role } } });
    },
    crypto: { randomUUID: () => "test-uuid" },
    URL, Headers, Request, Response, console
  });
  return {
    calls,
    request: (uid, body) => handler(new Request("https://example.test", {
      method: "POST",
      headers: { Authorization: `Bearer ${uid}`, "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }))
  };
}

const upload = {
  operation: "create-certificate-upload", rutKey: "12345678K", fileName: "diploma.pdf",
  fileType: "application/pdf", fileSize: 1024, supportsOracle: true
};

test("Oracle solo emite una carga limitada para un administrador autorizado", async () => {
  const f = fixture();
  const response = await f.request("admin", upload);
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.provider, "oracle");
  assert.equal(result.path, "certificates/12345678K/test-uuid-diploma.pdf");
  const post = f.calls.find(call => call.kind === "post").input;
  assert.equal(post.Key, result.path);
  assert.equal(post.Bucket, "idecav-archivos");
  assert.equal(post.Expires, 60);
  assert.deepEqual(JSON.parse(JSON.stringify(post.Conditions)), [
    { "Content-Type": "application/pdf" }, ["content-length-range", 1, 1024]
  ]);
  assert.equal(JSON.stringify(result).includes("oracle-test-secret"), false);
});

test("clientes anteriores o bandera desactivada mantienen cargas Supabase", async () => {
  for (const [options, body] of [[{ enabled: false }, upload], [{}, { ...upload, supportsOracle: false }]]) {
    const f = fixture(options);
    const response = await f.request("admin", body);
    assert.equal((await response.json()).token, "supabase-token");
    assert.equal(f.calls.length, 0);
  }
});

test("se rechazan cargas no autorizadas o de más de 20 MB", async () => {
  const f = fixture();
  assert.equal((await f.request("student", upload)).status, 403);
  assert.equal((await f.request("admin", { ...upload, fileSize: 20 * 1024 * 1024 + 1 })).status, 400);
  assert.equal(f.calls.length, 0);
});

test("la descarga pública usa el proveedor y la ruta registrados", async () => {
  const item = { storageProvider: "oracle", storagePath: "certificates/12345678K/a.pdf" };
  const f = fixture({ item });
  const response = await f.request("", { operation: "download-certificate", rutKey: "12345678K", itemId: "a" });
  assert.equal(response.status, 200);
  const get = f.calls.find(call => call.kind === "get");
  assert.equal(get.input.Key, item.storagePath);
  assert.equal(get.options.expiresIn, 60);
  const invalid = fixture({ item: { ...item, storagePath: "certificates/other/a.pdf" } });
  assert.equal((await invalid.request("", { operation: "download-certificate", rutKey: "12345678K", itemId: "a" })).status, 403);
  assert.equal(invalid.calls.length, 0);
});

test("un certificado existente de Supabase conserva su descarga", async () => {
  const f = fixture({ item: { storageProvider: "supabase", storagePath: "certificates/12345678K/a.pdf" } });
  const response = await f.request("", { operation: "download-certificate", rutKey: "12345678K", itemId: "a" });
  assert.equal((await response.json()).url, "https://example.test/old-file");
  assert.equal(f.calls.length, 0);
});
