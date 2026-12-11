import { createClient } from "npm:@supabase/supabase-js@2.49.1";
import { createRemoteJWKSet, jwtVerify } from "npm:jose@5.9.6";
import { S3Client, GetObjectCommand } from "npm:@aws-sdk/client-s3@3.750.0";
import { createPresignedPost } from "npm:@aws-sdk/s3-presigned-post@3.750.0";
import { getSignedUrl } from "npm:@aws-sdk/s3-request-presigner@3.750.0";

const FIREBASE_PROJECT_ID = "aula-virtual-idecav";
const BUCKET = "entregas-alumnos";
const MATERIAL_ROOT = "course-materials";
const CERTIFICATE_ROOT = "certificates";
const RUT_KEY = /^[0-9]{7,8}[0-9K]$/;
const MAX_FILE_SIZE = 20 * 1024 * 1024;
const SIGNED_URL_SECONDS = 60;
const ORACLE_REGION = "sa-santiago-1";
const ORACLE_BUCKET = "idecav-archivos";
const FIRESTORE_ROOT = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents`;
const FIREBASE_ISSUER = `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`;
const FIREBASE_KEYS = createRemoteJWKSet(
  new URL("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com")
);
const ALLOWED_ORIGINS = new Set([
  "https://idecav.github.io",
  "https://aula-virtual-idecav.web.app",
  "https://aula-virtual-idecav.firebaseapp.com",
  "http://localhost:4173",
  "http://127.0.0.1:4173"
]);
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_SECRET_KEY");
const SUPABASE_URL = Deno.env.get("SUPABASE_URL");

if (!SUPABASE_URL || !SERVICE_KEY) {
  throw new Error("Supabase server credentials are not configured.");
}

const storageAdmin = createClient(SUPABASE_URL, SERVICE_KEY, {
  auth: { autoRefreshToken: false, persistSession: false }
});

function oracleStorage() {
  const namespace = Deno.env.get("ORACLE_NAMESPACE");
  const accessKeyId = Deno.env.get("ORACLE_ACCESS_KEY_ID");
  const secretAccessKey = Deno.env.get("ORACLE_SECRET_ACCESS_KEY");
  if (!namespace || !/^[a-z0-9]+$/.test(namespace) || !accessKeyId || !secretAccessKey) {
    throw new Error("Oracle Object Storage credentials or namespace are not configured.");
  }
  return new S3Client({
    region: ORACLE_REGION,
    endpoint: `https://${namespace}.compat.objectstorage.${ORACLE_REGION}.oraclecloud.com`,
    forcePathStyle: true,
    credentials: { accessKeyId, secretAccessKey }
  });
}

class HttpError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type FirestoreDocument = {
  fields?: Record<string, { stringValue?: string }>;
};

function headersFor(origin: string | null) {
  const headers = new Headers({
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Max-Age": "86400",
    "Content-Type": "application/json"
  });
  if (origin && ALLOWED_ORIGINS.has(origin)) headers.set("Access-Control-Allow-Origin", origin);
  return headers;
}

function jsonResponse(request: Request, body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: headersFor(request.headers.get("origin"))
  });
}

function firestoreUrl(documentPath: string) {
  const encodedPath = documentPath.split("/").map(encodeURIComponent).join("/");
  return `${FIRESTORE_ROOT}/${encodedPath}`;
}

function stringField(document: FirestoreDocument, name: string) {
  const value = document.fields?.[name];
  return typeof value?.stringValue === "string" ? value.stringValue : "";
}

async function getFirestoreDocument(documentPath: string, token?: string): Promise<FirestoreDocument | null> {
  const response = await fetch(firestoreUrl(documentPath), {
    headers: token ? { Authorization: `Bearer ${token}` } : {}
  });
  if (response.status === 404) return null;
  if (!response.ok) {
    console.error(`Firestore returned HTTP ${response.status} for ${documentPath}.`);
    throw new HttpError(
      response.status === 403 ? 403 : 502,
      response.status === 403
        ? "Firebase no autorizó comprobar este perfil o entrega. Revisa las reglas de Firestore."
        : "No se pudo comprobar el perfil o la entrega en Firebase."
    );
  }
  return await response.json() as FirestoreDocument;
}

