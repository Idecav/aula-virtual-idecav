const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { stripTypeScriptTypes } = require("node:module");
const { runInNewContext } = require("node:vm");
const path = require("node:path");

const source = readFileSync(path.join(__dirname, "..", "functions", "src", "index.ts"), "utf8")
  .replace(/^import .*;\r?\n/gm, "")
  .replace("export const classroomAccess", "const classroomAccess");
const javascript = stripTypeScriptTypes(source, { mode: "transform" });
const text = value => ({ stringValue: value });
const integer = value => ({ integerValue: String(value) });
const stamp = { timestampValue: "2026-01-01T00:00:00Z" };

function fixture() {
  const documents = {
    "users/admin": { name: text("Administrador"), role: text("admin"), email: text("admin@example.test") },
    "users/student": { name: text("Zoe"), role: text("student"), email: text("private@example.test"), phone: text("privado") },
    "users/other": { name: text("Ana"), role: text("student"), email: text("other-private@example.test"), address: text("privada") },
    "users/teacher": { name: text("Profesora"), role: text("teacher") },
    "courses/course": { title: text("Curso A"), published: { booleanValue: true } },
    "courses/course/enrollments/student": { userId: text("student") },
    "courses/course/tasks/task": { title: text("Ensayo") },
    "courses/course/tasks/task/submissions/student": { grade: integer(50) },
    "courses/course/tasks/task/submissions/other": { grade: integer(100) },
    "courses/course/exams/exam": { title: text("Prueba"), migrationComplete: { booleanValue: false } },
    "courses/course/exams/exam/attempts/student": { score: integer(2), questionCount: integer(4), submittedAt: stamp },
    "courses/course/quizzes/exam": { title: text("Prueba antigua") },
    "courses/course/quizzes/exam/attempts/student": { score: integer(4), submittedAt: stamp },
    "courses/course/quizzes/legacy": { title: text("Prueba histórica"), questions: { arrayValue: { values: [{}, {}] } } },
    "courses/course/quizzes/legacy/attempts/student": { score: integer(1), submittedAt: stamp },
    "courses/course2": { title: text("Curso B") },
    "courses/course2/enrollments/student": { userId: text("student") },
    "paymentRequests/paid": { userId: text("student"), status: text("paid"), scope: text("course"), courseId: text("course"), verifiedAt: stamp },
    "paymentRequests/private": { userId: text("other"), status: text("paid"), scope: text("all"), verifiedAt: stamp }
  };
  const accounts = {
    admin: { localId: "admin", email: "admin@example.test" },
    student: { localId: "student", email: "private@example.test" },
    other: { localId: "other", email: "other-private@example.test" },
    teacher: { localId: "teacher", email: "teacher@example.test" }
  };
  const calls = [];
  const makeDocument = key => ({ name: `projects/test/databases/(default)/documents/${key}`, fields: documents[key] });
  const response = (body, status = 200) => new Response(JSON.stringify(body), { status });
  async function fetchMock(input, options = {}) {
    const url = new URL(input);
    calls.push(`${options.method || "GET"} ${url.pathname}`);
    if (url.hostname === "metadata.google.internal") {
      assert.equal(options.headers["Metadata-Flavor"], "Google");
      return response({ access_token: "service-token", expires_in: 3600 });
    }
    if (url.hostname === "identitytoolkit.googleapis.com") {
      const body = JSON.parse(options.body);
      if (url.pathname.endsWith(":lookup")) {
        const found = accounts[body.localId[0]];
        return response({ users: found ? [found] : [] });
      }
      const found = accounts[body.localId];
      if (!found) return response({ error: { message: "USER_NOT_FOUND" } }, 404);
      if (body.email === "duplicate@example.test") return response({ error: { message: "EMAIL_EXISTS" } }, 409);
      if ("email" in body) found.email = body.email;
      if ("disableUser" in body) found.disabled = body.disableUser;
      if ("validSince" in body) found.validSince = body.validSince;
      return response({ localId: body.localId });
    }
    if (url.hostname === "firestore.googleapis.com") {
      const marker = "/documents";
      const key = decodeURIComponent(url.pathname.slice(url.pathname.indexOf(marker) + marker.length).replace(/^\//, ""));
      if (key === ":runQuery") {
        const query = JSON.parse(options.body).structuredQuery;
        const uid = query.where.fieldFilter.value.stringValue;
        return response(Object.keys(documents).filter(k => k.startsWith("paymentRequests/") && documents[k].userId?.stringValue === uid).map(k => ({ document: makeDocument(k) })));
      }
      if (options.method === "PATCH") {
        if (!documents[key]) return response({}, 404);
        Object.assign(documents[key], JSON.parse(options.body).fields);
        return response(makeDocument(key));
      }
      if (documents[key]) return response(makeDocument(key));
      const prefix = `${key}/`;
      const children = Object.keys(documents).filter(k => k.startsWith(prefix) && !k.slice(prefix.length).includes("/")).sort();
      if (children.length || !key.includes("/submissions/") && !key.includes("/attempts/") && !key.includes("/enrollments/")) {
        const start = Number(url.searchParams.get("pageToken") || 0);
        const limit = key === "users" ? 2 : 100;
        return response({ documents: children.slice(start, start + limit).map(makeDocument), nextPageToken: start + limit < children.length ? String(start + limit) : undefined });
      }
      return response({}, 404);
    }
    throw new Error(`Unexpected request: ${url.hostname}${url.pathname}`);
  }
  let handler;
  runInNewContext(javascript, {
    onRequest: (options, fn) => { handler = fn; return fn; },
    createRemoteJWKSet: () => ({}),
    jwtVerify: async token => {
      if (token === "invalid") throw new Error("invalid");
      const uid = token === "old-admin" ? "admin" : token === "old-other" ? "other" : token;
      return { payload: { sub: uid, auth_time: Math.floor(Date.now() / 1000) - (token.startsWith("old-") ? 600 : 0) } };
    },
    fetch: fetchMock, URL, URLSearchParams, Headers, Request, Response, AbortSignal, console
  });
  async function request(uid, body, origin = "http://localhost:8000", method = "POST") {
    let status = 200;
    let payload;
    const headers = {};
    await handler({ method, body, get: name => ({ authorization: `Bearer ${uid}`, origin })[name] }, {
      setHeader: (name, value) => { headers[name] = value; },
      status: code => { status = code; return { send: value => { payload = value; } }; }
    });
    return { status, body: payload ? JSON.parse(payload) : null, headers };
  }
  return { request, documents, accounts, calls };
}

test("el directorio solo devuelve nombres y fotos y calcula las notas propias sin duplicar intentos", async () => {
  const f = fixture();
  const first = await f.request("student", { action: "directory", pageToken: "" });
  assert.equal(first.status, 200);
  const next = await f.request("student", { action: "directory", pageToken: first.body.nextPageToken });
  assert.equal(next.status, 200);
  const students = [...first.body.students, ...next.body.students];
  assert.deepEqual(students.map(student => student.name).sort(), ["Ana", "Zoe"]);
  assert.ok(students.every(student => Object.keys(student).sort().join(",") === "id,name,photoUrl"));
  assert.equal(JSON.stringify(first.body).includes("private@example.test"), false);
  assert.equal(first.body.courses[0].paid, true);
  assert.equal(first.body.courses[0].taskSubmissions[0].grade, 50);
  assert.equal(first.body.courses[0].examAttempts.length, 2);
  assert.equal(first.body.courses[0].examAttempts[0].score, 2);
  assert.equal(first.body.courses[0].examAttempts[1].questionCount, 2);
  assert.equal(first.body.courses[1].paid, false);
  assert.equal(f.calls.some(call => call.includes("/submissions/other") || call.includes("/attempts/other")), false);
});

test("solo el administrador con sesión reciente puede modificar cuentas", async () => {
  const f = fixture();
  const update = { action: "account-update", uid: "other", email: "new@example.test", role: "teacher", disabled: true };
  assert.equal((await f.request("student", update)).status, 403);
  assert.equal((await f.request("teacher", update)).status, 403);
  assert.equal((await f.request("old-admin", update)).status, 403);
  assert.equal((await f.request("admin", { ...update, uid: "admin" })).status, 400);
  assert.equal((await f.request("invalid", update)).status, 401);
  assert.equal((await f.request("admin", update)).status, 200);
  assert.equal(f.accounts.other.disabled, true);
  assert.equal(f.accounts.other.email, "new@example.test");
  assert.equal(f.documents["users/other"].role.stringValue, "teacher");
  assert.equal(f.documents["users/other"].disabled.booleanValue, true);
  assert.equal((await f.request("other", { action: "directory" })).status, 403);
  assert.equal((await f.request("admin", { ...update, disabled: false })).status, 200);
  assert.equal(f.accounts.other.disabled, false);
  assert.equal(f.documents["users/other"].disabled.booleanValue, false);
  assert.equal((await f.request("old-other", { action: "directory" })).status, 403);
});

test("una sesión suspendida en Firestore tampoco puede consultar el directorio", async () => {
  const f = fixture();
  f.documents["users/student"].disabled = { booleanValue: true };
  assert.equal((await f.request("student", { action: "directory" })).status, 403);
});

test("el adaptador HTTP mantiene CORS y rechaza solicitudes inválidas", async () => {
  const f = fixture();
  const preflight = await f.request("student", undefined, "http://localhost:8000", "OPTIONS");
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers["access-control-allow-origin"], "http://localhost:8000");
  assert.equal((await f.request("student", { action: "directory" }, "https://example.test")).status, 403);
  assert.equal((await f.request("student", [])).status, 400);
  assert.equal((await f.request("student", null)).status, 400);
});

test("un pago para todos los cursos no revela cursos en borrador sin historial", async () => {
  const f = fixture();
  f.documents["paymentRequests/all"] = { userId: text("student"), status: text("paid"), scope: text("all"), verifiedAt: stamp };
  f.documents["courses/hidden"] = { title: text("Borrador privado"), published: { booleanValue: false } };
  const result = await f.request("student", { action: "directory" });
  assert.equal(result.status, 200);
  assert.equal(result.body.courses.some(course => course.title === "Borrador privado"), false);
  assert.equal(result.body.courses.find(course => course.id === "course2").paid, true);
});

test("un fallo durante la suspensión se informa y mantiene bloqueado el acceso hasta reconciliar", async () => {
  const f = fixture();
  const update = { action: "account-update", uid: "other", email: "duplicate@example.test", role: "student", disabled: true };
  assert.equal((await f.request("admin", update)).status, 502);
  assert.equal(f.documents["users/other"].disabled.booleanValue, true);
  assert.equal(!!f.accounts.other.disabled, false);
  assert.equal((await f.request("other", { action: "directory" })).status, 403);
  const state = await f.request("admin", { action: "account-read", uid: "other" });
  assert.equal(state.body.profileDisabled, true);
  assert.equal(state.body.disabled, false);
  assert.equal((await f.request("admin", { ...update, email: "other-private@example.test", disabled: false })).status, 200);
});
