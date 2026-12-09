const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");

const project = "demo-idecav-security";
const port = process.env.FIRESTORE_TEST_PORT || "8187";
if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) throw new Error("Puerto de emulador no válido.");
const root = `http://127.0.0.1:${port}/v1/projects/${project}/databases/(default)/documents`;
const seconds = Math.floor(Date.now() / 1000);
const string = value => ({ stringValue: value });
const bool = value => ({ booleanValue: value });
const integer = value => ({ integerValue: String(value) });
const token = (uid, authTime = seconds) => {
  const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "none", typ: "JWT" })}.${encode({
    iss: `https://securetoken.google.com/${project}`, aud: project, sub: uid, user_id: uid,
    iat: seconds, exp: seconds + 3600, auth_time: authTime, email: `${uid}@example.test`, firebase: { sign_in_provider: "password" }
  })}.`;
};
async function request(path, { uid, authTime, fields, owner = false } = {}) {
  const url = new URL(`${root}/${path}`);
  const headers = { Authorization: `Bearer ${owner ? "owner" : token(uid, authTime)}` };
  if (fields) {
    headers["Content-Type"] = "application/json";
    if (!owner) for (const key of Object.keys(fields)) url.searchParams.append("updateMask.fieldPaths", key);
  }
  const response = await fetch(url, {
    method: fields ? "PATCH" : "GET", headers, body: fields ? JSON.stringify({ fields }) : undefined
  });
  return { status: response.status, text: await response.text() };
}

test("reglas: roles, datos privados y suspensión", async () => {
  const profiles = {
    admin: { role: string("admin"), name: string("Admin") },
    teacher: { role: string("teacher"), name: string("Profesor") },
    student: { role: string("student"), name: string("Alumno") },
    other: { role: string("student"), name: string("Otro alumno") },
    suspended: { role: string("student"), name: string("Suspendido"), disabled: bool(true) },
    reactivated: { role: string("student"), name: string("Reactivado"), disabled: bool(false), authValidAfter: integer(seconds - 10) }
  };
  for (const [uid, fields] of Object.entries(profiles)) {
    const result = await request(`users/${uid}`, { owner: true, fields });
    assert.equal(result.status, 200, result.text);
  }
  const fixtures = {
    "courses/course": { title: string("Curso"), published: bool(true) },
    "courses/course/enrollments/student": { userId: string("student") },
    "courses/course/tasks/task": { title: string("Tarea") },
    "courses/course/tasks/task/submissions/other": { userId: string("other") },
    "paymentRequests/payment": { userId: string("student"), status: string("pending") }
  };
  for (const [path, fields] of Object.entries(fixtures)) {
    const result = await request(path, { owner: true, fields });
    assert.equal(result.status, 200, result.text);
  }
  const check = async (path, options, expected) => {
    const result = await request(path, options);
    assert.equal(result.status, expected, `${path}: ${result.text}`);
  };
  await check("users/student", { uid: "teacher" }, 200);
  await check("users/admin", { uid: "teacher" }, 403);
  await check("users/other", { uid: "student" }, 403);
  await check("users/student", { uid: "student" }, 200);
  await check("users/student", { uid: "teacher", fields: { name: string("Nombre editado") } }, 200);
  await check("users/student", { uid: "teacher", fields: { role: string("admin") } }, 403);
  await check("users/student", { uid: "teacher", fields: { accessAll: bool(true) } }, 403);
  await check("paymentRequests/payment", { uid: "teacher" }, 403);
  await check("paymentRequests/payment", { uid: "admin" }, 200);
  await check("courses/course/tasks/task", { uid: "teacher", fields: { title: string("Tarea editada") } }, 200);
  await check("courses/course/enrollments/other", { uid: "teacher", fields: { userId: string("other") } }, 403);
  await check("courses/course/tasks/task/submissions/other", { uid: "student" }, 403);
  await check("users/suspended", { uid: "suspended" }, 403);
  await check("users/reactivated", { uid: "reactivated", authTime: seconds - 60 }, 403);
  await check("users/reactivated", { uid: "reactivated", authTime: seconds }, 200);
  const query = async filtered => fetch(`${root}:runQuery`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token("teacher")}`, "Content-Type": "application/json" },
    body: JSON.stringify({ structuredQuery: {
      from: [{ collectionId: "users" }],
      ...(filtered ? { where: { fieldFilter: { field: { fieldPath: "role" }, op: "EQUAL", value: string("student") } } } : {})
    } })
  });
  const allowedQuery = await query(true);
  assert.equal(allowedQuery.status, 200, await allowedQuery.text());
  const deniedQuery = await query(false);
  assert.equal(deniedQuery.status, 403, await deniedQuery.text());
  const newUid = `new${randomUUID().replaceAll("-", "")}`;
  await check(`users/${newUid}`, { uid: newUid }, 404);
  const create = await fetch(`${root}:commit`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token(newUid)}`, "Content-Type": "application/json" },
    body: JSON.stringify({ writes: [{
      update: { name: `projects/${project}/databases/(default)/documents/users/${newUid}`, fields: {
        name: string("Nuevo"), email: string(`${newUid}@example.test`), role: string("student"),
        address: string("Dirección"), phone: string("123")
      } },
      updateTransforms: [{ fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" }]
    }] })
  });
  assert.equal(create.status, 200, await create.text());
});