async function authenticate(request: Request) {
  const authorization = request.headers.get("authorization") || "";
  const tokenMatch = /^Bearer\s+([^\s]+)$/i.exec(authorization);
  if (!tokenMatch) throw new HttpError(401, "Inicia sesión para acceder a las entregas.");

  let payload;
  try {
    ({ payload } = await jwtVerify(tokenMatch[1], FIREBASE_KEYS, {
      issuer: FIREBASE_ISSUER,
      audience: FIREBASE_PROJECT_ID
    }));
  } catch (error) {
    console.error("Firebase ID token verification failed.", error);
    throw new HttpError(401, "La sesión de Firebase no es válida. Vuelve a iniciar sesión.");
  }

  const uid = typeof payload.sub === "string" ? payload.sub : "";
  if (!uid || uid.length > 128) throw new HttpError(401, "La sesión de Firebase no es válida.");

  const profile = await getFirestoreDocument(`users/${uid}`, tokenMatch[1]);
  const role = profile ? stringField(profile, "role") : "";
  if (!["admin", "teacher", "student"].includes(role)) {
    throw new HttpError(403, "No se pudo confirmar tu rol en el aula.");
  }
  return { uid, role, token: tokenMatch[1] };
}

function requireDocumentId(value: unknown, label: string) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) {
    throw new HttpError(400, `${label} no es válido.`);
  }
  return value;
}

function chileDateKey() {
  const values = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Santiago",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).formatToParts(new Date()).map(part => [part.type, part.value])
  );
  return `${values.year}-${values.month}-${values.day}`;
}

const FILE_TYPES: Record<string, { contentType: string; aliases: string[] }> = {
  ".jpg": { contentType: "image/jpeg", aliases: ["image/jpeg"] },
  ".jpeg": { contentType: "image/jpeg", aliases: ["image/jpeg"] },
  ".png": { contentType: "image/png", aliases: ["image/png"] },
  ".webp": { contentType: "image/webp", aliases: ["image/webp"] },
  ".gif": { contentType: "image/gif", aliases: ["image/gif"] },
  ".heic": { contentType: "image/heic", aliases: ["image/heic"] },
  ".heif": { contentType: "image/heif", aliases: ["image/heif"] },
  ".pdf": { contentType: "application/pdf", aliases: ["application/pdf"] },
  ".doc": { contentType: "application/msword", aliases: ["application/msword"] },
  ".docx": {
    contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    aliases: ["application/vnd.openxmlformats-officedocument.wordprocessingml.document"]
  },
  ".odt": { contentType: "application/vnd.oasis.opendocument.text", aliases: ["application/vnd.oasis.opendocument.text"] },
  ".rtf": { contentType: "application/rtf", aliases: ["application/rtf", "text/rtf"] },
  ".txt": { contentType: "text/plain", aliases: ["text/plain"] },
  ".xls": { contentType: "application/vnd.ms-excel", aliases: ["application/vnd.ms-excel"] },
  ".xlsx": {
    contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    aliases: ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"]
  },
  ".ppt": { contentType: "application/vnd.ms-powerpoint", aliases: ["application/vnd.ms-powerpoint"] },
  ".pptx": {
    contentType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    aliases: ["application/vnd.openxmlformats-officedocument.presentationml.presentation"]
  }
};

function validateFile(fileName: unknown, fileType: unknown, fileSize: unknown) {
  if (typeof fileName !== "string" || fileName.length < 1 || fileName.length > 255) {
    throw new HttpError(400, "El nombre del archivo no es válido.");
  }
  if (!Number.isSafeInteger(fileSize) || Number(fileSize) < 1 || Number(fileSize) > MAX_FILE_SIZE) {
    throw new HttpError(400, "El archivo debe pesar como máximo 20 MB.");
  }

  const extension = fileName.slice(fileName.lastIndexOf(".")).toLowerCase();
  const type = FILE_TYPES[extension];
  if (!type) throw new HttpError(400, "Ese tipo de archivo no está permitido.");
  const suppliedType = typeof fileType === "string" ? fileType.split(";")[0].trim().toLowerCase() : "";
  if (suppliedType && suppliedType !== "application/octet-stream" && !type.aliases.includes(suppliedType)) {
    throw new HttpError(400, "El tipo de archivo no coincide con su extensión.");
  }

  const safeName = fileName.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "").slice(-120);
  if (!safeName) throw new HttpError(400, "El nombre del archivo no es válido.");
  return { safeName, contentType: type.contentType };
}

