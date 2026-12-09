import { onRequest } from "firebase-functions/v2/https";
import { createRemoteJWKSet, jwtVerify } from "jose";

const PROJECT = "aula-virtual-idecav";
const FIRESTORE = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;
const IDENTITY = "https://identitytoolkit.googleapis.com/v1/projects/" + PROJECT;
const KEYS = createRemoteJWKSet(new URL("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"));
const ORIGINS = new Set([
  "https://idecav.github.io", "https://aula-virtual-idecav.web.app",
  "https://aula-virtual-idecav.firebaseapp.com", "http://localhost:4173",
  "http://127.0.0.1:4173", "http://localhost:8000", "http://127.0.0.1:8000"
]);

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

type Value = {
  stringValue?: string;
  integerValue?: string;
  doubleValue?: number;
  booleanValue?: boolean;
  timestampValue?: string;
  nullValue?: string | null;
  arrayValue?: { values?: Value[] };
};
type Document = { name: string; fields?: Record<string, Value> };
type Account = { localId: string; email?: string; disabled?: boolean; validSince?: string };

function headers(origin: string | null) {
  const result = new Headers({
    "Content-Type": "application/json",
    "Access-Control-Allow-Headers": "authorization, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Max-Age": "86400"
  });
  if (origin && ORIGINS.has(origin)) result.set("Access-Control-Allow-Origin", origin);
  return result;
}

