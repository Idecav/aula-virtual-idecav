const assert = require("node:assert/strict");

if (process.env.AULA_DISPOSABLE_EMULATOR !== "1" ||
    !/^127\.0\.0\.1:\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST || "")) {
  throw new Error("Run only with AULA_DISPOSABLE_EMULATOR=1 and an isolated local FIRESTORE_EMULATOR_HOST.");
}
const project = "demo-aula";
const root = `http://${process.env.FIRESTORE_EMULATOR_HOST}/v1/projects/${project}/databases/(default)/documents`;
const resource = `projects/${project}/databases/(default)/documents`;
const token = uid => {
  const encoded = value => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  return `${encoded({ alg: "none", typ: "JWT" })}.${encoded({
    iss: `https://securetoken.google.com/${project}`, aud: project, sub: uid, user_id: uid,
    iat: now, exp: now + 3600, email: `${uid}@example.test`,
    firebase: { sign_in_provider: "password" }
  })}.`;
};
const value = item => {
  if (item === null) return { nullValue: null };
  if (typeof item === "boolean") return { booleanValue: item };
  if (typeof item === "string") return { stringValue: item };
  if (typeof item === "number") return Number.isInteger(item) ? { integerValue: String(item) } : { doubleValue: item };
  if (Array.isArray(item)) return { arrayValue: { values: item.map(value) } };
  if (item.timestampValue) return item;
  return { mapValue: { fields: Object.fromEntries(Object.entries(item).map(([key, item]) => [key, value(item)])) } };
};
async function request(method, url, uid, payload) {
  const response = await fetch(url, {
    method, headers: { Authorization: `Bearer ${uid === "owner" ? uid : token(uid)}`, "Content-Type": "application/json" },
    body: payload ? JSON.stringify(payload) : undefined,
    signal: AbortSignal.timeout(10000)
  });
  return { status: response.status, body: await response.json() };
}
const write = (path, uid, fields, transforms = [], update = false) => request("POST", `${root}:commit`, uid, {
  writes: [{
    update: { name: `${resource}/${path}`, fields: Object.fromEntries(Object.entries(fields).map(([key, item]) => [key, value(item)])) },
    ...(update ? { updateMask: { fieldPaths: Object.keys(fields) } } : {}),
    updateTransforms: transforms.map(fieldPath => ({ fieldPath, setToServerValue: "REQUEST_TIME" }))
  }]
});
async function expect(label, result, allowed) {
  assert.equal(allowed ? result.status < 300 : result.status === 403, true, `${label}: ${JSON.stringify(result)}`);
  console.log(`${label}: OK`);
}

async function main() {
  const base = "courses/rules-exam";
  const exam = `${base}/exams/sample`;
  await expect("Limpiar intento de prueba anterior", await request("DELETE", `${root}/${exam}/attempts/exam-student`, "owner"), true);
  const version = { questionCount: 2, timeLimit: 30, durationMillis: 30 * 60000, questions: [{ question: "Uno", options: ["A", "B"] }, { question: "Dos", options: ["C", "D"] }] };
  for (const [path, fields] of [
    ["users/exam-admin", { role: "admin" }],
    ["users/exam-student", { role: "student" }],
    ["users/exam-other", { role: "student" }],
    [base, { title: "Curso", published: true }],
    [`${base}/enrollments/exam-student`, { userId: "exam-student" }],
    [exam, { published: true, version: "v1", questionCount: 2 }],
    [`${exam}/versions/v1`, version],
    [`${exam}/versions/old`, version],
    [`${base}/quizzes/sample`, { questions: [{ ...version.questions[0], answer: 1 }] }],
    [`${base}/quizzes/sample/keys/v1`, { questions: [{ ...version.questions[0], answer: 1 }, { ...version.questions[1], answer: 0 }] }]
  ]) await expect(`Preparar ${path}`, await write(path, "owner", fields), true);

  await expect("Alumno lee preguntas publicadas", await request("GET", `${root}/${exam}/versions/v1`, "exam-student"), true);
  await expect("Alumno no lee prueba privada", await request("GET", `${root}/${base}/quizzes/sample`, "exam-student"), false);
  await expect("Alumno no lee respuestas correctas", await request("GET", `${root}/${base}/quizzes/sample/keys/v1`, "exam-student"), false);
  await expect("Alumno no modifica preguntas", await write(`${exam}/versions/v1`, "exam-student", { ...version, questions: [] }), false);
  await expect("Sin inscripción no lee preguntas", await request("GET", `${root}/${exam}/versions/v1`, "exam-other"), false);

  const attempt = `${exam}/attempts/exam-student`;
  const fields = { userId: "exam-student", version: "v1", questionCount: 2, submittedAt: null, answers: [] };
  await expect("Impedir nota al iniciar", await write(attempt, "exam-student", { ...fields, score: 2 }, ["startedAt"]), false);
  await expect("Impedir iniciar versión antigua", await write(attempt, "exam-student", { ...fields, version: "old" }, ["startedAt"]), false);
  await expect("Impedir suplantación", await write(attempt, "exam-other", { ...fields, userId: "exam-other" }, ["startedAt"]), false);
  await expect("Iniciar intento con hora del servidor", await write(attempt, "exam-student", fields, ["startedAt"]), true);
  await expect("Impedir reiniciar el reloj", await write(attempt, "exam-student", fields, ["startedAt"]), false);
  await expect("Impedir alterar versión", await write(attempt, "exam-student", { version: "old" }, [], true), false);
  await expect("Impedir autocalificación", await write(attempt, "exam-student", { score: 2 }, [], true), false);
  await expect("Impedir respuestas incompletas", await write(attempt, "exam-student", { answers: [1] }, ["submittedAt"], true), false);
  await expect("Impedir respuestas sin índices válidos", await write(attempt, "exam-student", { answers: [1, "0"] }, ["submittedAt"], true), false);
  await expect("Guardar respuestas sin nota", await write(attempt, "exam-student", { answers: [1, 0] }, ["submittedAt"], true), true);
  await expect("Impedir segunda entrega", await write(attempt, "exam-student", { answers: [0, 0] }, ["submittedAt"], true), false);
  await expect("Impedir leer entrega ajena", await request("GET", `${root}/${attempt}`, "exam-other"), false);
  await expect("Administrador guarda nota", await write(attempt, "exam-admin", { score: 2, gradedBy: "exam-admin" }, ["gradedAt"], true), true);
  const result = await request("GET", `${root}/${attempt}`, "exam-student");
  await expect("Alumno consulta su nota", result, true);
  assert.equal(result.body.fields.score.integerValue, "2");
  assert.equal(result.body.fields.questions, undefined);
  await expect("Impedir borrar intento", await request("DELETE", `${root}/${attempt}`, "exam-student"), false);
  await expect("Administrador habilita otro intento", await request("DELETE", `${root}/${attempt}`, "exam-admin"), true);

  await expect("Preparar tiempo de intento migrado", await write(`${exam}/versions/v1`, "owner", { ...version, timeLimit: 30.123, durationMillis: Math.round(30.123 * 60000) }), true);
  await expect("Preparar intento anterior vigente", await write(attempt, "owner", {
    ...fields, startedAt: { timestampValue: new Date(Date.now() - 60000).toISOString() }
  }), true);
  await expect("Conservar plazo de intento anterior", await write(attempt, "exam-student", { answers: [1, 0] }, ["submittedAt"], true), true);
  await expect("Preparar intento vencido", await write(attempt, "owner", {
    ...fields, startedAt: { timestampValue: new Date(Date.now() - 31 * 60000).toISOString() }
  }), true);
  await expect("Impedir entrega fuera del tiempo", await write(attempt, "exam-student", { answers: [1, 0] }, ["submittedAt"], true), false);
  await expect("Administrador oculta prueba", await write(exam, "exam-admin", { published: false }, [], true), true);
  await expect("Impedir leer preguntas retiradas", await request("GET", `${root}/${exam}/versions/v1`, "exam-student"), false);
  const curriculum = { title: "Malla con formato", body: "a".repeat(6000), bodyHtml: `<strong>${"a".repeat(6000)}</strong>`, updatedBy: "exam-admin" };
  await expect("Administrador guarda malla larga con formato", await write("settings/curriculum", "exam-admin", curriculum, ["updatedAt"]), true);
  await expect("Alumno lee la malla con formato", await request("GET", `${root}/settings/curriculum`, "exam-student"), true);
  await expect("Alumno no modifica la malla", await write("settings/curriculum", "exam-student", { ...curriculum, updatedBy: "exam-student" }, ["updatedAt"]), false);
  await expect("Impedir malla que supera 10000 caracteres", await write("settings/curriculum", "exam-admin", { ...curriculum, body: "a".repeat(10001) }, ["updatedAt"]), false);
  await expect("Impedir HTML demasiado extenso", await write("settings/curriculum", "exam-admin", { ...curriculum, bodyHtml: "a".repeat(200001) }, ["updatedAt"]), false);
  console.log("Firestore exam rules tests passed.");
}

const watchdog = setTimeout(() => { throw new Error("Firestore rules test timed out."); }, 60000);
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => clearTimeout(watchdog));