function assertOwnedPath(path: unknown, assignmentId: string, uid: string) {
  const prefix = `assignment-submissions/${assignmentId}/${uid}/`;
  if (typeof path !== "string" || !path.startsWith(prefix) || path.includes("..") || path.includes("\\")) {
    throw new HttpError(403, "La ruta del archivo no pertenece a esta entrega.");
  }
  return path;
}

function assertMaterialPath(path: unknown, courseId: string) {
  const prefix = `${MATERIAL_ROOT}/${courseId}/`;
  if (typeof path !== "string" || !path.startsWith(prefix) || path.includes("..") || path.includes("\\")) {
    throw new HttpError(403, "La ruta del archivo no pertenece a este curso.");
  }
  return path;
}

function requireRutKey(value: unknown) {
  if (typeof value !== "string" || !RUT_KEY.test(value)) throw new HttpError(400, "El RUT no es válido.");
  return value;
}

function assertCertificatePath(path: unknown, rutKey: string) {
  const prefix = `${CERTIFICATE_ROOT}/${rutKey}/`;
  if (typeof path !== "string" || !path.startsWith(prefix) || path.includes("..") || path.includes("\\")) {
    throw new HttpError(403, "La ruta del archivo no corresponde a este documento.");
  }
  return path;
}

async function removeObject(path: string) {
  const { error } = await storageAdmin.storage.from(BUCKET).remove([path]);
  if (error) {
    console.error("Supabase Storage could not remove an assignment file.", error);
    throw new HttpError(502, "No se pudo eliminar el archivo de Supabase Storage.");
  }
}