function id(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) {
    throw new HttpError(400, "El identificador de usuario no es válido.");
  }
  return value;
}
function string(doc: Document | null, key: string): string {
  return doc?.fields?.[key]?.stringValue ?? "";
}
function number(doc: Document | null, key: string): number | undefined {
  const value = doc?.fields?.[key];
  if (!value || value.nullValue !== undefined) return undefined;
  const result = value.integerValue !== undefined ? Number(value.integerValue) : value.doubleValue;
  if (typeof result !== "number" || !Number.isFinite(result)) throw new HttpError(500, "Se encontró una calificación inválida.");
  return result;
}
function bool(doc: Document | null, key: string): boolean {
  return doc?.fields?.[key]?.booleanValue === true;
}
function documentId(doc: Document): string {
  return decodeURIComponent(doc.name.split("/").pop() || "");
}
function arraySize(doc: Document | null, key: string): number {
  return doc?.fields?.[key]?.arrayValue?.values?.length ?? 0;
}
function pathUrl(path: string): string {
  return `${FIRESTORE}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

let cachedToken: { value: string; expires: number } | null = null;
async function serviceToken(): Promise<string> {
  if (cachedToken && cachedToken.expires > Date.now() + 60000) return cachedToken.value;
  const response = await fetch("http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token", {
    headers: { "Metadata-Flavor": "Google" }, signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) throw new HttpError(503, "No se pudo obtener la identidad del servidor en Google.");
  const result = await response.json();
  if (typeof result.access_token !== "string" || !result.access_token ||
      typeof result.expires_in !== "number" || !Number.isFinite(result.expires_in) || result.expires_in <= 0) {
    throw new HttpError(503, "Google devolvió una autorización incompleta.");
  }
  cachedToken = { value: result.access_token, expires: Date.now() + result.expires_in * 1000 };
  return cachedToken.value;
}

async function firestoreGet(path: string, token: string): Promise<Document | null> {
  const response = await fetch(pathUrl(path), { headers: { Authorization: `Bearer ${token}` } });
  if (response.status === 404) return null;
  if (!response.ok) throw new HttpError(502, "No se pudieron consultar los datos del aula.");
  return await response.json() as Document;
}
async function firestoreList(path: string, token: string, pageToken = "", pageSize = 100): Promise<{ documents: Document[]; nextPageToken?: string }> {
  const url = new URL(pathUrl(path));
  url.searchParams.set("pageSize", String(pageSize));
  if (pageToken) url.searchParams.set("pageToken", pageToken);
  const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!response.ok) throw new HttpError(502, "No se pudo consultar la lista del aula.");
  const result = await response.json();
  return { documents: result.documents || [], nextPageToken: result.nextPageToken };
}
async function allDocuments(path: string, token: string): Promise<Document[]> {
  const result: Document[] = [];
  let pageToken = "";
  do {
    const page = await firestoreList(path, token, pageToken);
    result.push(...page.documents);
    pageToken = page.nextPageToken || "";
  } while (pageToken);
  return result;
}
async function ownPayments(uid: string, token: string): Promise<Document[]> {
  const response = await fetch(`${FIRESTORE}:runQuery`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ structuredQuery: {
      from: [{ collectionId: "paymentRequests" }],
      where: { fieldFilter: { field: { fieldPath: "userId" }, op: "EQUAL", value: { stringValue: uid } } }
    } })
  });
  if (!response.ok) throw new HttpError(502, "No se pudieron consultar tus pagos.");
  const result = await response.json() as { document?: Document }[];
  return result.flatMap(item => item.document ? [item.document] : []);
}
async function patchProfile(uid: string, fields: Record<string, Value>, token: string): Promise<void> {
  const url = new URL(pathUrl(`users/${uid}`));
  for (const key of Object.keys(fields)) url.searchParams.append("updateMask.fieldPaths", key);
  url.searchParams.set("currentDocument.exists", "true");
  const response = await fetch(url, {
    method: "PATCH", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ fields })
  });
  if (!response.ok) throw new HttpError(502, "No se pudo actualizar el perfil en Firestore.");
}
async function identity(method: "lookup" | "update", body: object, token: string): Promise<Record<string, unknown>> {
  const response = await fetch(`${IDENTITY}/accounts:${method}`, {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  const result = await response.json();
  if (!response.ok) {
    const message = result.error?.message;
    if (message === "EMAIL_EXISTS") throw new HttpError(409, "Ese correo ya pertenece a otra cuenta.");
    if (message === "INVALID_EMAIL") throw new HttpError(400, "El correo no es válido.");
    if (message === "USER_NOT_FOUND") throw new HttpError(404, "La cuenta de Firebase Authentication no existe.");
    throw new HttpError(502, "No se pudo consultar o actualizar Firebase Authentication.");
  }
  return result;
}
async function account(uid: string, token: string): Promise<Account> {
  const result = await identity("lookup", { localId: [uid] }, token);
  const users = result.users as Account[] | undefined;
  if (!users?.length) throw new HttpError(404, "La cuenta de Firebase Authentication no existe.");
  if (users[0].localId !== uid) throw new HttpError(502, "Firebase devolvió una cuenta inesperada.");
  return users[0];
}

async function authenticate(request: Request, token: string): Promise<{ uid: string; role: string; authTime: number }> {
  const match = /^Bearer\s+([^\s]+)$/i.exec(request.headers.get("authorization") || "");
  if (!match) throw new HttpError(401, "Inicia sesión nuevamente.");
  let payload;
  try {
    ({ payload } = await jwtVerify(match[1], KEYS, {
      issuer: `https://securetoken.google.com/${PROJECT}`, audience: PROJECT, algorithms: ["RS256"]
    }));
  } catch {
    throw new HttpError(401, "La sesión de Firebase no es válida.");
  }
  const uid = id(payload.sub);
  const [user, profile] = await Promise.all([account(uid, token), firestoreGet(`users/${uid}`, token)]);
  const authTime = payload.auth_time;
  const validSince = user.validSince === undefined ? 0 : Number(user.validSince);
  const profileValidAfter = profile?.fields?.authValidAfter?.integerValue === undefined
    ? 0 : Number(profile.fields.authValidAfter.integerValue);
  if (user.disabled || bool(profile, "disabled") || typeof authTime !== "number" ||
      !Number.isFinite(validSince) || !Number.isFinite(profileValidAfter) ||
      authTime < validSince || authTime < profileValidAfter) {
    throw new HttpError(403, "La cuenta está suspendida o la sesión ya no es válida.");
  }
  const role = string(profile, "role");
  if (!["student", "teacher", "admin"].includes(role)) throw new HttpError(403, "No se pudo confirmar tu rol.");
  return { uid, role, authTime };
}

