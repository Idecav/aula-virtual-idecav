const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { runInNewContext } = require("node:vm");
const path = require("node:path");

const source = readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
const urlHelper = source.slice(source.indexOf("function isOracleStorageUrl("), source.indexOf("async function publicCertificateUrl("));
const uploadHelper = source.slice(source.indexOf("async function uploadCertificate("), source.indexOf("async function requestClassroomAccess("));

function fixture(upload, ok = true) {
  const requests = [];
  const context = {
    URL, FormData, Blob, Object, Array, Error,
    requestAssignmentFile: async request => { requests.push(request); return upload; },
    fetch: async (url, options) => { requests.push({ url, options }); return { ok, status: ok ? 200 : 403 }; },
    supabaseClient: { storage: { from: () => ({ uploadToSignedUrl: async (...args) => { requests.push(args); return { error: null }; } }) } }
  };
  runInNewContext(`${urlHelper}\n${uploadHelper}`, context);
  return { ...context, requests };
}

test("solo se aceptan URL HTTPS del bucket Oracle previsto", () => {
  const f = fixture({});
  const host = "https://testnamespace.compat.objectstorage.sa-santiago-1.oraclecloud.com";
  assert.equal(f.isOracleStorageUrl(new URL(`${host}/idecav-archivos/a`)), true);
  for (const value of [
    `http://${new URL(host).host}/idecav-archivos/a`,
    `${host}.example.com/idecav-archivos/a`,
    `${host}/otro-bucket/a`,
    `https://user@${new URL(host).host}/idecav-archivos/a`
  ]) assert.equal(f.isOracleStorageUrl(new URL(value)), false);
});

test("una carga Oracle envía los campos firmados y propaga fallos", async () => {
  const upload = {
    provider: "oracle", path: "certificates/12345678K/a.pdf",
    url: "https://testnamespace.compat.objectstorage.sa-santiago-1.oraclecloud.com/idecav-archivos",
    fields: { key: "certificates/12345678K/a.pdf", policy: "signed-policy" }
  };
  const file = new Blob(["document"], { type: "application/pdf" });
  file.name = "a.pdf";
  const f = fixture(upload);
  const result = await f.uploadCertificate("12345678K", file);
  assert.equal(result.provider, "oracle");
  assert.equal(f.requests[0].supportsOracle, true);
  assert.equal(f.requests[1].options.body.get("key"), upload.path);
  assert.equal(f.requests[1].options.body.get("policy"), "signed-policy");
  assert.equal(f.requests[1].options.credentials, "omit");
  await assert.rejects(() => fixture(upload, false).uploadCertificate("12345678K", file), /HTTP 403/);
});

test("el cliente antiguo de Supabase conserva la ruta de carga", async () => {
  const f = fixture({ path: "certificates/12345678K/a.pdf", token: "token", contentType: "application/pdf" });
  const file = new Blob(["document"], { type: "application/pdf" });
  file.name = "a.pdf";
  const result = await f.uploadCertificate("12345678K", file);
  assert.equal(result.provider, "supabase");
  assert.equal(f.requests[1][1], "token");
});