async function handleOperation(request: Request, body: Record<string, unknown>) {
  const operation = body.operation;

  // Validación pública: no requiere sesión. Firestore solo permite leer el documento si se conoce su ruta exacta.
  if (operation === "download-certificate") {
    const rutKey = requireRutKey(body.rutKey);
    const itemId = requireDocumentId(body.itemId, "El documento");
    const item = await getFirestoreDocument(`certificates/${rutKey}/items/${itemId}`);
    const provider = item ? stringField(item, "storageProvider") : "";
    if (!item || !["supabase", "oracle"].includes(provider)) {
      throw new HttpError(404, "El documento ya no está disponible.");
    }
    const path = assertCertificatePath(stringField(item, "storagePath"), rutKey);
    if (provider === "oracle") {
      const url = await getSignedUrl(oracleStorage(), new GetObjectCommand({
        Bucket: ORACLE_BUCKET,
        Key: path,
        ResponseContentDisposition: "attachment"
      }), { expiresIn: SIGNED_URL_SECONDS });
      return { url, expiresIn: SIGNED_URL_SECONDS };
    }
    const { data, error } = await storageAdmin.storage.from(BUCKET).createSignedUrl(path, SIGNED_URL_SECONDS, {
      download: stringField(item, "fileName") || true
    });
    if (error || !data?.signedUrl) {
      console.error("Supabase Storage could not create a signed download URL for a certificate.", error);
      throw new HttpError(502, "No se pudo preparar la descarga segura.");
    }
    return { url: data.signedUrl, expiresIn: SIGNED_URL_SECONDS };
  }

  const user = await authenticate(request);

  if (operation === "create-upload") {
    if (user.role !== "student") throw new HttpError(403, "Solo los alumnos pueden entregar actividades.");
    const assignmentId = requireDocumentId(body.assignmentId, "La actividad");
    const assignment = await getFirestoreDocument(`assignments/${assignmentId}`, user.token);
    const dueDate = assignment ? stringField(assignment, "dueDate") : "";
    if (!assignment || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) {
      throw new HttpError(404, "La actividad ya no está disponible.");
    }
    if (dueDate < chileDateKey()) throw new HttpError(403, "El plazo de entrega ya venció.");

    const { safeName, contentType } = validateFile(body.fileName, body.fileType, body.fileSize);
    const path = `assignment-submissions/${assignmentId}/${user.uid}/${crypto.randomUUID()}-${safeName}`;
    const { data, error } = await storageAdmin.storage.from(BUCKET).createSignedUploadUrl(path, { upsert: false });
    if (error || !data?.token) {
      console.error("Supabase Storage could not create a signed upload URL.", error);
      throw new HttpError(502, "No se pudo preparar una carga segura. Inténtalo de nuevo.");
    }
    return { path, token: data.token, contentType, expiresIn: 7200 };
  }

  if (operation === "download") {
    const assignmentId = requireDocumentId(body.assignmentId, "La actividad");
    const studentUid = requireDocumentId(body.studentUid, "El alumno");
    if (studentUid !== user.uid && user.role !== "admin" && user.role !== "teacher") {
      throw new HttpError(403, "Solo puedes descargar tus propias entregas.");
    }
    const submission = await getFirestoreDocument(
      `assignments/${assignmentId}/submissions/${studentUid}`,
      user.token
    );
    if (!submission || stringField(submission, "storageProvider") !== "supabase") {
      throw new HttpError(404, "El archivo ya no está disponible.");
    }
    const path = assertOwnedPath(stringField(submission, "filePath"), assignmentId, studentUid);
    const { data, error } = await storageAdmin.storage.from(BUCKET).createSignedUrl(path, SIGNED_URL_SECONDS, {
      download: true
    });
    if (error || !data?.signedUrl) {
      console.error("Supabase Storage could not create a signed download URL.", error);
      if ((error && "status" in error && error.status === 404) || /not found/i.test(error?.message || "")) {
        throw new HttpError(404, "El archivo ya no está disponible; puede haber cumplido los 30 días de conservación.");
      }
      throw new HttpError(502, "No se pudo preparar la descarga segura.");
    }
    return { url: data.signedUrl, expiresIn: SIGNED_URL_SECONDS };
  }

  if (operation === "discard-upload") {
    if (user.role !== "student") throw new HttpError(403, "Solo el alumno dueño puede retirar una carga.");
    const assignmentId = requireDocumentId(body.assignmentId, "La actividad");
    const path = assertOwnedPath(body.path, assignmentId, user.uid);
    await removeObject(path);
    return { deleted: true };
  }

  if (operation === "delete-after-download") {
    if (user.role !== "admin" && user.role !== "teacher") throw new HttpError(403, "Solo el profesor puede eliminar archivos revisados.");
    const assignmentId = requireDocumentId(body.assignmentId, "La actividad");
    const studentUid = requireDocumentId(body.studentUid, "El alumno");
    const submission = await getFirestoreDocument(
      `assignments/${assignmentId}/submissions/${studentUid}`,
      user.token
    );
    if (!submission || stringField(submission, "storageProvider") !== "supabase") {
      throw new HttpError(404, "El archivo ya fue eliminado o no existe.");
    }
    const path = assertOwnedPath(stringField(submission, "filePath"), assignmentId, studentUid);
    await removeObject(path);
    return { deleted: true };
  }

  if (operation === "create-material-upload") {
    if (user.role !== "admin" && user.role !== "teacher") throw new HttpError(403, "Solo el profesor puede subir material de apoyo.");
    const courseId = requireDocumentId(body.courseId, "El curso");
    const { safeName, contentType } = validateFile(body.fileName, body.fileType, body.fileSize);
    const path = `${MATERIAL_ROOT}/${courseId}/${crypto.randomUUID()}-${safeName}`;
    const { data, error } = await storageAdmin.storage.from(BUCKET).createSignedUploadUrl(path, { upsert: false });
    if (error || !data?.token) {
      console.error("Supabase Storage could not create a signed upload URL for a material.", error);
      throw new HttpError(502, "No se pudo preparar una carga segura. Inténtalo de nuevo.");
    }
    return { path, token: data.token, contentType, expiresIn: 7200 };
  }

  if (operation === "download-material") {
    const courseId = requireDocumentId(body.courseId, "El curso");
    const resourceId = requireDocumentId(body.resourceId, "El documento");
    // Las reglas de Firestore deciden si este usuario puede leer el documento del curso.
    const resource = await getFirestoreDocument(`courses/${courseId}/resources/${resourceId}`, user.token);
    if (!resource || stringField(resource, "storageProvider") !== "supabase") {
      throw new HttpError(404, "El documento ya no está disponible.");
    }
    const path = assertMaterialPath(stringField(resource, "storagePath"), courseId);
    const { data, error } = await storageAdmin.storage.from(BUCKET).createSignedUrl(path, SIGNED_URL_SECONDS, {
      download: stringField(resource, "name") || true
    });
    if (error || !data?.signedUrl) {
      console.error("Supabase Storage could not create a signed download URL for a material.", error);
      throw new HttpError(502, "No se pudo preparar la descarga segura.");
    }
    return { url: data.signedUrl, expiresIn: SIGNED_URL_SECONDS };
  }

  if (operation === "delete-material") {
    if (user.role !== "admin" && user.role !== "teacher") throw new HttpError(403, "Solo el profesor puede eliminar material de apoyo.");
    const courseId = requireDocumentId(body.courseId, "El curso");
    await removeObject(assertMaterialPath(body.path, courseId));
    return { deleted: true };
  }

  if (operation === "create-certificate-upload") {
    if (user.role !== "admin") throw new HttpError(403, "Solo el administrador puede emitir certificados.");
    const rutKey = requireRutKey(body.rutKey);
    const { safeName, contentType } = validateFile(body.fileName, body.fileType, body.fileSize);
    const path = `${CERTIFICATE_ROOT}/${rutKey}/${crypto.randomUUID()}-${safeName}`;
    if (body.supportsOracle === true && Deno.env.get("ORACLE_CERTIFICATE_UPLOADS") === "enabled") {
      const { url, fields } = await createPresignedPost(oracleStorage(), {
        Bucket: ORACLE_BUCKET,
        Key: path,
        Expires: SIGNED_URL_SECONDS,
        Fields: { "Content-Type": contentType },
        Conditions: [
          { "Content-Type": contentType },
          ["content-length-range", 1, Number(body.fileSize)]
        ]
      });
      return { path, provider: "oracle", url, fields, contentType, expiresIn: SIGNED_URL_SECONDS };
    }
    const { data, error } = await storageAdmin.storage.from(BUCKET).createSignedUploadUrl(path, { upsert: false });
    if (error || !data?.token) {
      console.error("Supabase Storage could not create a signed upload URL for a certificate.", error);
      throw new HttpError(502, "No se pudo preparar una carga segura. Inténtalo de nuevo.");
    }
    return { path, token: data.token, contentType, expiresIn: 7200 };
  }

  if (operation === "delete-certificate") {
    if (user.role !== "admin") throw new HttpError(403, "Solo el administrador puede eliminar certificados.");
    const rutKey = requireRutKey(body.rutKey);
    assertCertificatePath(body.path, rutKey);
    // Older clients may still request deletion; certificate files must be kept.
    return { deleted: false };
  }

  throw new HttpError(400, "La operación de archivo solicitada no es válida.");
}

Deno.serve(async request => {
  const origin = request.headers.get("origin");
  if (origin && !ALLOWED_ORIGINS.has(origin)) {
    return jsonResponse(request, { error: "Este sitio no está autorizado para acceder a los archivos." }, 403);
  }
  if (request.method === "OPTIONS") return new Response("ok", { headers: headersFor(origin) });
  if (request.method !== "POST") return jsonResponse(request, { error: "Método no permitido." }, 405);

  try {
    const body = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new HttpError(400, "La solicitud no tiene un formato válido.");
    }
    const result = await handleOperation(request, body as Record<string, unknown>);
    return jsonResponse(request, result);
  } catch (error) {
    if (error instanceof HttpError) return jsonResponse(request, { error: error.message }, error.status);
    console.error("Unexpected assignment file request failure.", error);
    return jsonResponse(request, { error: "No se pudo completar la operación de archivo." }, 500);
  }
});