async function ownGrades(uid: string, token: string) {
  const [courses, requests] = await Promise.all([
    allDocuments("courses", token), ownPayments(uid, token)
  ]);
  const paid = requests.filter(request => string(request, "userId") === uid &&
    string(request, "status") === "paid" && !!request.fields?.verifiedAt?.timestampValue);
  const coversAll = paid.some(request => string(request, "scope") === "all");
  const results = [];
  for (const course of courses) {
    const courseId = documentId(course);
    const base = `courses/${courseId}`;
    const [enrollment, tasks, exams, quizzes] = await Promise.all([
      firestoreGet(`${base}/enrollments/${uid}`, token),
      allDocuments(`${base}/tasks`, token),
      allDocuments(`${base}/exams`, token),
      allDocuments(`${base}/quizzes`, token)
    ]);
    const taskSubmissions = [];
    for (const task of tasks) {
      const submission = await firestoreGet(`${base}/tasks/${documentId(task)}/submissions/${uid}`, token);
      if (submission) taskSubmissions.push({ id: uid, title: string(task, "title"), grade: number(submission, "grade") });
    }
    const examAttempts = [];
    const currentIds = new Set<string>();
    for (const exam of exams) {
      const examId = documentId(exam);
      const attempt = await firestoreGet(`${base}/exams/${examId}/attempts/${uid}`, token);
      if (attempt) {
        currentIds.add(examId);
        examAttempts.push({ id: uid, title: string(exam, "title"), score: number(attempt, "score"),
          questionCount: number(attempt, "questionCount"), submittedAt: !!attempt.fields?.submittedAt?.timestampValue });
      }
    }
    for (const quiz of quizzes) {
      const quizId = documentId(quiz);
      const current = exams.find(exam => documentId(exam) === quizId);
      if (bool(current || null, "migrationComplete") || currentIds.has(quizId)) continue;
      const attempt = await firestoreGet(`${base}/quizzes/${quizId}/attempts/${uid}`, token);
      if (attempt) examAttempts.push({ id: uid, title: string(quiz, "title"), score: number(attempt, "score"),
        questionCount: attempt.fields?.questions?.arrayValue ? arraySize(attempt, "questions") : arraySize(quiz, "questions"),
        submittedAt: !!attempt.fields?.submittedAt?.timestampValue });
    }
    const hasHistory = !!enrollment || taskSubmissions.length > 0 || examAttempts.length > 0;
    const paidCourse = (coversAll && (bool(course, "published") || hasHistory)) ||
      paid.some(request => string(request, "scope") === "course" && string(request, "courseId") === courseId);
    if (paidCourse || enrollment || taskSubmissions.length || examAttempts.length) {
      results.push({ id: courseId, title: string(course, "title") || "Curso sin título", paid: paidCourse,
        enrolled: !!enrollment, taskSubmissions, examAttempts });
    }
  }
  return results;
}

async function directory(uid: string, role: string, body: Record<string, unknown>, token: string) {
  const pageToken = body.pageToken;
  if (pageToken !== undefined && (typeof pageToken !== "string" || pageToken.length > 2000)) throw new HttpError(400, "La página solicitada no es válida.");
  const page = await firestoreList("users", token, pageToken as string || "", 30);
  const students = page.documents.filter(user => string(user, "role") === "student" && !bool(user, "disabled")).map(user => {
    const photo = string(user, "photoUrl");
    return { id: documentId(user), name: string(user, "name"),
      photoUrl: photo.length <= 200000 && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(photo) ? photo : "" };
  });
  return { students, nextPageToken: page.nextPageToken || "", courses: !pageToken && role === "student" ? await ownGrades(uid, token) : [] };
}

async function manageAccount(actor: string, body: Record<string, unknown>, token: string) {
  const uid = id(body.uid);
  if (uid === actor) throw new HttpError(400, "Gestiona tu propia cuenta desde tu perfil.");
  const [user, profile] = await Promise.all([account(uid, token), firestoreGet(`users/${uid}`, token)]);
  if (!profile) throw new HttpError(404, "El perfil del usuario no existe.");
  if (body.action === "account-read") return { email: user.email || "", disabled: !!user.disabled, profileDisabled: bool(profile, "disabled"), role: string(profile, "role") };
  const email = body.email;
  const role = body.role;
  const disabled = body.disabled;
  if (typeof email !== "string" || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      !["student", "teacher", "admin"].includes(String(role)) || typeof disabled !== "boolean") {
    throw new HttpError(400, "Revisa el correo, el rol y el estado de la cuenta.");
  }
  const changes: Record<string, unknown> = { localId: uid };
  if (email !== user.email) { changes.email = email; changes.emailVerified = false; }
  if (disabled !== !!user.disabled) changes.disableUser = disabled;
  let profileSuspended = false;
  if (disabled && !bool(profile, "disabled")) {
    const validAfter = Math.floor(Date.now() / 1000) + 1;
    await patchProfile(uid, { disabled: { booleanValue: true }, authValidAfter: { integerValue: String(validAfter) } }, token);
    changes.validSince = String(validAfter);
    profileSuspended = true;
  }
  try {
    if (Object.keys(changes).length > 1) await identity("update", changes, token);
    await patchProfile(uid, {
      email: { stringValue: email }, role: { stringValue: String(role) }, disabled: { booleanValue: disabled }
    }, token);
  } catch (error) {
    if (profileSuspended || Object.keys(changes).length > 1) {
      throw new HttpError(502, "La actualización pudo quedar incompleta. Vuelve a abrir la cuenta, comprueba los datos e inténtalo de nuevo.");
    }
    throw error;
  }
  return { updated: true };
}

async function handleClassroomRequest(request: Request): Promise<Response> {
  const origin = request.headers.get("origin");
  const responseHeaders = headers(origin);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: responseHeaders });
  try {
    if (origin && !ORIGINS.has(origin)) throw new HttpError(403, "El origen no está autorizado.");
    if (request.method !== "POST") throw new HttpError(405, "Método no permitido.");
    let body: Record<string, unknown>;
    try {
      const parsed = await request.json();
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid body");
      body = parsed as Record<string, unknown>;
    } catch {
      throw new HttpError(400, "La solicitud no tiene un formato válido.");
    }
    const token = await serviceToken();
    const user = await authenticate(request, token);
    let result;
    if (body.action === "directory") result = await directory(user.uid, user.role, body, token);
    else if (body.action === "account-read" || body.action === "account-update") {
      if (user.role !== "admin") throw new HttpError(403, "Solo el administrador puede gestionar el acceso.");
      if (body.action === "account-update" && (user.authTime > Date.now() / 1000 + 60 || Date.now() / 1000 - user.authTime > 300)) {
        throw new HttpError(403, "Para cambiar cuentas, cierra sesión y vuelve a entrar como administrador.");
      }
      result = await manageAccount(user.uid, body, token);
    } else throw new HttpError(400, "La operación solicitada no es válida.");
    return new Response(JSON.stringify(result), { headers: responseHeaders });
  } catch (error) {
    if (!(error instanceof HttpError)) console.error("Error en el servicio de cuentas y directorio.", error);
    const status = error instanceof HttpError ? error.status : 500;
    const message = error instanceof HttpError ? error.message : "No se pudo completar la operación.";
    return new Response(JSON.stringify({ error: message }), { status, headers: responseHeaders });
  }
}

export const classroomAccess = onRequest({
  region: "us-central1",
  invoker: "public",
  serviceAccount: `classroom-access@${PROJECT}.iam.gserviceaccount.com`,
  timeoutSeconds: 120
}, async (req, res) => {
  const request = new Request("https://classroom-access.internal/", {
    method: req.method,
    headers: {
      origin: req.get("origin") || "",
      authorization: req.get("authorization") || ""
    },
    body: req.method === "POST" ? JSON.stringify(req.body) : undefined
  });
  const response = await handleClassroomRequest(request);
  response.headers.forEach((value, key) => res.setHeader(key, value));
  res.status(response.status).send(await response.text());
});
