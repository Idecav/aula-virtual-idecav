import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getAuth, onAuthStateChanged, createUserWithEmailAndPassword, signInWithEmailAndPassword,
  signOut, updateProfile, sendPasswordResetEmail
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  getFirestore, collection, doc, getDoc, getDocs, getDocsFromServer, getCountFromServer, addDoc, setDoc, updateDoc,
  query, where, orderBy, endBefore, limitToLast, onSnapshot, serverTimestamp, Timestamp, FieldPath, deleteDoc, deleteField, runTransaction, writeBatch
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import {
  getStorage, ref as storageRef, deleteObject, uploadBytes, getDownloadURL
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-storage.js";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { firebaseConfig } from "./js/firebase-config.js";
import { supabaseConfig } from "./js/supabase-config.js";
import { escapeHtml as esc, richField, richContent, richPayload, readRichFields, installRichEditor } from "./js/rich-text.js";
import { courseGradeAverages } from "./js/grades.js?v=2";
import { createGradeReport } from "./js/grade-report.js?v=1";
import { installBible, removeBible, dailyVerseCard } from "./js/bible.js?v=6";
import { installChat, removeChat } from "./js/chat.js?v=12";
import { installSiteUpdateNotice } from "./js/site-updates.js?v=1";

installSiteUpdateNotice(import.meta.url);
const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const supabaseClient = supabaseConfig.publishableKey
  ? createClient(supabaseConfig.url, supabaseConfig.publishableKey, {
    auth: { autoRefreshToken: false, persistSession: false }
  })
  : null;
const assignmentFilesEndpoint = `${supabaseConfig.url}/functions/v1/assignment-files`;
const root = document.querySelector("#app");
const toastRoot = document.querySelector("#toast");
const state = { user: null, profile: null, page: "dashboard", course: null, tab: "topics", registering: false, profileEditing: false, pendingPayments: null, studentAccess: null, assignments: null, publicView: "home", authMode: "login", calendarMonth: "", calendarSelectedDate: "", menuOpen: false, certEdit: null };
let renderVersion = 0;
let toastTimer;
let stopPaymentListener = null;
let stopAssignmentListener = null;
const graduatePhotos = Array.from({ length: 11 }, (_, index) =>
  `Im%C3%A1genes/Graduados/web/graduado-${String(index + 1).padStart(2, "0")}.jpg`
);
const graduatePhotoPositions = [30, 47, 44, 30, 37, 37, 30, 44, 37, 50, 17];
const publicPages = [
  { id: "home", file: "index.html", label: "Inicio" },
  { id: "about", file: "quienes-somos.html", label: "Quiénes somos" },
  { id: "academics", file: "estructura-academica.html", label: "Estructura académica" },
  { id: "graduates", file: "graduados.html", label: "Graduados" },
  { id: "information", file: "informacion-interes.html", label: "Información de interés" },
  { id: "validation", file: "validacion-documentos.html", label: "Validación de Documentos", parent: "information" }
];
let graduateCarouselIndex = 0;
let graduateCarouselTimer = null;

const docs = snap => snap.docs.map(item => ({ ...item.data(), id: item.id }));
const courseRef = id => doc(db, "courses", id);
const courseCollection = (id, name) => collection(db, "courses", id, name);
const isAdmin = () => state.profile?.role === "admin";
const isStaff = () => ["admin", "teacher"].includes(state.profile?.role);
const roleLabel = role => ({ admin: "Administrador", teacher: "Profesor", student: "Alumno" })[role] || "Rol no reconocido";
function normalizeRut(value) {
  const clean = String(value || "").replace(/[^0-9kK]/g, "").toUpperCase();
  if (clean.length < 8 || clean.length > 9 || !/^\d+$/.test(clean.slice(0, -1))) return null;
  let sum = 0, factor = 2;
  for (let i = clean.length - 2; i >= 0; i--) {
    sum += Number(clean[i]) * factor;
    factor = factor === 7 ? 2 : factor + 1;
  }
  const rest = 11 - (sum % 11);
  const expected = rest === 11 ? "0" : rest === 10 ? "K" : String(rest);
  return clean.slice(-1) === expected ? clean : null;
}
const formatRut = key => `${key.slice(0, -1).replace(/\B(?=(\d{3})+(?!\d))/g, ".")}-${key.slice(-1)}`;
const certificateDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value || "")
  ? new Date(`${value}T12:00:00`).toLocaleDateString("es-CL", { day: "numeric", month: "long", year: "numeric" })
  : "";
function isOracleStorageUrl(url) {
  return url.protocol === "https:" && !url.username && !url.password && !url.port &&
    /^[a-z0-9]+\.compat\.objectstorage\.sa-santiago-1\.oraclecloud\.com$/.test(url.hostname) &&
    (url.pathname === "/idecav-archivos" || url.pathname.startsWith("/idecav-archivos/"));
}
async function publicCertificateUrl(rutKey, itemId) {
  const response = await fetch(assignmentFilesEndpoint, {
    method: "POST",
    headers: { apikey: supabaseConfig.publishableKey, "Content-Type": "application/json" },
    cache: "no-store",
    body: JSON.stringify({ operation: "download-certificate", rutKey, itemId })
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || typeof result.url !== "string") throw new Error(typeof result.error === "string" ? result.error : "No se pudo preparar la descarga.");
  const url = new URL(result.url, `${supabaseConfig.url}/`);
  if ((url.origin !== new URL(supabaseConfig.url).origin || url.protocol !== "https:") && !isOracleStorageUrl(url)) throw new Error("El servicio devolvió una dirección de descarga no válida.");
  return url.href;
}
function suspensionOf(profile) {
  const until = profile?.suspendedUntil?.toMillis ? profile.suspendedUntil.toMillis() : null;
  return { active: profile?.disabled === true && (until === null || until > Date.now()), until };
}
function countdownText(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60), sec = s % 60;
  return `${d ? `${d} d ` : ""}${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}
const shortDate = value => value?.toDate ? value.toDate().toLocaleDateString("es-ES") : "Sin fecha";
const localDateKey = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const calendarMonthKey = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
function parseDateKey(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || "");
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12);
  return date.getFullYear() === Number(match[1]) && date.getMonth() === Number(match[2]) - 1 && date.getDate() === Number(match[3]) ? date : null;
}
function assignmentDateLabel(value, options = { weekday: "long", day: "numeric", month: "long", year: "numeric" }) {
  const date = parseDateKey(value);
  return date ? date.toLocaleDateString("es-CL", options) : "Fecha no válida";
}
function safeHttpsUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.href : "";
  } catch {
    return "";
  }
}
const sorted = items => items.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.title || "").localeCompare(b.title || ""));
const byNewest = items => items.sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
const field = (label, name, value = "", options = {}) => options.richText ? richField(label, name, value, options) : `<div class="field"><label for="${esc(options.id || name)}">${esc(label)}</label>${options.textarea
  ? `<textarea id="${esc(options.id || name)}" name="${esc(name)}" ${options.required ? "required" : ""} ${options.disabled ? "disabled" : ""} ${options.maxlength ? `maxlength="${options.maxlength}"` : ""}>${esc(value)}</textarea>`
  : `<input id="${esc(options.id || name)}" name="${esc(name)}" type="${options.type || "text"}" value="${esc(value)}" ${options.required ? "required" : ""} ${options.readonly ? "readonly" : ""} ${options.disabled ? "disabled" : ""} ${options.min !== undefined ? `min="${options.min}"` : ""} ${options.max !== undefined ? `max="${options.max}"` : ""} ${options.maxlength ? `maxlength="${options.maxlength}"` : ""}>`}</div>`;
const empty = (title, text) => `<div class="empty"><span aria-hidden="true">✦</span><strong>${esc(title)}</strong>${esc(text)}</div>`;
const pageHead = (title, subtitle, action = "", subtitleHtml = "") => `<div class="page-head"><div><h1>${esc(title)}</h1><div class="rich-content muted">${richContent(subtitle, subtitleHtml)}</div></div>${action}</div>`;
const back = (action, label = "Volver") => `<button class="btn ghost small" data-action="${action}">← ${esc(label)}</button>`;
const resourceLink = url => {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return `<a class="btn secondary small" href="${esc(parsed.href)}" target="_blank" rel="noopener noreferrer">Abrir recurso ↗</a>`;
    }
  } catch { /* No se muestran enlaces inválidos. */ }
  return "";
};
const avatar = (name, photoUrl, size = "") => photoUrl
  ? `<img class="avatar ${size}" src="${esc(photoUrl)}" alt="Foto de ${esc(name)}">`
  : `<div class="avatar ${size}">${esc((name || "U").slice(0, 1).toUpperCase())}</div>`;
const fileSize = bytes => bytes >= 1024 * 1024
  ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
  : `${Math.ceil((bytes || 0) / 1024)} KB`;
const assignmentFileRetentionMs = 30 * 24 * 60 * 60 * 1000;
const examRef = (courseId, examId) => doc(db, "courses", courseId, "exams", examId);
const examKeyRef = (courseId, examId, version) => doc(db, "courses", courseId, "quizzes", examId, "keys", version);
const examVersionRef = (courseId, examId, version) => doc(examRef(courseId, examId), "versions", version);
const examAttemptRef = (courseId, examId, uid) => doc(examRef(courseId, examId), "attempts", uid);

function examVersion(quiz) {
  if (!Array.isArray(quiz.questions) || !quiz.questions.length) throw new Error("La prueba no tiene preguntas.");
  const timeLimit = quiz.timeLimit || 30;
  const durationMillis = Math.round(timeLimit * 60000);
  if (!Number.isSafeInteger(durationMillis) || durationMillis <= 0) throw new Error("El tiempo de la prueba no es válido.");
  return {
    questions: quiz.questions.map(q => ({ question: q.question, options: q.options })),
    questionCount: quiz.questions.length,
    timeLimit, durationMillis
  };
}
function writeExamPublication(batch, courseId, examId, quiz, migrationComplete = true) {
  const version = crypto.randomUUID();
  batch.set(examVersionRef(courseId, examId, version), examVersion(quiz));
  batch.set(examKeyRef(courseId, examId, version), { questions: quiz.questions });
  batch.set(examRef(courseId, examId), {
    title: quiz.title, description: quiz.description || "", descriptionHtml: quiz.descriptionHtml || "", order: quiz.order || 0,
    timeLimit: quiz.timeLimit || 30, questionCount: quiz.questions.length,
    published: migrationComplete && quiz.published === true, version, migrationComplete
  });
}
async function migrateExam(courseId, examId) {
  if (!isStaff()) throw new Error("Solo los profesores y administradores pueden preparar pruebas.");
  const privateRef = doc(db, "courses", courseId, "quizzes", examId);
  const needsMigration = await runTransaction(db, async transaction => {
    const [quiz, published] = await Promise.all([transaction.get(privateRef), transaction.get(examRef(courseId, examId))]);
    if (!quiz.exists()) throw new Error("La prueba ya no existe.");
    if (published.exists() && published.data().migrationComplete === true) return false;
    if (!published.exists()) {
      writeExamPublication(transaction, courseId, examId, quiz.data(), false);
    }
    return true;
  });
  if (!needsMigration) return;
  const legacy = docs(await getDocs(collection(privateRef, "attempts")));
  for (const attempt of legacy) {
    await runTransaction(db, async transaction => {
      const target = examAttemptRef(courseId, examId, attempt.id);
      const [current, quiz] = await Promise.all([transaction.get(target), transaction.get(privateRef)]);
      if (current.exists()) return;
      if (!quiz.exists()) throw new Error("La prueba ya no existe.");
      const questions = attempt.questions || quiz.data().questions;
      const timeLimit = (attempt.expiresAt.toMillis() - attempt.startedAt.toMillis()) / 60000;
      const version = crypto.randomUUID();
      transaction.set(examVersionRef(courseId, examId, version), examVersion({ questions, timeLimit }));
      transaction.set(examKeyRef(courseId, examId, version), { questions });
      const record = {
        userId: attempt.id, version, startedAt: attempt.startedAt,
        submittedAt: attempt.submittedAt || null, answers: attempt.answers || [],
        questionCount: questions.length
      };
      if (attempt.submittedAt && Number.isInteger(attempt.score)) {
        record.score = attempt.score;
        record.gradedAt = attempt.submittedAt;
      }
      transaction.set(target, record);
    });
  }
  await runTransaction(db, async transaction => {
    const [quiz, published] = await Promise.all([transaction.get(privateRef), transaction.get(examRef(courseId, examId))]);
    if (!quiz.exists() || !published.exists()) throw new Error("La prueba ya no existe.");
    if (published.data().migrationComplete !== true) {
      transaction.update(examRef(courseId, examId), { published: quiz.data().published === true, migrationComplete: true });
    }
  });
}
async function listStudentExams(courseId) {
  const exams = docs(await getDocs(query(collection(db, "courses", courseId, "exams"), where("published", "==", true))));
  return sorted(await Promise.all(exams.map(async exam => {
    const snap = await getDoc(examAttemptRef(courseId, exam.id, state.user.uid));
    const attempt = snap.exists() ? snap.data() : null;
    let expiresAt = null;
    if (attempt) {
      const version = await getDoc(examVersionRef(courseId, exam.id, attempt.version));
      if (!version.exists()) throw new Error("No se encuentra la versión de tu prueba. Contacta al administrador.");
      expiresAt = attempt.startedAt.toMillis() + version.data().durationMillis;
    }
    const graded = Number.isInteger(attempt?.score);
    const questionCount = attempt?.questionCount || exam.questionCount;
    return {
      ...exam, questionCount, submitted: !!attempt?.submittedAt, graded,
      started: !!attempt && !attempt.submittedAt,
      expired: !!attempt && !attempt.submittedAt && expiresAt <= Date.now(),
      score: graded ? attempt.score : null,
      percentage: graded ? Math.round(attempt.score / questionCount * 100) : null
    };
  })));
}
async function startStudentExam(courseId, id) {
  const target = examAttemptRef(courseId, id, state.user.uid);
  await runTransaction(db, async transaction => {
    const [exam, attempt] = await Promise.all([transaction.get(examRef(courseId, id)), transaction.get(target)]);
    if (!exam.exists() || !exam.data().published) throw new Error("La prueba no está disponible.");
    if (attempt.exists()) {
      if (attempt.data().submittedAt) throw new Error("Esta prueba ya fue entregada.");
      return;
    }
    transaction.set(target, {
      userId: state.user.uid, version: exam.data().version,
      startedAt: serverTimestamp(), submittedAt: null, answers: [],
      questionCount: exam.data().questionCount
    });
  });
  const attemptSnap = await getDoc(target);
  if (!attemptSnap.exists()) throw new Error("El intento ya no existe. Vuelve a abrir la prueba.");
  const attempt = attemptSnap.data();
  const snap = await getDoc(examVersionRef(courseId, id, attempt.version));
  if (!snap.exists()) throw new Error("La versión de la prueba no está disponible.");
  const version = snap.data();
  const expiresAt = attempt.startedAt.toMillis() + version.durationMillis;
  if (expiresAt <= Date.now()) throw new Error("El tiempo de este intento terminó. Contacta al administrador.");
  return { id, expiresAt, questions: version.questions };
}
async function submitStudentExam(courseId, id, answers) {
  await runTransaction(db, async transaction => {
    const target = examAttemptRef(courseId, id, state.user.uid);
    const snap = await transaction.get(target);
    if (!snap.exists()) throw new Error("Primero debes iniciar la prueba.");
    const attempt = snap.data();
    if (attempt.submittedAt) throw new Error("Esta prueba ya fue entregada.");
    const version = await transaction.get(examVersionRef(courseId, id, attempt.version));
    if (!version.exists()) throw new Error("La versión de la prueba no está disponible.");
    if (attempt.startedAt.toMillis() + version.data().durationMillis <= Date.now()) {
      throw new Error("El tiempo de la prueba terminó.");
    }
    const questions = version.data().questions;
    if (answers.length !== questions.length || questions.some((q, index) =>
      !Number.isInteger(answers[index]) || answers[index] < 0 || answers[index] >= q.options.length)) {
      throw new Error("Responde todas las preguntas con opciones válidas.");
    }
    transaction.update(target, { answers, submittedAt: serverTimestamp() });
  });
}
async function gradeExamAttempt(courseId, id, uid) {
  if (!isStaff()) throw new Error("Solo los profesores y administradores pueden calificar.");
  return runTransaction(db, async transaction => {
    const target = examAttemptRef(courseId, id, uid);
    const snap = await transaction.get(target);
    if (!snap.exists()) throw new Error("El intento ya no existe.");
    const attempt = snap.data();
    const key = await transaction.get(examKeyRef(courseId, id, attempt.version));
    if (!key.exists()) throw new Error("No se encuentra la pauta de corrección de este intento.");
    const questions = key.data().questions;
    if (!attempt.submittedAt) {
      const version = await transaction.get(examVersionRef(courseId, id, attempt.version));
      if (!version.exists()) throw new Error("No se encuentra la versión de este intento.");
      return { ...attempt, questions, expiresAt: attempt.startedAt.toMillis() + version.data().durationMillis };
    }
    if (Number.isInteger(attempt.score)) return { ...attempt, questions };
    if (attempt.questionCount !== questions.length || attempt.answers.length !== questions.length) {
      throw new Error("La entrega no coincide con la pauta de corrección.");
    }
    const score = questions.reduce((total, q, index) => total + (attempt.answers[index] === q.answer ? 1 : 0), 0);
    transaction.update(target, { score, gradedAt: serverTimestamp(), gradedBy: state.user.uid });
    return { ...attempt, score, questions };
  });
}
const imageTypes = ["image/jpeg", "image/png", "image/webp"];
const maxImageLength = 200000;
const paymentAmount = 15000;
const paymentNeedsAttention = request => request.status === "pending" || (request.status === "paid" && !request.accessGrantedAt);

function paymentBadge() {
  const count = state.pendingPayments;
  const label = count === null ? "Estado de pagos pendiente de cargar" : count < 0 ? "No se pudo cargar el estado de pagos" : `${count} pago(s) requieren atención`;
  return `<b class="payment-notification" ${count === null || count === 0 ? "hidden" : ""} aria-label="${esc(label)}" title="${esc(label)}">${count < 0 ? "!" : count || ""}</b>`;
}

function listenForPayments() {
  if (stopPaymentListener) stopPaymentListener();
  stopPaymentListener = null;
  state.pendingPayments = null;
  if (!isAdmin()) return;
  const uid = state.user.uid;
  stopPaymentListener = onSnapshot(collection(db, "paymentRequests"), snapshot => {
    if (state.user?.uid !== uid || !isAdmin()) return;
    state.pendingPayments = docs(snapshot).filter(paymentNeedsAttention).length;
    root.querySelectorAll(".payment-notification").forEach(badge => { badge.outerHTML = paymentBadge(); });
  }, error => {
    if (state.user?.uid !== uid || !isAdmin()) return;
    state.pendingPayments = -1;
    root.querySelectorAll(".payment-notification").forEach(badge => { badge.outerHTML = paymentBadge(); });
    console.error(error);
    notify("No se pudieron actualizar las notificaciones de pagos.", true);
  });
}
function listenForAssignments() {
  if (stopAssignmentListener) stopAssignmentListener();
  stopAssignmentListener = null;
  state.assignments = null;
  if (!state.user) return;
  const uid = state.user.uid;
  stopAssignmentListener = onSnapshot(collection(db, "assignments"), snapshot => {
    if (state.user?.uid !== uid) return;
    state.assignments = docs(snapshot);
    if (["admin", "dashboard", "assignment-management"].includes(state.page) && !root.querySelector(".assignment-delivery-form:not([hidden])")) render();
  }, error => {
    if (state.user?.uid !== uid) return;
    console.error(error);
    notify("No se pudieron actualizar las fechas del calendario.", true);
  });
}

function paymentUrl(value) {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    if (url.protocol === "https:" && !url.username && !url.password &&
        (host === "mpago.la" || host === "mercadopago.cl" || host.endsWith(".mercadopago.cl"))) return url.href;
  } catch {
    return null;
  }
  return null;
}

function googleMeetUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && url.hostname === "meet.google.com" &&
        !url.username && !url.password && url.pathname.length > 1) return url.href;
  } catch {
    return null;
  }
  return null;
}

function googleDriveFileUrl(value) {
  try {
    const url = new URL(value);
    const filePath = /^\/file\/d\/[A-Za-z0-9_-]+(?:\/(?:view|edit|preview))?\/?$/;
    if (url.protocol === "https:" && url.hostname === "drive.google.com" &&
        !url.username && !url.password &&
        (filePath.test(url.pathname) ||
          (url.pathname === "/open" && /^[A-Za-z0-9_-]+$/.test(url.searchParams.get("id") || "")))) return url.href;
  } catch {
    return null;
  }
  return null;
}

async function paymentSettings() {
  const snap = await getDoc(doc(db, "settings", "payment"));
  return snap.exists() ? snap.data() : null;
}

async function prepareImage(file, maxDimension) {
  if (!file || !file.size) throw new Error("Selecciona una imagen.");
  if (!imageTypes.includes(file.type)) throw new Error("Selecciona una imagen JPG, PNG o WebP.");
  if (file.size > 10 * 1024 * 1024) throw new Error("La imagen original debe pesar como máximo 10 MB.");
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error("No se pudo leer la imagen seleccionada."));
      image.src = url;
    });
    if (!image.naturalWidth || !image.naturalHeight) throw new Error("La imagen no tiene dimensiones válidas.");
    let scale = Math.min(1, maxDimension / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Este navegador no permite procesar imágenes.");
    for (let attempt = 0; attempt < 8; attempt++) {
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const result = canvas.toDataURL("image/jpeg", 0.75);
      if (!result.startsWith("data:image/jpeg;base64,")) throw new Error("Este navegador no permite convertir imágenes a JPG.");
      if (result.length <= maxImageLength) return result;
      scale *= 0.75;
    }
    throw new Error("No se pudo reducir la imagen lo suficiente. Prueba con otra.");
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function removeStoredFile(path) {
  if (!path) return;
  try {
    await deleteObject(storageRef(getStorage(app), path));
  } catch (error) {
    if (error.code !== "storage/object-not-found") throw error;
  }
}

async function requestAssignmentFile(payload) {
  if (!supabaseClient || !supabaseConfig.publishableKey) {
    throw new Error("Falta configurar la clave pública de Supabase en js/supabase-config.js.");
  }
  if (!state.user) throw new Error("Inicia sesión para acceder a las entregas.");
  const token = await state.user.getIdToken();
  const response = await fetch(assignmentFilesEndpoint, {
    method: "POST",
    headers: {
      apikey: supabaseConfig.publishableKey,
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json"
    },
    cache: "no-store",
    body: JSON.stringify(payload)
  });
  const text = await response.text();
  let result = {};
  if (text) {
    try {
      result = JSON.parse(text);
    } catch {
      throw new Error(`El servicio de archivos respondió con un formato inesperado (HTTP ${response.status}).`);
    }
  }
  if (!response.ok) {
    throw new Error(typeof result.error === "string" ? result.error : `No se pudo completar la operación de archivo (HTTP ${response.status}).`);
  }
  return result;
}

async function uploadCertificate(rutKey, file) {
  const upload = await requestAssignmentFile({
    operation: "create-certificate-upload", rutKey, fileName: file.name,
    fileType: file.type, fileSize: file.size, supportsOracle: true
  });
  if (upload.provider === "oracle") {
    const url = new URL(upload.url);
    if (!isOracleStorageUrl(url) || !upload.fields || typeof upload.fields !== "object" || Array.isArray(upload.fields)) {
      throw new Error("El servicio devolvió una carga de archivo no válida.");
    }
    const form = new FormData();
    for (const [name, value] of Object.entries(upload.fields)) {
      if (typeof value !== "string") throw new Error("El servicio devolvió una carga de archivo no válida.");
      form.append(name, value);
    }
    form.append("file", file);
    const response = await fetch(url.href, { method: "POST", body: form, credentials: "omit", redirect: "error" });
    if (!response.ok) throw new Error(`No se pudo subir el documento a Oracle (HTTP ${response.status}).`);
    return { path: upload.path, provider: "oracle" };
  }
  if (upload.provider !== undefined && upload.provider !== "supabase") throw new Error("Proveedor de archivos no reconocido.");
  const { error } = await supabaseClient.storage.from("entregas-alumnos").uploadToSignedUrl(
    upload.path, upload.token, file, { contentType: upload.contentType }
  );
  if (error) throw error;
  return { path: upload.path, provider: "supabase" };
}

async function requestClassroomAccess(payload) {
  if (!state.user) throw new Error("Inicia sesión para acceder a esta sección.");
  const token = await state.user.getIdToken();
  let response;
  try {
    response = await fetch(`https://us-central1-${firebaseConfig.projectId}.cloudfunctions.net/classroomAccess`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      cache: "no-store",
      body: JSON.stringify(payload)
    });
  } catch (error) {
    throw new Error("El servicio de alumnos no está disponible o no hay conexión. Inténtalo más tarde.", { cause: error });
  }
  let result;
  try { result = await response.json(); } catch { throw new Error(`El servicio respondió con un formato inesperado (HTTP ${response.status}).`); }
  if (!response.ok) throw new Error(typeof result.error === "string" ? result.error : `No se pudo completar la operación (HTTP ${response.status}).`);
  return result;
}

function notify(message, error = false) {
  toastRoot.innerHTML = `<div class="toast${error ? " error-toast" : ""}">${esc(message)}</div>`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastRoot.innerHTML = ""; }, 6000);
}
function report(error) {
  console.error(error);
  const messages = {
    "auth/invalid-credential": "Correo o contraseña incorrectos.",
    "auth/email-already-in-use": "Este correo ya tiene una cuenta.",
    "auth/weak-password": "La contraseña es demasiado débil. Revisa los requisitos de longitud de Firebase.",
    "auth/password-does-not-meet-requirements": "La contraseña no cumple la política de seguridad. Revisa su longitud y si necesita mayúsculas, minúsculas, números o símbolos como !, @ o #.",
    "auth/invalid-email": "El correo electrónico no es válido.",
    "auth/too-many-requests": "Demasiados intentos. Prueba más tarde.",
    "permission-denied": "No tienes permiso para esta operación. Comprueba las reglas de Firestore.",
    "storage/unauthorized": "Firebase Storage no autorizó el archivo. Revisa sus reglas de acceso.",
    "storage/canceled": "La carga del archivo fue cancelada.",
    "unavailable": "No se pudo conectar con Firebase. Comprueba tu conexión."
  };
  notify(messages[error.code] || error.message || "Ha ocurrido un error inesperado.", true);
}
async function profileFor(user, initialProfile = {}) {
  const ref = doc(db, "users", user.uid);
  let snap = await getDoc(ref);
  if (!snap.exists()) {
    await setDoc(ref, {
      name: user.displayName || user.email.split("@")[0],
      email: user.email,
      role: "student",
      address: initialProfile.address || "",
      phone: initialProfile.phone || "",
      createdAt: serverTimestamp()
    });
    snap = await getDoc(ref);
  }
  return snap.data();
}
const VIEW_PAGES = {
  student: ["dashboard", "catalog", "my-courses", "announcements", "settings", "directory", "payment", "me-profile", "me-courses", "me-grades", "me-progress", "course"],
  staff: ["dashboard", "catalog", "announcements", "settings", "directory", "teacher-profile", "review-tasks", "create-task", "assignment-management", "averages", "members", "admin", "payment-info", "certificates", "course", "manage"]
};
const viewKey = uid => `idecav-view-${uid}`;
function saveView() {
  if (!state.user || !VIEW_PAGES[isStaff() ? "staff" : "student"].includes(state.page)) return;
  try { sessionStorage.setItem(viewKey(state.user.uid), JSON.stringify({ page: state.page, course: state.course, tab: state.tab })); } catch { /* almacenamiento no disponible */ }
}
function restoreView(uid) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(viewKey(uid)) || "null");
    if (!saved || !VIEW_PAGES[isStaff() ? "staff" : "student"].includes(saved.page)) return;
    if (["course", "manage"].includes(saved.page) && typeof saved.course !== "string") return;
    state.page = saved.page;
    state.course = typeof saved.course === "string" ? saved.course : null;
    if (["topics", "resources", "tasks", "quizzes"].includes(saved.tab)) state.tab = saved.tab;
  } catch { /* vista guardada dañada */ }
}

const IDLE_LIMIT_MS = 30 * 60 * 1000;
const ACTIVITY_KEY = "idecav-last-activity";
let idleTimer = null;
let suspensionTimer = null;
let lastActivityWrite = 0;
const lastActivity = () => Number(localStorage.getItem(ACTIVITY_KEY)) || 0;
function markActivity() {
  const now = Date.now();
  if (now - lastActivityWrite < 5000) return;
  lastActivityWrite = now;
  try { localStorage.setItem(ACTIVITY_KEY, String(now)); } catch { /* almacenamiento no disponible */ }
}
["pointerdown", "keydown", "scroll", "touchstart", "mousemove"].forEach(name => window.addEventListener(name, markActivity, { passive: true, capture: true }));
const sessionIdle = () => lastActivity() > 0 && Date.now() - lastActivity() > IDLE_LIMIT_MS;
let staleAtLoad = sessionIdle();
async function expireSession() {
  clearInterval(idleTimer);
  idleTimer = null;
  state.sessionNotice = "Ha expirado tu sesión por inactividad. Vuelve a ingresar al Aula para continuar.";
  state.publicView = "auth";
  state.authMode = "login";
  state.menuOpen = false;
  ++renderVersion;
  await signOut(auth);
}
function watchIdle() {
  clearInterval(idleTimer);
  idleTimer = setInterval(() => { if (state.user && sessionIdle()) expireSession(); }, 30000);
}

async function enter(user, initialProfile = {}) {
  const expired = staleAtLoad || sessionIdle();
  staleAtLoad = false;
  if (expired) { await expireSession(); return; }
  state.sessionNotice = "";
  markActivity();
  watchIdle();
  state.publicView = "home";
  state.authMode = "login";
  state.user = user;
  state.profile = await profileFor(user, initialProfile);
  const suspension = suspensionOf(state.profile);
  if (suspension.active) {
    removeBible();
    removeChat();
    clearInterval(idleTimer);
    idleTimer = null;
    root.innerHTML = `<div class="loading"><p><strong>Tu acceso está suspendido.</strong><br>${suspension.until ? `Tiempo restante de suspensión:</p><p class="suspension-countdown" id="suspension-countdown" aria-live="off">${countdownText(suspension.until - Date.now())}</p><p>` : "Contacta al administrador del aula para volver a ingresar."}</p><button class="btn secondary" data-action="logout">Cerrar sesión</button></div>`;
    if (suspension.until) {
      clearInterval(suspensionTimer);
      suspensionTimer = setInterval(() => {
        const left = suspension.until - Date.now();
        const el = document.getElementById("suspension-countdown");
        if (left <= 0 || !el) { clearInterval(suspensionTimer); if (left <= 0) location.reload(); return; }
        el.textContent = countdownText(left);
      }, 1000);
    }
    return;
  }
  state.page = isStaff() ? "admin" : "dashboard";
  state.course = null;
  state.profileEditing = false;
  state.studentAccess = null;
  restoreView(user.uid);
  listenForPayments();
  listenForAssignments();
  const bibleRef = doc(db, "users", user.uid, "bible", "data");
  installBible({
    uid: user.uid, deleteField,
    load: async () => { const snap = await getDoc(bibleRef); return snap.exists() ? snap.data() : null; },
    save: changes => setDoc(bibleRef, changes, { merge: true })
  });
  installChat({
    db, user, report,
    firestore: { collection, doc, setDoc, addDoc, updateDoc, deleteDoc, deleteField, FieldPath, Timestamp, getDoc, getDocs, getDocsFromServer, query, where, orderBy, endBefore, limitToLast, onSnapshot, serverTimestamp, writeBatch, runTransaction }
  });
  await render();
}
onAuthStateChanged(auth, async user => {
  if (state.registering) return;
  try {
    if (user) await enter(user);
    else {
      staleAtLoad = false;
      clearInterval(suspensionTimer);
      clearInterval(idleTimer);
      idleTimer = null;
      if (state.user) { try { sessionStorage.removeItem(viewKey(state.user.uid)); } catch { /* sin almacenamiento */ } }
      if (stopPaymentListener) stopPaymentListener();
      stopPaymentListener = null;
      if (stopAssignmentListener) stopAssignmentListener();
      stopAssignmentListener = null;
      state.pendingPayments = null;
      state.assignments = null;
      removeBible();
      removeChat();
      state.user = null;
      state.profile = null;
      if (state.publicView === "auth") renderAuth(state.authMode);
      else renderPublicHome();
    }
  } catch (error) {
    report(error);
    root.innerHTML = `<div class="loading"><p>No se pudo cargar tu perfil. Revisa Firebase y las reglas de Firestore.</p><button class="btn secondary" data-action="logout">Cerrar sesión</button></div>`;
  }
});

function stopGraduateCarousel() {
  if (graduateCarouselTimer !== null) clearInterval(graduateCarouselTimer);
  graduateCarouselTimer = null;
}

let graduateSliding = false;
function setGraduatePhoto(index) {
  const current = root.querySelector("[data-graduate-slide]");
  if (!current || graduateSliding) return;
  graduateSliding = true;
  const next = new Image();
  next.alt = "Fotografía de graduados de Idecav";
  next.className = "graduate-incoming";
  next.src = graduatePhotos[index];
  next.decode().catch(() => {}).then(() => {
    if (!current.isConnected) { graduateSliding = false; return; }
    current.parentElement.appendChild(next);
    void next.offsetWidth;
    next.classList.add("graduate-enter");
    current.classList.add("graduate-leave");
    setTimeout(() => {
      current.remove();
      next.className = "";
      next.setAttribute("data-graduate-slide", "");
      graduateCarouselIndex = index;
      graduateSliding = false;
    }, 700);
  });
}

function showRandomGraduatePhoto() {
  if (graduatePhotos.length < 2) return;
  const offset = 1 + Math.floor(Math.random() * (graduatePhotos.length - 1));
  setGraduatePhoto((graduateCarouselIndex + offset) % graduatePhotos.length);
}

function startGraduateCarousel() {
  if (graduateCarouselTimer !== null) return;
  graduateCarouselTimer = setInterval(showRandomGraduatePhoto, 3000);
}

function setMobileNavigationOpen(open) {
  const header = root.querySelector(".public-header");
  const toggle = root.querySelector(".public-menu-toggle");
  if (!header || !toggle) return;

  header.classList.toggle("menu-open", open);
  toggle.setAttribute("aria-expanded", String(open));
  toggle.setAttribute("aria-label", open ? "Cerrar menú de navegación" : "Abrir menú de navegación");
  if (open) header.querySelector(".public-nav a")?.focus();
  else toggle.focus();
}

function setSidebarOpen(open) {
  const shell = root.querySelector(".shell");
  const toggle = root.querySelector(".sidebar-toggle");
  if (!shell || !toggle) return;

  state.menuOpen = open;
  shell.classList.toggle("menu-open", open);
  toggle.setAttribute("aria-expanded", String(open));
  if (open) shell.querySelector(".sidebar-close")?.focus();
  else toggle.focus();
}

function getCurrentPublicPage() {
  const file = window.location.pathname.split("/").pop()?.toLowerCase();
  return publicPages.find(page => page.file === file)?.id || "home";
}

function renderPublicPageContent(page) {
  if (page === "about") {
    return `<section class="public-section public-about">
      <div class="public-section-kicker"><span>QUIÉNES SOMOS</span></div>
      <div class="public-about-copy">
        <h1>Una formación centrada<br><em>en las Escrituras.</em></h1>
        <p>Idecav ofrece un espacio de formación para estudiar la Biblia, profundizar en las enseñanzas sobre Dios y Jesucristo, y explorar la teología cristiana.</p>
      </div>
      <div class="public-about-note"><span>IDECAV</span><p>Estudio bíblico, teología y formación cristiana centrados en las Escrituras.</p></div>
    </section>`;
  }
  if (page === "academics") {
    return `<section class="public-section public-academics">
      <div class="public-section-kicker"><span>ESTRUCTURA ACADÉMICA</span></div>
      <div class="public-section-heading">
        <div><h1>Explora las áreas<br><em>de estudio bíblico.</em></h1></div>
        <p>Profundiza en las Escrituras y en temas fundamentales de la fe cristiana mediante cursos y recursos formativos.</p>
      </div>
      <div class="public-academic-grid">
        <article class="public-academic-card"><span class="public-card-icon">▤</span><h3>Estudio de las Escrituras</h3><p>Explora los libros, contextos y enseñanzas de la Biblia para comprender mejor su mensaje.</p></article>
        <article class="public-academic-card"><span class="public-card-icon">↗</span><h3>Teología cristiana</h3><p>Estudia las enseñanzas sobre Dios, la fe y los fundamentos de la vida cristiana.</p></article>
        <article class="public-academic-card"><span class="public-card-icon">✳</span><h3>Cristología y escatología</h3><p>Profundiza en la persona y obra de Jesús y en la esperanza futura desde una perspectiva bíblica.</p></article>
      </div>
    </section>`;
  }
  if (page === "graduates") {
    return `<div class="public-graduates-title"><h1>Graduados</h1></div>
    <section class="public-graduates">
      <header class="public-graduate-intro">
        <span class="public-graduate-kicker">✦ DISCIPULADO 2026 · PRESENCIAL</span>
        <p>Celebramos a quienes culminaron el curso <strong>Discipulado 2026</strong> en formato presencial: más de dos meses de esfuerzo, constancia y crecimiento en la Palabra. ¡Felicitaciones, gracias por perseverar!</p>
      </header>
      <div class="public-graduate-carousel" role="region" aria-label="Carrusel de fotografías de graduados">
        <figure class="public-graduate-slide">
          <img src="${graduatePhotos[graduateCarouselIndex]}" alt="Fotografía de graduados de Idecav" data-graduate-slide>
        </figure>
      </div>
    </section>`;
  }
  if (page === "validation") {
    return `<section class="public-section public-validation">
      <div class="public-section-kicker"><span>VALIDACIÓN DE DOCUMENTOS</span></div>
      <div class="public-section-heading">
        <div><h1>Valida y descarga<br><em>tu certificado o diploma.</em></h1></div>
        <p>Ingresa el RUT (C.I.) del alumno para comprobar que sus documentos fueron emitidos por Idecav y descargarlos.</p>
      </div>
      <form class="cert-form" data-form="certificate-lookup" novalidate>
        <label for="cert-rut">RUT del alumno</label>
        <div class="cert-form-row"><input id="cert-rut" name="rut" inputmode="text" autocomplete="off" placeholder="12.345.678-5" maxlength="14" required><button class="btn">Validar</button></div>
      </form>
      <div id="cert-results" class="cert-results" aria-live="polite"></div>
    </section>`;
  }
  if (page === "information") {
    return `<section class="public-section public-interest">
      <div class="public-section-kicker"><span>INFORMACIÓN PARA ESTUDIANTES</span></div>
      <div class="public-section-heading">
        <div><h1>Da el siguiente paso<br><em>en tu formación bíblica.</em></h1></div>
        <p>Aquí encontrarás orientación sobre los contenidos, la inscripción y el acceso a los cursos de Biblia y teología.</p>
      </div>
      <div class="public-interest-grid">
        <article><span>FORMACIÓN</span><h3>Biblia y teología</h3><p>Conoce los cursos sobre las Escrituras, la teología cristiana, la cristología y la escatología.</p><a href="./estructura-academica.html">Ver áreas de estudio ↗</a></article>
        <article><span>INSCRIPCIÓN</span><h3>Fechas y valores</h3><p>Próximamente publicaremos las fechas de inscripción y los valores de los cursos bíblicos y teológicos.</p></article>
        <article><span>ACCESO AL AULA</span><h3>Continúa tus estudios</h3><p>Ingresa al aula virtual para acceder a tus cursos, lecturas y materiales de formación bíblica.</p><button class="link-button" data-action="public-login">Acceder</button></article>
      </div>
      <div class="public-validation-banner">
        <div><h3>Validación de Documentos</h3><p>¿Necesitas comprobar o descargar un certificado o diploma emitido por Idecav? Búscalo con el RUT del alumno.</p></div>
        <a class="btn" href="./validacion-documentos.html">Validación de Documentos</a>
      </div>
    </section>`;
  }
  return `<section class="public-hero">
      <div class="public-hero-copy">
        <span class="public-eyebrow"><span></span> ESTUDIOS BÍBLICOS Y TEOLÓGICOS · IDECAV</span>
        <h1>Estudia las Escrituras.<br><em>Conoce a Jesucristo.</em></h1>
        <p>Un espacio para estudiar la Biblia y profundizar en teología, cristología y escatología, desde la fe en Dios y Jesucristo.</p>
        <div class="public-hero-actions">
          <a class="btn" href="./estructura-academica.html">Explora los estudios <span aria-hidden="true">↓</span></a>
          <a class="public-text-link" href="./graduados.html">Historias de graduados <span aria-hidden="true">↗</span></a>
        </div>
      </div>
      <a class="public-scroll-cue" href="./quienes-somos.html"><span></span> ESTUDIA LA PALABRA</a>
    </section>
    <section class="public-app-download" aria-labelledby="public-app-title">
      <span class="public-app-download-icon" aria-hidden="true"><img src="App/app-icon.png" alt=""></span>
      <div class="public-app-download-copy">
        <span>APLICACIÓN PARA ESTUDIAR LA BIBLIA</span>
        <h2 id="public-app-title">Lleva tus estudios bíblicos contigo</h2>
        <p>Descarga la aplicación de Idecav y accede desde Android a tus cursos y materiales de estudio bíblico.</p>
      </div>
      <div class="public-app-download-action">
        <a class="btn" href="App/Aula%20Virtual%20idecav%20App.apk" download="Aula-Virtual-Idecav.apk">
          <span class="public-app-download-button-icon" aria-hidden="true">↓</span>
          <span>Descargar para Android</span>
          <span class="public-app-download-format">APK</span>
        </a>
        <small>Archivo APK · 8,1 MB</small>
      </div>
    </section>`;
}

function renderPublicHome() {
 state.publicView = "home";
 state.authMode = "login";
 stopGraduateCarousel();
 graduateCarouselIndex = Math.floor(Math.random() * graduatePhotos.length);
 const pageId = getCurrentPublicPage();
 const page = publicPages.find(item => item.id === pageId);
 document.title = pageId === "home" ? "Idecav | Formación bíblica y teológica" : `${page.label} | Idecav`;
 const dialog = root.querySelector(".auth-dialog");
 if (dialog?.open) dialog.close();
 root.innerHTML = `<main class="public-site" data-public-page="${pageId}">
   <header class="public-header">
     <a class="public-brand" href="./index.html" aria-label="Idecav Formación Bíblica, Iglesia de Dios Camino a la Victoria, inicio"><img src="Logo%20Negro.png" alt="Idecav, Iglesia de Dios Camino a la Victoria"><span>FORMACIÓN BÍBLICA</span></a>
     <button class="public-menu-toggle" type="button" data-action="public-menu-toggle" aria-label="Abrir menú de navegación" aria-controls="public-nav" aria-expanded="false"><span></span><span></span><span></span></button>
     <button class="public-nav-backdrop" type="button" data-action="public-menu-close" aria-label="Cerrar menú de navegación" tabindex="-1"></button>
     <nav class="public-nav" id="public-nav" aria-label="Navegación principal">
       <div class="public-nav-heading"><span>MENÚ</span><button class="public-nav-close" type="button" data-action="public-menu-close" aria-label="Cerrar menú de navegación">×</button></div>
       ${publicPages.filter(item => !item.parent).map(item => {
         const children = publicPages.filter(child => child.parent === item.id);
         const current = item.id === pageId || children.some(child => child.id === pageId);
         const link = `<a href="./${item.file}"${current ? ' aria-current="page"' : ""}>${item.label}</a>`;
         return children.length ? `<div class="public-nav-group">${link}<div class="public-subnav">${children.map(child => `<a href="./${child.file}"${child.id === pageId ? ' aria-current="page"' : ""}>${child.label}</a>`).join("")}</div></div>` : link;
       }).join("")}
       <button class="public-text-link public-login" data-action="public-login">Acceder</button>
     </nav>
   </header>
   ${renderPublicPageContent(pageId)}
   <footer class="public-footer"><a class="public-brand" href="./index.html" aria-label="Idecav Formación Bíblica, inicio"><img src="Logo%20Negro.png" alt="Idecav, Iglesia de Dios Camino a la Victoria"><span>FORMACIÓN BÍBLICA</span></a><div class="public-footer-info"><p>Estudio de las Escrituras y formación teológica para crecer en la fe.</p><small>© ${new Date().getFullYear()} Iglesia de Dios Camino a la Victoria. Todos los derechos reservados.</small></div><button class="public-text-link public-login" data-action="public-login">Acceder</button></footer>
 </main>`;
 if (pageId === "graduates") startGraduateCarousel();
}

function renderAuth(mode = "login") {
 stopGraduateCarousel();
 state.publicView = "auth";
 state.authMode = mode;
  const previousDialog = root.querySelector(".auth-dialog");
  if (previousDialog?.open) previousDialog.close();
  previousDialog?.remove();
  const register = mode === "register";
  const reset = mode === "reset";
  root.insertAdjacentHTML("beforeend", `<dialog class="auth-dialog" data-auth-mode="${mode}" aria-labelledby="auth-dialog-title">
   <button type="button" class="auth-dialog-close" data-action="public-home" aria-label="Cerrar">×</button>
   <div class="auth-box"><a class="public-brand auth-dialog-brand" href="./index.html" aria-label="Idecav Aula Virtual, inicio"><img src="Logo%20Negro.png" alt="Idecav, Iglesia de Dios Camino a la Victoria"><span>AULA VIRTUAL</span></a><span class="badge">BIENVENIDO A TU ESPACIO</span>
      <h1 id="auth-dialog-title">${reset ? "Recupera tu acceso" : register ? "Crea tu cuenta" : "Hola de nuevo 👋"}</h1>
      <p class="muted">${reset ? "Te enviaremos un enlace para restablecer tu contraseña." : register ? "Empieza tu camino de aprendizaje." : "Ingresa tus datos para continuar aprendiendo."}</p>
      ${state.sessionNotice && !register && !reset ? `<p class="error" role="alert">${esc(state.sessionNotice)}</p>` : ""}
      <form method="post" class="form-grid" data-form="${mode}">
        ${register ? field("Nombre completo", "name", "", { required: true, maxlength: 100 }) : ""}
        ${register ? field("Dirección", "address", "", { required: true, maxlength: 300 }) : ""}
        ${register ? field("Número de teléfono", "phone", "", { type: "tel", required: true, maxlength: 30 }) : ""}
        ${field("Correo electrónico", "email", "", { type: "email", required: true })}
        ${reset ? "" : field("Contraseña", "password", "", { type: "password", required: true })}
        ${register ? `<p class="muted"><small>La contraseña debe cumplir los requisitos de seguridad configurados en Firebase; puede requerir letras, números y símbolos.</small></p>` : ""}
        ${!reset && !register ? `<div style="text-align:right"><button type="button" class="link-button" data-action="auth-reset">¿Olvidaste tu contraseña?</button></div>` : ""}
        <button class="btn" type="submit">${reset ? "Enviar enlace" : register ? "Crear cuenta" : "Iniciar sesión"} →</button>
      </form><div class="auth-footer">${register || reset ? `¿Ya tienes una cuenta? <button class="link-button" data-action="auth-login">Inicia sesión</button>` : `¿Aún no tienes cuenta? <button class="link-button" data-action="auth-register">Regístrate</button>`}</div>
    </div></dialog>`);
  const dialog = root.querySelector(".auth-dialog");
  dialog.addEventListener("close", () => {
    if (state.publicView === "auth" && state.authMode === dialog.dataset.authMode) renderPublicHome();
  });
  dialog.addEventListener("click", event => {
    if (event.target === dialog) renderPublicHome();
  });
  dialog.showModal();
}
function shell(content) {
  const nav = [
    ["dashboard", "Inicio"],
    ["catalog", "Explorar cursos"],
    ...(!isStaff() ? [["my-courses", "Mis cursos"]] : []),
    ["directory", "Miembros y alumnos"],
    ["announcements", "Anuncios"],
    ["settings", "Configuración"],
    ...(isAdmin() ? [["payment-info", "Información de Pagos"]] : [])
  ];
  return `<div class="shell${state.menuOpen ? " menu-open" : ""}"><button type="button" class="sidebar-backdrop" data-action="sidebar-close" aria-label="Cerrar menú de navegación" tabindex="-1"></button><aside class="sidebar" id="sidebar-menu"><div class="sidebar-heading"><div class="brand"><img class="brand-logo" src="Logo%20Negro.png" alt="Idecav, Iglesia de Dios Camino a la Victoria"></div><button type="button" class="sidebar-close" data-action="sidebar-close" aria-label="Cerrar menú de navegación">×</button></div>
    <div><p class="sidebar-label">MENÚ PRINCIPAL</p><nav class="nav" aria-label="Navegación principal">${nav.map(([page, label]) => {
      const active = state.page === page || (state.page === "course" && page === (isStaff() ? "catalog" : "my-courses")) || (state.page === "manage-payments" && page === "payment-info");
      return `<button data-action="navigate" data-page="${page}"${active ? ' class="active" aria-current="page"' : ""}>${label}${page === "payment-info" ? paymentBadge() : ""}</button>`;
    }).join("")}</nav></div>
    <div class="sidebar-bottom"><button class="btn ghost" data-action="logout">Cerrar sesión</button></div></aside>
    <main class="main"><header class="topbar"><div class="topbar-start"><button type="button" class="sidebar-toggle" data-action="sidebar-toggle" aria-label="Abrir menú de navegación" aria-controls="sidebar-menu" aria-expanded="${state.menuOpen}"><span></span><span></span><span></span></button><p class="eyebrow">Tu espacio de aprendizaje</p></div><div class="topbar-actions">${isStaff() ? `<button type="button" class="topbar-link" data-action="navigate" data-page="teacher-profile">Perfil del Profesor</button><details class="admin-menu"><summary>Administración</summary><div class="admin-menu-list">
      <button type="button" data-action="navigate" data-page="admin">Panel general</button>
      <button type="button" data-action="navigate" data-page="review-tasks">Revisar Tareas</button>
      <button type="button" data-action="edit-course">Crear Curso</button>
      <button type="button" data-action="navigate" data-page="create-task">Crear Tarea</button>
      <button type="button" data-action="navigate" data-page="assignment-management">Fijar Entrega</button>
      <button type="button" data-action="navigate" data-page="averages">Gestionar Promedios</button>
      <button type="button" data-action="navigate" data-page="members">Gestión de Alumnos</button>
      ${isAdmin() ? `<button type="button" data-action="navigate" data-page="payment-info">Gestión de Pagos ${paymentBadge()}</button><button type="button" data-action="navigate" data-page="certificates">Certificados y Diplomas</button>` : ""}
    </div></details>` : `<details class="admin-menu student-menu"><summary>Mi espacio</summary><div class="admin-menu-list">
      <button type="button" data-action="navigate" data-page="me-profile">👤 Mi Perfil</button>
      <button type="button" data-action="navigate" data-page="me-courses">📚 Mis Cursos</button>
      <button type="button" data-action="navigate" data-page="me-grades">📝 Mis Calificaciones</button>
      <button type="button" data-action="navigate" data-page="me-progress">📈 Mi Progreso</button>
    </div></details>`}<div class="profile">${avatar(state.profile.name, state.profile.photoUrl)}<span class="profile-name">${esc(state.profile.name)}<br><small>${esc(roleLabel(state.profile.role))}</small>${!isStaff() && state.studentAccess?.enabled ? ` <span class="badge green">Acceso Habilitado</span>` : ""}</span><button class="btn ghost small" data-action="logout">Salir</button></div></div></header>
    <div class="content">${content}</div></main></div>`;
}
async function getCourses() {
  const ref = collection(db, "courses");
  return docs(await getDocs(isStaff() ? ref : query(ref, where("published", "==", true))));
}
function managedUsersQuery() {
  const ref = collection(db, "users");
  return isAdmin() ? ref : query(ref, where("role", "==", "student"));
}
async function getEnrollments(courses) {
  const entries = await Promise.all(courses.map(async course => {
    const snap = await getDoc(doc(db, "courses", course.id, "enrollments", state.user.uid));
    return [course.id, snap.exists() ? snap.data() : null];
  }));
  return Object.fromEntries(entries);
}
async function getStudentAccess() {
  const [courses, profile] = await Promise.all([
    getCourses(), getDoc(doc(db, "users", state.user.uid))
  ]);
  if (!profile.exists()) throw new Error("No se pudo encontrar tu perfil.");
  const enrollments = await getEnrollments(courses);
  const accessAll = profile.data().accessAll === true;
  const available = courses.filter(course => accessAll || enrollments[course.id]);
  return { courses, enrollments, available, enabled: accessAll || available.length > 0 };
}
async function refreshCourseStats(courseId) {
  const [course, resources, supportPdf, quizzes] = await Promise.all([
    getDoc(courseRef(courseId)),
    getCountFromServer(collection(db, "courses", courseId, "resources")),
    getDoc(doc(db, "courses", courseId, "materials", "supportPdf")),
    getCountFromServer(query(courseCollection(courseId, "quizzes"), where("published", "==", true)))
  ]);
  if (!course.exists()) throw new Error("El curso ya no existe.");
  const courseData = course.data();
  if (courseData.supportPdfUrl) {
    if (!supportPdf.exists()) {
      await setDoc(doc(db, "courses", courseId, "materials", "supportPdf"), {
        title: "Material de apoyo",
        name: courseData.supportPdfName || "Material de apoyo.pdf",
        size: courseData.supportPdfSize || 0,
        storagePath: courseData.supportPdfPath || "",
        downloadUrl: courseData.supportPdfUrl,
        mimeType: "application/pdf",
        createdAt: serverTimestamp()
      });
    }
    await updateDoc(courseRef(courseId), {
      supportPdfUrl: deleteField(),
      supportPdfPath: deleteField(),
      supportPdfName: deleteField(),
      supportPdfSize: deleteField()
    });
  }
  const stats = {
    supportDocumentCount: resources.data().count + (supportPdf.exists() || courseData.supportPdfUrl ? 1 : 0),
    onlineTestCount: quizzes.data().count
  };
  if (courseData.supportDocumentCount !== stats.supportDocumentCount ||
      courseData.onlineTestCount !== stats.onlineTestCount) {
    await updateDoc(courseRef(courseId), stats);
  }
  return stats;
}
async function ensureCourseStats(courses) {
  return Promise.all(courses.map(async course => ({
    ...course, ...await refreshCourseStats(course.id)
  })));
}
function courseCard(course, enrolled) {
  const action = isStaff() ? "edit-course" : "open-course";
  const label = isStaff() ? "Editar curso →" : enrolled ? "Ver curso →" : "Conocer curso →";
  return `<article class="card"><div class="course-cover${course.coverImageUrl ? " has-image" : ""}">${course.coverImageUrl ? `<img src="${esc(course.coverImageUrl)}" alt="Portada de ${esc(course.title)}">` : `<span>FORMACIÓN ONLINE</span><b>✳</b>`}</div><div class="card-body">
    <span class="badge ${course.published ? "green" : "orange"}">${course.published ? "Disponible" : "Borrador"}</span>
    <h3>${esc(course.title)}</h3><div class="rich-content course-description">${richContent(course.description || "Un nuevo espacio para aprender.", course.descriptionHtml)}</div>
    <div class="course-card-meta"><span>📄 ${course.supportDocumentCount ? `${course.supportDocumentCount} documento${course.supportDocumentCount === 1 ? "" : "s"} de apoyo` : "Sin documentos de apoyo"}</span><span>📝 ${course.onlineTestCount ? `${course.onlineTestCount} prueba${course.onlineTestCount === 1 ? "" : "s"} online` : "Sin pruebas online"}</span></div>
    <button class="btn ${enrolled || isStaff() ? "secondary" : ""} small" data-action="${action}" data-id="${esc(course.id)}">${label}</button></div></article>`;
}
async function getDashboardAssignments() {
  const assignments = Array.isArray(state.assignments)
    ? state.assignments
    : docs(await getDocs(collection(db, "assignments")));
  state.assignments = assignments;
  return assignments
    .filter(item => parseDateKey(item.dueDate))
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || (a.title || "").localeCompare(b.title || ""));
}
function dashboardCalendar(assignments) {
  const monthKey = /^\d{4}-\d{2}$/.test(state.calendarMonth) ? state.calendarMonth : calendarMonthKey();
  const [year, month] = monthKey.split("-").map(Number);
  const firstDay = new Date(year, month - 1, 1, 12);
  const offset = (firstDay.getDay() + 6) % 7;
  const daysInMonth = new Date(year, month, 0).getDate();
  const cellCount = Math.ceil((offset + daysInMonth) / 7) * 7;
  const markedDates = new Map();
  assignments.forEach(item => markedDates.set(item.dueDate, (markedDates.get(item.dueDate) || 0) + 1));
  const monthLabel = firstDay.toLocaleDateString("es-CL", { month: "long", year: "numeric" });
  const weekdays = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];
  const days = Array.from({ length: cellCount }, (_, index) => {
    const day = index - offset + 1;
    if (day < 1 || day > daysInMonth) return `<span class="calendar-day calendar-day-empty" aria-hidden="true"></span>`;
    const date = `${monthKey}-${String(day).padStart(2, "0")}`;
    const count = markedDates.get(date) || 0;
    const classes = ["calendar-day", date === localDateKey() ? "calendar-day-today" : "", date === state.calendarSelectedDate ? "calendar-day-selected" : "", count ? "calendar-day-marked" : ""].filter(Boolean).join(" ");
    const label = `${day} de ${monthLabel}${count ? `, ${count} fecha${count === 1 ? "" : "s"} programada${count === 1 ? "" : "s"}` : ""}`;
    return `<button type="button" class="${classes}" data-action="calendar-date" data-date="${date}" aria-label="${esc(label)}" aria-pressed="${date === state.calendarSelectedDate}"><span>${day}</span>${count ? `<i>${count > 9 ? "9+" : count}</i>` : ""}</button>`;
  }).join("");
  return `<section class="panel assignment-calendar">
    <div class="assignment-calendar-head"><div><span class="badge">CALENDARIO</span><h2>Fechas importantes</h2></div><div class="calendar-month-controls"><button type="button" class="calendar-arrow" data-action="calendar-month" data-offset="-1" aria-label="Mes anterior">‹</button><button type="button" class="calendar-arrow" data-action="calendar-month" data-offset="1" aria-label="Mes siguiente">›</button></div></div>
    <h3 class="calendar-month-title">${esc(monthLabel)}</h3>
    <div class="calendar-grid calendar-weekdays" aria-hidden="true">${weekdays.map(day => `<span>${day}</span>`).join("")}</div>
    <div class="calendar-grid calendar-days">${days}</div>
    <div class="calendar-legend"><span><i></i> Fecha de entrega</span>${state.calendarSelectedDate ? `<button type="button" class="link-button" data-action="calendar-clear">Ver próximas fechas</button>` : `<small>Selecciona un día para ver sus actividades.</small>`}</div>
  </section>`;
}
function assignmentFileLink(submission, assignmentId, studentUid) {
  if (assignmentFileExpired(submission)) {
    return `<span class="muted">Archivo eliminado por retención (30 días).</span>`;
  }
  if (submission?.storageProvider === "supabase" && submission.filePath) {
    return `<button type="button" class="btn secondary small" data-action="download-assignment-file" data-id="${esc(assignmentId)}" data-uid="${esc(studentUid)}" data-assignment-file-download>${esc(submission.fileName || "Descargar archivo")} ↓</button>`;
  }
  const safeUrl = safeHttpsUrl(submission?.fileUrl || "");
  return safeUrl ? `<a class="btn secondary small" href="${esc(safeUrl)}" target="_blank" rel="noopener noreferrer">${esc(submission.fileName || "Descargar archivo")} ↗</a>` : "";
}
function assignmentFileExpired(submission) {
  if (submission?.storageProvider !== "supabase" || !submission.filePath) return false;
  const uploadedAt = submission.fileUploadedAt?.toDate?.();
  return uploadedAt instanceof Date && Date.now() - uploadedAt.getTime() >= assignmentFileRetentionMs;
}
function assignmentFileDeleteAction(submission, assignmentId, studentUid) {
  if (!submission?.filePath || submission.fileDeletedAt || assignmentFileExpired(submission)) return "";
  return `<button type="button" class="btn ghost small" data-action="delete-assignment-file" data-id="${esc(assignmentId)}" data-uid="${esc(studentUid)}">Confirmar descarga y eliminar archivo</button>`;
}
async function dashboardAssignmentCards(assignments) {
  const today = localDateKey();
  const visible = state.calendarSelectedDate
    ? assignments.filter(item => item.dueDate === state.calendarSelectedDate)
    : assignments.filter(item => item.dueDate >= today).slice(0, 6);
  const cards = await Promise.all(visible.map(async item => {
    const date = parseDateKey(item.dueDate);
    const submittedSnap = isStaff() ? null : await getDoc(doc(db, "assignments", item.id, "submissions", state.user.uid));
    const submission = isStaff() ? null : submittedSnap.exists() ? submittedSnap.data() : null;
    const expired = item.dueDate < today;
    const typeLabel = item.type === "exam" ? "Prueba" : "Trabajo";
    const submissionList = isStaff()
      ? `<div class="assignment-submissions"><button type="button" class="link-button" data-action="load-assignment-submissions" data-id="${esc(item.id)}" aria-expanded="false">Ver entregas recibidas</button><div class="assignment-submission-list" hidden></div></div>`
      : `<div class="assignment-student-status">${submission
        ? `<span class="badge green">Entrega enviada</span><small>Último envío: ${esc(shortDate(submission.updatedAt))}</small>${submission.fileDeletedAt ? `<small>El profesor eliminó el archivo después de confirmar su descarga.</small>` : assignmentFileExpired(submission) ? `<small>El archivo se eliminó automáticamente después de 30 días.</small>` : ""}<div class="row-actions">${assignmentFileLink(submission, item.id, state.user.uid)}${submission.link ? resourceLink(submission.link) : ""}</div>`
        : `<span class="badge orange">${expired ? "Plazo vencido" : "Pendiente"}</span>`}</div>`;
    const studentAction = !isStaff() && !expired
      ? `<div class="assignment-card-action"><button type="button" class="btn small" data-action="toggle-assignment-form" data-id="${esc(item.id)}" data-submitted="${submission ? "true" : "false"}" aria-expanded="false">${submission ? "Actualizar entrega" : "Entregar"}</button></div>
        <form class="assignment-delivery-form" data-form="assignment-submit" data-id="${esc(item.id)}" enctype="multipart/form-data" hidden>
          <label class="field"><span>Foto o documento (opcional)</span><input type="file" name="file" accept="image/jpeg,image/png,image/webp,image/gif,image/heic,application/pdf,application/msword,application/rtf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/vnd.oasis.opendocument.text,text/plain,.jpg,.jpeg,.png,.webp,.gif,.heic,.heif,.pdf,.doc,.docx,.odt,.rtf,.txt,.xls,.xlsx,.ppt,.pptx"><small>Fotos, PDF, Word, Excel, PowerPoint, ODT, RTF o texto · máximo 20 MB.</small></label>
          <label class="field"><span>Enlace seguro (opcional)</span><input type="url" name="link" maxlength="2048" placeholder="https://..."><small>Puedes enviar un archivo, un enlace HTTPS o ambos.</small></label>
          ${submission ? `<small>Al enviar de nuevo, se reemplazará tu entrega anterior.</small>` : ""}
          <button type="submit" class="btn small">Enviar entrega</button>
        </form>`
      : "";
    const monthShort = date.toLocaleDateString("es-CL", { month: "short" }).replace(".", "");
    return `<article class="assignment-card">
      <div class="assignment-date"><small>PLAZO</small><strong>${date.getDate()}</strong><span>${esc(monthShort)}</span></div>
      <div class="assignment-card-main"><div class="assignment-card-title"><span class="badge">${typeLabel}</span><small>${esc(assignmentDateLabel(item.dueDate))}</small></div><h3>${esc(item.title || "Actividad sin título")}</h3>${item.description ? `<p class="pre">${esc(item.description)}</p>` : ""}${submissionList}</div>
      ${isStaff() ? "" : `${studentAction}`}
    </article>`;
  }));
  const selectedLabel = state.calendarSelectedDate ? assignmentDateLabel(state.calendarSelectedDate) : "Próximas fechas";
  return `<section class="assignment-feed"><div class="panel assignment-list-panel">
    <div class="assignment-list-heading"><div><span class="badge">${state.calendarSelectedDate ? "DÍA SELECCIONADO" : "AGENDA"}</span><h2>${esc(selectedLabel)}</h2></div><small>${visible.length} actividad${visible.length === 1 ? "" : "es"}</small></div>
    <div class="assignment-card-list">${cards.length ? cards.join("") : empty(state.calendarSelectedDate ? "Sin actividades en este día" : "No hay fechas próximas", state.calendarSelectedDate ? "Elige otro día del calendario para consultar sus entregas." : "Las nuevas pruebas y trabajos aparecerán aquí.")}</div>
  </div></section>`;
}
async function assignmentDashboard(assignments) {
  const createForm = isStaff() ? `<section class="panel assignment-create-panel">
    <div><span class="badge">NUEVA ACTIVIDAD</span><h2>Programa una entrega</h2><p>Elige el tipo y la fecha límite. La actividad aparecerá en el calendario de tus alumnos.</p></div>
    <form class="form-grid" data-form="assignment-create">
      <div class="assignment-create-fields">${field("Título", "title", "", { required: true, maxlength: 120 })}
        <div class="field"><label for="assignment-type">Tipo de actividad</label><select id="assignment-type" name="type"><option value="work">Trabajo</option><option value="exam">Prueba</option></select></div>
        ${field("Fecha de entrega", "dueDate", localDateKey(), { type: "date", required: true, min: localDateKey() })}</div>
      ${field("Indicaciones para el alumno (opcional)", "description", "", { textarea: true, maxlength: 1500 })}
      <div><button type="submit" class="btn">Agregar al calendario →</button></div>
    </form>
  </section>` : "";
  return `<section class="assignment-dashboard" aria-label="Calendario de pruebas y trabajos">
    ${createForm}
    <div class="assignment-overview">${dashboardCalendar(assignments)}${await dashboardAssignmentCards(assignments)}</div>
  </section>`;
}
async function dashboard() {
  const [courses, curriculumSnap, assignmentItems, announcementSnap] = await Promise.all([
    isStaff() ? getCourses() : Promise.resolve(state.studentAccess.courses),
    getDoc(doc(db, "settings", "curriculum")),
    getDashboardAssignments(),
    getDocs(collection(db, "announcements"))
  ]);
  const mine = isStaff() ? [] : state.studentAccess.available;
  const curriculum = curriculumSnap.exists() ? curriculumSnap.data() : null;
  const announcements = byNewest(docs(announcementSnap)).slice(0, 3);
  return `${pageHead(`Hola, ${state.profile.name.split(" ")[0]} 👋`, isStaff() ? "Administra los cursos y la comunidad de tu aula." : "Tu aprendizaje comienza aquí.")}
    <div class="hero"><div><span class="badge">${isStaff() ? "ADMINISTRACIÓN DEL AULA" : "TU AULA, A TU RITMO"}</span><h2>${isStaff() ? "Tu aula, organizada en un solo lugar." : "Un buen día para aprender algo nuevo."}</h2><p>${isStaff() ? "Gestiona los cursos, revisa las novedades y acompaña a tus alumnos." : "Explora tus cursos, sigue tu progreso y descubre todo lo que puedes lograr."}</p>${isStaff() ? "" : `<button class="btn secondary hero-courses" data-action="navigate" data-page="my-courses">Ver Cursos disponibles →</button>`}</div><div class="hero-symbol">✳</div></div>
    ${isStaff() ? "" : await dailyVerseCard()}
    ${isStaff() ? "" : `<section class="panel curriculum-panel"><span class="badge">MALLA CURRICULAR</span><h2>${esc(curriculum?.title || "Plan de formación")}</h2><div class="rich-content">${richContent(curriculum?.body || "El administrador aún no ha publicado la malla curricular.", curriculum?.bodyHtml)}</div></section>`}
    <div class="stats"><div class="stat"><span class="stat-icon">▣</span><div><strong>${isStaff() ? courses.length : mine.length}</strong><small>${isStaff() ? "Cursos administrados" : "Mis cursos"}</small></div></div><div class="stat"><span class="stat-icon">▦</span><div><strong>${isStaff() ? courses.filter(c => c.published).length : mine.length}</strong><small>Cursos disponibles</small></div></div><div class="stat"><span class="stat-icon">◉</span><div><strong>${announcements.length}</strong><small>Anuncios recientes</small></div></div></div>
    ${await assignmentDashboard(assignmentItems)}
    ${isStaff() ? "" : `<div class="section-head"><h2>Continúa aprendiendo</h2><button class="link-button" data-action="navigate" data-page="my-courses">Ver mis cursos →</button></div>
    ${mine.length ? `<div class="cards">${mine.slice(0, 3).map(c => courseCard(c, true)).join("")}</div>` : `<div class="panel">${empty("Aún no tienes cursos habilitados", "Explora el catálogo y consulta el acceso dentro del curso que te interesa.")}<div style="text-align:center"><button class="btn secondary" data-action="navigate" data-page="catalog">Explorar cursos</button></div></div>`}`}
    <div class="section-head"><h2>Novedades del aula</h2><button class="link-button" data-action="navigate" data-page="announcements">Ver todos →</button></div>
    <div class="panel stack">${announcements.length ? (await Promise.all(announcements.map(announcementHtml))).join("") : empty("Sin anuncios por ahora", "Las novedades aparecerán aquí.")}</div>`;
}
async function paymentPage() {
  const settings = await paymentSettings();
  const requests = byNewest(docs(await getDocs(query(collection(db, "paymentRequests"), where("userId", "==", state.user.uid)))));
  const courses = await getCourses();
  const url = settings && paymentUrl(settings.url);
  const courseMode = settings?.scope === "course";
  const configured = url && (settings.scope === "all" || courseMode);
  return `${pageHead("Pago de cursos", "Importe: $15.000 pesos chilenos. La aprobación es manual.")}
    <div class="panel form-grid">${configured ? `<p>${courseMode ? "Este pago cubre un curso; selecciónalo al informar el pago." : "Este pago cubre todos los cursos."} Paga en Mercado Pago y vuelve para informar el número de operación.</p>
      <div><a class="btn" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Pagar $15.000 con tarjeta ↗</a></div>
      <form class="form-grid" data-form="payment-request" data-scope="${esc(settings.scope)}" data-payment-url="${esc(url)}">
        ${courseMode ? `<div class="field"><label for="payment-course">Curso</label><select id="payment-course" name="courseId" required><option value="">Selecciona un curso</option>${courses.filter(c => c.published).map(c => `<option value="${esc(c.id)}" ${state.course === c.id ? "selected" : ""}>${esc(c.title)}</option>`).join("")}</select></div>` : ""}
        ${field("Número de operación de Mercado Pago", "reference", "", { required: true, maxlength: 64 })}
        <p class="muted">Solo escribe el número de operación. Nunca ingreses números de tarjeta, contraseñas ni códigos de seguridad. El administrador verificará el importe y el titular antes de aprobar.</p>
        <div><button class="btn secondary">Informar pago para revisión</button></div></form>`
    : `<p>El administrador todavía no ha configurado el enlace de pago. Contacta al aula antes de pagar.</p>`}</div>
    <div class="section-head"><h2>Mis pagos informados</h2></div><div class="panel rows">${requests.length ? requests.map(request => `<div class="row"><div><strong>${esc(request.reference)}</strong><p>${request.scope === "all" ? "Todos los cursos" : esc(courses.find(c => c.id === request.courseId)?.title || "Curso no disponible")} · $15.000 CLP</p></div><span class="badge ${request.status === "paid" ? "green" : "orange"}">${request.status === "paid" ? request.accessGrantedAt ? "Pago confirmado · acceso habilitado" : "Pago confirmado · falta habilitar acceso" : "Pendiente de revisión"}</span></div>`).join("") : empty("Sin pagos informados", "El pago no se confirma automáticamente.")}</div>`;
}
async function announcementHtml(item) {
  const [commentsSnap, requestsSnap] = await Promise.all([
    getDocs(collection(db, "announcements", item.id, "comments")),
    isStaff() ? Promise.resolve(null) : getDocs(query(collection(db, "paymentRequests"), where("userId", "==", state.user.uid)))
  ]);
  const comments = byNewest(docs(commentsSnap));
  const verifiedRequest = requestsSnap && docs(requestsSnap).find(request =>
    request.status === "paid" && request.verifiedAt
  );
  return `<article class="announcement"><h3>${esc(item.title)}</h3><div class="rich-content">${richContent(item.body, item.bodyHtml)}</div><small>${esc(shortDate(item.createdAt))}</small>
    <div class="announcement-comments"><h4>Comentarios${comments.length ? ` (${comments.length})` : ""}</h4>
      ${comments.length ? `<div class="stack">${comments.map(comment => `<div class="announcement-comment"><strong>${esc(comment.userName)}</strong><p class="pre">${esc(comment.body)}</p><small>${esc(shortDate(comment.createdAt))}</small></div>`).join("")}</div>` : `<p class="muted">Todavía no hay comentarios.</p>`}
      ${verifiedRequest ? `<form class="announcement-comment-form" data-form="announcement-comment" data-id="${esc(item.id)}" data-payment-request="${esc(verifiedRequest.id)}">${field("Escribe un comentario", "body", "", { textarea: true, required: true, maxlength: 1000 })}<button class="btn secondary small">Comentar</button></form>` : isStaff() ? "" : `<small class="muted">Para comentar necesitas un pago verificado.</small>`}
    </div></article>`;
}
async function courseListing(mineOnly) {
  let courses = isStaff() ? await getCourses() : state.studentAccess.courses;
  if (isStaff()) courses = await ensureCourseStats(courses);
  const enrollments = isStaff() ? {} : state.studentAccess.enrollments;
  const available = isStaff() ? courses : state.studentAccess.available;
  const visible = mineOnly ? available : courses.filter(c => c.published || isStaff());
  return `${pageHead(mineOnly ? "Mis cursos" : "Explora nuestros cursos", mineOnly ? "Tu formación en un solo lugar." : "Encuentra tu próxima oportunidad de aprendizaje.")}
    ${visible.length ? `<div class="cards">${visible.map(c => courseCard(c, enrollments[c.id] || available.some(item => item.id === c.id))).join("")}</div>` : `<div class="panel">${empty("No hay cursos para mostrar", mineOnly ? "Todavía no tienes cursos habilitados. Consulta el acceso desde el catálogo." : "Pronto habrá cursos disponibles.")}</div>`}`;
}
async function announcementsPage() {
  const items = byNewest(docs(await getDocs(collection(db, "announcements"))));
  return `${pageHead("Anuncios", "Mantente al día con las novedades del aula.", isStaff() ? `<button class="btn" data-action="new-announcement">+ Crear anuncio</button>` : "")}<div class="panel stack">${items.length ? (await Promise.all(items.map(announcementHtml))).join("") : empty("No hay anuncios", "Vuelve más tarde para conocer las novedades.")}</div>`;
}
async function coursePage() {
  const ref = courseRef(state.course);
  const snap = await getDoc(ref);
  if (!snap.exists()) throw new Error("El curso ya no existe.");
  const course = snap.data();
  const enrollmentSnap = await getDoc(doc(db, "courses", state.course, "enrollments", state.user.uid));
  const enrollment = enrollmentSnap.exists() ? enrollmentSnap.data() : null;
  let heading = `${back("back-catalog")} ${pageHead(course.title, course.description || "Tu espacio de aprendizaje.", "", course.descriptionHtml)}${course.coverImageUrl ? `<img class="course-detail-cover" src="${esc(course.coverImageUrl)}" alt="Portada de ${esc(course.title)}">` : ""}`;
  if (!enrollment && !isStaff()) {
    const profile = await getDoc(doc(db, "users", state.user.uid));
    const accessAll = profile.exists() && profile.data().accessAll === true;
    return `${heading}<div class="panel"><h2>Comienza tu aprendizaje</h2>${accessAll ? `<p>Tienes acceso habilitado a todos los cursos. Activa este curso para guardar tu progreso.</p><button class="btn" data-action="enroll">Activar curso →</button>` : `<p>Para acceder necesitas un pago confirmado y la autorización del administrador.</p><button class="btn" data-action="navigate" data-page="payment">Consultar pago →</button>`}</div>`;
  }
  const [tasks, topics, resources, materials] = await Promise.all([
    "tasks", "topics", "resources", "materials"
  ].map(async name => sorted(docs(await getDocs(courseCollection(state.course, name))))));
  const meeting = materials.find(material => material.id === "meeting");
  if (meeting?.url) heading += `<div class="course-meeting-link"><a class="btn" href="${esc(meeting.url)}" target="_blank" rel="noopener noreferrer">Unirse a la reunión de Google Meet ↗</a></div>`;
  const quizzes = state.tab !== "quizzes" || state.exam ? [] : isStaff()
    ? sorted(docs(await getDocs(courseCollection(state.course, "quizzes"))))
    : await listStudentExams(state.course);
  const tabs = [
    ["topics", "Temas"],
    ["resources", "Documentos"],
    ["tasks", "Actividades"],
    ["quizzes", "Pruebas"]
  ];
  let body = "";
  if (state.tab === "topics") {
    body = topics.length ? topics.map(topic => `<article class="panel topic-card">${topic.imageUrl ? `<img class="topic-image" src="${esc(topic.imageUrl)}" alt="Imagen de ${esc(topic.title)}">` : ""}
        <div><span class="badge">Tema de estudio</span><h3>${esc(topic.title)}</h3><div class="rich-content">${richContent(topic.description, topic.descriptionHtml)}</div></div></article>`).join("")
      : empty("Sin temas todavía", "El temario del curso aparecerá aquí.");
  } else if (state.tab === "resources") {
    const supportPdf = materials.find(material => material.id === "supportPdf");
    const supportPdfHtml = supportPdf
      ? `<article class="row"><div class="resource-icon">📄</div><div><h3>Material de apoyo</h3><p>${esc(supportPdf.name)}</p></div>${resourceLink(supportPdf.downloadUrl)}</article>`
      : course.supportPdfUrl
        ? `<article class="row"><div class="resource-icon">📄</div><div><h3>Material de apoyo</h3><p>${esc(course.supportPdfName || "Material de apoyo.pdf")}</p></div>${resourceLink(course.supportPdfUrl)}</article>`
        : "";
    body = `<p class="muted">Consulta y descarga los documentos que el profesor comparte como material de apoyo. Los materiales anteriores siguen disponibles.</p>` + supportPdfHtml + (resources.length ? resources.map(resource => `<article class="row"><div class="resource-icon">📄</div><div style="flex:1"><h3>${esc(resource.title)}</h3><p>${esc(resource.name)}${resource.size ? ` · ${fileSize(resource.size)}` : ""}</p>${resource.imageData ? `<img class="material-image" src="${esc(resource.imageData)}" alt="${esc(resource.title)}">` : ""}</div>${resource.imageData ? `<a class="btn secondary small" href="${esc(resource.imageData)}" download="imagen-curso.jpg">Descargar imagen</a>` : resource.storageProvider === "supabase" ? `<button type="button" class="btn secondary small" data-action="download-material" data-id="${esc(resource.id)}">Descargar ↓</button>` : resourceLink(resource.downloadUrl)}</article>`).join("") : supportPdfHtml ? "" : empty("Sin documentos", "Los materiales del curso aparecerán aquí."));
  } else if (state.tab === "tasks") {
    const submissions = await Promise.all(tasks.map(async task => {
      if (!enrollment) return null;
      const submission = await getDoc(doc(db, "courses", state.course, "tasks", task.id, "submissions", state.user.uid));
      return submission.exists() ? submission.data() : null;
    }));
    body = `<p class="muted">Revisa las instrucciones de cada actividad, envía tu respuesta y consulta las calificaciones o comentarios del profesor.</p>` + (tasks.length ? tasks.map((task, i) => {
      const submission = submissions[i];
      return `<article class="panel"><h3>${esc(task.title)}</h3><div class="rich-content">${richContent(task.description, task.descriptionHtml)}</div>${task.dueDate ? `<p><small>Fecha orientativa: ${esc(task.dueDate)}</small></p>` : ""}
        ${enrollment ? `<form method="post" class="form-grid" data-form="submission" data-id="${esc(task.id)}">${field("Tu respuesta o enlace de entrega", "text", submission?.text || "", { id: `text-${task.id}`, textarea: true, required: true, maxlength: 10000 })}
        ${submission?.grade !== undefined ? `<div class="badge green">Calificación: ${esc(submission.grade)} / 100</div><p class="pre">Comentarios: ${esc(submission.feedback || "Sin comentarios")}</p>` : `<button class="btn small" type="submit">${submission ? "Actualizar entrega" : "Enviar actividad"}</button>`}</form>` : `<p class="muted">Vista de administrador. Las entregas se revisan desde Administración.</p>`}</article>`;
    }).join("") : empty("Sin actividades todavía", "Las actividades aparecerán aquí."));
  } else if (state.exam) {
    body = `<article class="panel exam"><div class="section-head"><div><span class="badge orange">PRUEBA EN CURSO</span><h2>${esc(state.exam.title)}</h2></div><strong>Tiempo restante: <span id="exam-countdown">--:--</span></strong></div>
      <p class="muted">No cierres esta página. La prueba solo puede entregarse una vez.</p>
      <form class="form-grid" data-form="exam" data-id="${esc(state.exam.id)}">
        ${state.exam.questions.map((question, index) => `<div class="exam-question"><strong>${index + 1}. ${esc(question.question)}</strong>${question.options.map((option, optionIndex) => `<label class="quiz-option"><input type="radio" name="q${index}" value="${optionIndex}" required> ${esc(option)}</label>`).join("")}</div>`).join("")}
        <button class="btn">Enviar prueba</button>
      </form></article>`;
  } else {
    body = `<p class="muted">Rinde evaluaciones en línea con tiempo limitado. Tu calificación estará disponible después de la revisión del administrador.</p>` + (quizzes.length ? quizzes.map(q => `<article class="panel"><div class="section-head"><div><h3>${esc(q.title)}</h3><div class="rich-content muted">${richContent(q.description || `${q.questionCount ?? (q.questions || []).length} preguntas`, q.descriptionHtml)}</div></div><span class="badge ${q.graded ? "green" : "orange"}">${q.submitted ? q.graded ? `Resultado: ${esc(q.percentage)}%` : "Pendiente de calificación" : `${esc(q.timeLimit || 30)} min`}</span></div>
      ${isStaff() ? `<button class="btn secondary small" data-action="manage-course">Gestionar pruebas</button>` : q.submitted ? `<p>${q.graded ? `Prueba calificada: <strong>${esc(q.score)} de ${esc(q.questionCount)}</strong>.` : "Tus respuestas están guardadas. El administrador debe revisar la entrega para calcular tu nota."}</p>` : q.expired ? `<p>El tiempo de este intento terminó. Contacta al profesor para solicitar otro intento.</p>` : `<button class="btn small" data-action="start-exam" data-id="${esc(q.id)}" data-title="${esc(q.title)}">${q.started ? "Continuar prueba" : "Comenzar prueba"} →</button>`}</article>`).join("") : empty("Sin pruebas disponibles", "El administrador debe publicar las pruebas desde Gestionar contenido."));
  }
  setTimeout(() => startExamCountdown(state.exam), 0);
  return `${heading}<div class="section-head"><h2>Contenido del curso</h2></div><div class="tabs">${tabs.map(([id, label]) => `<button class="${state.tab === id ? "active" : ""}" data-action="tab" data-tab="${id}">${label}</button>`).join("")}</div><div class="stack">${body}</div>`;
}

function startExamCountdown(exam) {
  if (!exam?.expiresAt) return;
  const target = document.querySelector("#exam-countdown");
  const update = () => {
    if (!target?.isConnected || state.exam?.id !== exam.id) return;
    const remaining = Math.max(0, exam.expiresAt - Date.now());
    target.textContent = `${Math.floor(remaining / 60000).toString().padStart(2, "0")}:${Math.floor(remaining % 60000 / 1000).toString().padStart(2, "0")}`;
    if (remaining <= 0) {
      target.textContent = "Tiempo terminado";
      const submit = target.closest(".exam")?.querySelector('button[type="submit"], button:not([type])');
      if (submit) submit.disabled = true;
      return;
    }
    setTimeout(update, 1000);
  };
  update();
}
async function adminPage() {
  if (!isStaff()) throw new Error("Solo los profesores y administradores pueden acceder a esta sección.");
  const courses = await ensureCourseStats(await getCourses());
  const [usersSnap, assignmentItems] = await Promise.all([
    getDocs(managedUsersQuery()),
    getDashboardAssignments()
  ]);
  const users = docs(usersSnap);
  return `${pageHead("Administración", "Gestiona el contenido y la comunidad de tu aula.", isAdmin() ? `<button class="btn secondary" data-action="navigate" data-page="settings">⚙ Configuración</button>` : "")}
    ${await assignmentDashboard(assignmentItems)}
    <div class="stats"><div class="stat"><span class="stat-icon">▦</span><div><strong>${courses.length}</strong><small>Cursos creados</small></div></div><div class="stat"><span class="stat-icon">♙</span><div><strong>${users.length}</strong><small>Usuarios registrados</small></div></div></div>
    <div class="section-head"><h2>Cursos</h2><button class="btn small" data-action="edit-course">+ Crear curso</button></div>
    <div class="panel rows">${courses.length ? courses.map(c => `<div class="row"><div><h3>${esc(c.title)}</h3><p>${c.published ? "Publicado" : "Borrador"}</p><div class="rich-content muted">${richContent(c.description || "Sin descripción", c.descriptionHtml)}</div></div><div class="row-actions"><button class="btn secondary small" data-action="manage-course" data-id="${esc(c.id)}">Gestionar contenido</button><button class="btn ghost small" data-action="edit-course" data-id="${esc(c.id)}">Editar</button></div></div>`).join("") : empty("Aún no hay cursos", "Crea el primer curso para comenzar.")}</div>`;
}
async function taskCoursesPage(review) {
  if (!isStaff()) throw new Error("Solo los profesores y administradores pueden gestionar tareas.");
  const courses = await getCourses();
  const tasksByCourse = review ? await Promise.all(courses.map(async course =>
    sorted(docs(await getDocs(courseCollection(course.id, "tasks"))))
  )) : [];
  return `${pageHead(review ? "Revisar tareas" : "Crear tarea", review ? "Selecciona una actividad para revisar sus entregas." : "Selecciona el curso en el que deseas crear una tarea.")}
    <div class="stack">${courses.length ? courses.map((course, index) => `<section class="panel"><div class="section-head"><h2>${esc(course.title)}</h2>${review ? "" : `<button class="btn small" data-action="create-course-task" data-id="${esc(course.id)}">Crear tarea</button>`}</div>
      ${review ? tasksByCourse[index].length ? `<div class="rows">${tasksByCourse[index].map(task => `<div class="row"><strong>${esc(task.title)}</strong><button class="btn secondary small" data-action="review-course-task" data-course="${esc(course.id)}" data-id="${esc(task.id)}">Revisar entregas</button></div>`).join("")}</div>` : `<p class="muted">Este curso no tiene tareas.</p>` : ""}
    </section>`).join("") : `<div class="panel">${empty("No hay cursos", "Crea un curso para gestionar sus tareas.")}</div>`}</div>`;
}
async function averagesPage() {
  if (!isStaff()) throw new Error("Solo los profesores y administradores pueden consultar promedios.");
  const courses = await getCourses();
  return `${pageHead("Gestionar promedios", "Selecciona un curso para consultar los promedios de sus alumnos.")}
    <div class="panel rows">${courses.length ? courses.map(course => `<div class="row"><strong>${esc(course.title)}</strong><button class="btn secondary small" data-action="course-averages" data-id="${esc(course.id)}">Ver promedios</button></div>`).join("") : empty("No hay cursos", "Crea un curso para consultar sus promedios.")}</div>`;
}
async function courseAveragesPage() {
  if (!isStaff()) throw new Error("Solo los profesores y administradores pueden consultar promedios.");
  const [courseSnap, usersSnap, enrollmentsSnap, tasksSnap, examsSnap, quizzesSnap] = await Promise.all([
    getDoc(courseRef(state.course)), getDocs(managedUsersQuery()),
    getDocs(courseCollection(state.course, "enrollments")), getDocs(courseCollection(state.course, "tasks")),
    getDocs(courseCollection(state.course, "exams")), getDocs(courseCollection(state.course, "quizzes"))
  ]);
  if (!courseSnap.exists()) throw new Error("El curso ya no existe.");
  const users = new Map(docs(usersSnap).map(user => [user.id, user]));
  const exams = docs(examsSnap);
  const quizzes = docs(quizzesSnap);
  const taskSubmissions = (await Promise.all(docs(tasksSnap).map(async task =>
    docs(await getDocs(collection(db, "courses", state.course, "tasks", task.id, "submissions"))).map(submission => ({ ...submission, title: task.title }))
  ))).flat();
  const examAttempts = (await Promise.all(exams.map(async exam =>
    docs(await getDocs(collection(db, "courses", state.course, "exams", exam.id, "attempts"))).map(attempt => ({ ...attempt, title: exam.title }))
  ))).flat();
  const legacyAttempts = (await Promise.all(quizzes.filter(quiz =>
    !exams.some(exam => exam.id === quiz.id && exam.migrationComplete === true)
  ).map(async quiz => {
    const currentIds = new Set(docs(await getDocs(collection(db, "courses", state.course, "exams", quiz.id, "attempts"))).map(attempt => attempt.id));
    const legacy = docs(await getDocs(collection(db, "courses", state.course, "quizzes", quiz.id, "attempts")));
    return legacy.filter(attempt => !currentIds.has(attempt.id)).map(attempt => ({
      ...attempt, title: quiz.title, questionCount: (attempt.questions || quiz.questions || []).length
    }));
  }))).flat();
  const averages = courseGradeAverages(taskSubmissions, [...examAttempts, ...legacyAttempts]);
  const studentIds = new Set([...docs(enrollmentsSnap).map(enrollment => enrollment.id), ...averages.keys()]);
  const students = Array.from(studentIds, id => ({ id, ...users.get(id) })).sort((a, b) =>
    (a.name || "").localeCompare(b.name || "", "es")
  );
  state.gradeReports = new Map(students.map(student => [student.id, {
    student: student.name || "Usuario sin perfil", email: student.email || "",
    course: courseSnap.data().title, result: averages.get(student.id)
  }]));
  return `${back("back-averages")} ${pageHead(`Promedios: ${courseSnap.data().title}`, "Consulta las notas de los alumnos de este curso.")}
    <p class="muted">Tareas y pruebas calificadas tienen igual ponderación. Conversión lineal: 0 % = 1,0 y 100 % = 7,0. Las entregas sin calificar no se incluyen; las pruebas se califican al revisar sus resultados.</p>
    <div class="panel table-wrap">${students.length ? `<table><thead><tr><th>Alumno</th><th>Evaluaciones calificadas</th><th>Promedio</th><th>Informe</th></tr></thead><tbody>${students.map(student => {
      const result = averages.get(student.id);
      return `<tr><td>${esc(student.name || "Usuario sin perfil")}</td><td>${result ? `<details><summary>${result.count} · Ver detalle</summary><ul class="grade-details">${result.details.map(detail => `<li>${esc(detail.type)}: ${esc(detail.title)} · ${esc(detail.percentage.toFixed(1).replace(".", ","))} % · nota ${esc((1 + 6 * detail.percentage / 100).toFixed(1).replace(".", ","))}</li>`).join("")}</ul></details>` : "0"}</td><td>${result ? esc(result.average.toFixed(1).replace(".", ",")) : "Sin calificaciones"}</td><td>${result ? `<button class="btn secondary small" data-action="share-grade-report" data-id="${esc(student.id)}">Enviar PDF</button>` : ""}</td></tr>`;
    }).join("")}</tbody></table>` : empty("Sin alumnos inscritos", "Los promedios aparecerán cuando los alumnos participen en el curso.")}</div>`;
}
// El directorio público (solo nombre y foto) se mantiene desde el cliente porque no hay Cloud Functions.
async function syncDirectoryProfiles() {
  const entry = user => ({ name: user.name || "", photoUrl: user.photoUrl || "" });
  try {
    if (isStaff()) {
      const users = docs(await getDocs(query(collection(db, "users"), where("role", "==", "student"))));
      await Promise.all(users.filter(user => !suspensionOf(user).active).map(user => setDoc(doc(db, "directory", user.id), entry(user))));
    } else if (state.profile?.role === "student") {
      await setDoc(doc(db, "directory", state.user.uid), entry(state.profile));
    }
  } catch (error) {
    console.warn("No se pudo actualizar el directorio.", error);
  }
}
async function ownCourseGrades() {
  const uid = state.user.uid;
  const courses = await getCourses();
  const results = await Promise.all(courses.map(async course => {
    try {
      const base = ["courses", course.id];
      const enrollment = await getDoc(doc(db, ...base, "enrollments", uid));
      if (!enrollment.exists()) return null;
      const [tasksSnap, examsSnap] = await Promise.all([
        getDocs(collection(db, ...base, "tasks")),
        getDocs(query(collection(db, ...base, "exams"), where("published", "==", true)))
      ]);
      const exams = docs(examsSnap);
      const taskSubmissions = (await Promise.all(docs(tasksSnap).map(async task => {
        const snap = await getDoc(doc(db, ...base, "tasks", task.id, "submissions", uid));
        return snap.exists() ? { ...snap.data(), id: uid, title: task.title } : null;
      }))).filter(Boolean);
      const examAttempts = (await Promise.all(exams.map(async exam => {
        const snap = await getDoc(doc(db, ...base, "exams", exam.id, "attempts", uid));
        return snap.exists() ? { ...snap.data(), id: uid, title: exam.title } : null;
      }))).filter(Boolean);
      return { id: course.id, title: course.title || "Curso sin título", paid: true, taskCount: tasksSnap.size, examCount: exams.length, taskSubmissions, examAttempts };
    } catch (error) {
      console.warn("No se pudieron leer las notas de un curso.", error);
      return null;
    }
  }));
  return results.filter(Boolean);
}
const gradeText = value => value.toFixed(1).replace(".", ",");
const noteFromPercentage = percentage => 1 + 6 * percentage / 100;
async function studentSpacePage(page) {
  if (page === "me-profile") return `${pageHead("Mi perfil", "Edita tus datos y tu foto.")}${await profilePage()}`;
  if (page === "me-courses") {
    const { courses, available } = state.studentAccess;
    const owned = new Set(available.map(course => course.id));
    const toBuy = courses.filter(course => !owned.has(course.id));
    const grid = (list, enrolled) => list.length ? `<div class="cards">${list.map(course => courseCard(course, enrolled)).join("")}</div>` : "";
    return `${pageHead("Mis cursos", "Tus cursos habilitados y los disponibles para adquirir.")}
      <div class="section-head"><h2>Cursos pagados y habilitados</h2></div>
      ${grid(available, true) || `<div class="panel">${empty("Aún no tienes cursos habilitados", "Cuando tu pago sea confirmado, tus cursos aparecerán aquí.")}</div>`}
      <div class="section-head"><h2>Disponibles para compra</h2><button class="link-button" data-action="navigate" data-page="payment">Informar un pago →</button></div>
      ${grid(toBuy, false) || `<div class="panel">${empty("No hay más cursos por adquirir", "Ya tienes acceso a todos los cursos publicados.")}</div>`}`;
  }
  const results = await ownCourseGrades();
  if (page === "me-grades") {
    const averages = [];
    const blocks = results.map(course => {
      const rows = [];
      const add = (title, type, result, percentage) => rows.push(`<tr><td>${esc(title || "Sin título")}</td><td>${type}</td><td>${result}</td><td>${percentage === null ? "—" : `<strong>${gradeText(noteFromPercentage(percentage))}</strong>`}</td></tr>`);
      course.taskSubmissions.forEach(task => {
        const graded = typeof task.grade === "number";
        add(task.title, "Tarea", graded ? `${esc(task.grade)} / 100` : "Pendiente de revisión", graded ? task.grade : null);
      });
      course.examAttempts.forEach(attempt => {
        const graded = !!attempt.submittedAt && Number.isInteger(attempt.score) && attempt.questionCount > 0;
        add(attempt.title, "Prueba", graded ? `${attempt.score} de ${attempt.questionCount} correctas (${Math.round(attempt.score / attempt.questionCount * 100)}%)` : "Sin finalizar", graded ? attempt.score / attempt.questionCount * 100 : null);
      });
      let average = null;
      try { average = courseGradeAverages(course.taskSubmissions, course.examAttempts).get(state.user.uid)?.average ?? null; } catch (error) { console.warn(error); }
      if (average !== null) averages.push(average);
      return `<section class="panel"><div class="section-head" style="margin-top:0"><h2>${esc(course.title)}</h2><span class="badge ${average === null ? "orange" : "green"}">Promedio: ${average === null ? "Sin calificaciones" : gradeText(average)}</span></div>
        ${rows.length ? `<div class="table-wrap"><table><thead><tr><th>Evaluación</th><th>Tipo</th><th>Resultado</th><th>Nota</th></tr></thead><tbody>${rows.join("")}</tbody></table></div>` : `<p class="muted">Aún no tienes pruebas ni tareas realizadas en este curso.</p>`}</section>`;
    });
    const general = averages.length ? gradeText(averages.reduce((sum, value) => sum + value, 0) / averages.length) : "Sin calificaciones";
    return `${pageHead("Mis calificaciones", "Resultados de tus pruebas y tareas en escala de 1,0 a 7,0.")}
      <div class="stats"><div class="stat"><span class="stat-icon">★</span><div><strong>${esc(general)}</strong><small>Promedio general</small></div></div></div>
      <div class="stack">${blocks.join("") || `<div class="panel">${empty("Sin calificaciones todavía", "Tus resultados aparecerán aquí cuando realices pruebas o tareas.")}</div>`}</div>`;
  }
  const published = state.studentAccess.courses;
  const progress = published.map(course => {
    const mine = results.find(item => item.id === course.id);
    const total = mine ? mine.taskCount + mine.examCount : 0;
    const done = mine ? mine.taskSubmissions.length + mine.examAttempts.filter(attempt => attempt.submittedAt).length : 0;
    const percent = total ? Math.min(100, Math.round(done / total * 100)) : 0;
    return { course, enrolled: !!mine, total, done, percent, completed: total > 0 && done >= total };
  });
  const completed = progress.filter(item => item.completed).length;
  const overall = published.length ? Math.round(completed / published.length * 100) : 0;
  return `${pageHead("Mi progreso", "Avanzas al completar todas las tareas y pruebas de cada curso.")}
    <section class="panel"><div class="section-head" style="margin-top:0"><h2>Progreso general</h2><strong class="progress-figure">${overall}%</strong></div>
      <div class="progress" role="progressbar" aria-valuenow="${overall}" aria-valuemin="0" aria-valuemax="100"><span style="width:${overall}%"></span></div>
      <p class="muted">${completed} de ${published.length} curso${published.length === 1 ? "" : "s"} disponible${published.length === 1 ? "" : "s"} completado${completed === 1 ? "" : "s"}.</p></section>
    <div class="section-head"><h2>Detalle por curso</h2></div>
    <div class="stack">${progress.map(item => `<section class="panel"><div class="section-head" style="margin:0 0 6px"><h3 style="margin:0">${esc(item.course.title)}</h3><span class="badge ${item.completed ? "green" : item.enrolled ? "" : "orange"}">${item.completed ? "Completado" : item.enrolled ? `${item.percent}%` : "No habilitado"}</span></div>
      <div class="progress"><span style="width:${item.percent}%"></span></div>
      <small class="muted">${item.enrolled ? (item.total ? `${item.done} de ${item.total} actividades realizadas` : "Este curso aún no tiene actividades") : "Se habilita al confirmarse tu pago."}</small></section>`).join("") || `<div class="panel">${empty("No hay cursos disponibles", "Pronto habrá cursos para comenzar.")}</div>`}</div>`;
}
async function directoryPage() {
  const students = [];
  await syncDirectoryProfiles();
  students.push(...docs(await getDocs(collection(db, "directory"))));
  const courses = state.profile?.role === "student" ? await ownCourseGrades() : [];
  students.sort((a, b) => Number(b.id === state.user.uid) - Number(a.id === state.user.uid) ||
    (a.name || "").localeCompare(b.name || "", "es", { sensitivity: "base" }));
  state.directoryStudents = new Map(students.map(student => [student.id, student]));
  const courseAverages = [];
  const ownCourses = courses.map(course => {
    const result = courseGradeAverages(course.taskSubmissions, course.examAttempts).get(state.user.uid);
    if (result) courseAverages.push(result.average);
    const grade = result ? result.average.toFixed(1).replace(".", ",") : "Sin calificaciones";
    return `<li><strong>${esc(course.title)}</strong><br><small>Promedio: ${esc(grade)}</small></li>`;
  }).join("");
  const generalAverage = courseAverages.length
    ? (courseAverages.reduce((sum, value) => sum + value, 0) / courseAverages.length).toFixed(1).replace(".", ",")
    : "Sin calificaciones";
  return `${pageHead("Miembros y alumnos", "Conoce a los integrantes del aula. Los cursos y las notas son privados.")}
    ${students.length ? `<div class="student-grid" style="--student-columns:${Math.min(8, students.length)}">${students.map(student => {
      const own = student.id === state.user.uid;
      return `<article class="student-card${own ? " student-card-own" : ""}">
        ${student.photoUrl ? `<button type="button" class="student-photo-button" data-action="view-student-photo" data-id="${esc(student.id)}" aria-label="Ampliar foto de ${esc(student.name)}">${avatar(student.name, student.photoUrl, "student-photo")}</button>` : avatar(student.name, "", "student-photo")}
        <h2>${esc(student.name || "Alumno sin nombre")}</h2>${own ? `<span class="badge">Tu cuenta</span><p class="student-average"><strong>Promedio general:</strong> ${esc(generalAverage)}</p><ul class="student-courses">${ownCourses || "<li>Sin cursos o pagos registrados.</li>"}</ul>` : ""}
      </article>`;
    }).join("")}</div>` : `<div class="panel">${empty("Sin alumnos registrados", "Los alumnos aparecerán aquí cuando tengan un perfil.")}</div>`}
    <dialog class="student-photo-dialog"><button type="button" class="student-photo-close" data-action="close-student-photo" aria-label="Cerrar foto">×</button><img alt=""></dialog>`;
}

function whatsappLink(phone, name) {
  let digits = String(phone || "").replace(/\D/g, "").replace(/^00/, "");
  if (digits.length === 9 && digits.startsWith("9")) digits = `56${digits}`;
  else if (digits.length === 10 && digits.startsWith("0")) digits = `56${digits.slice(1)}`;
  if (digits.length < 10) return "";
  return ` <a class="whatsapp-link" href="https://wa.me/${digits}" target="_blank" rel="noopener noreferrer" title="Enviar WhatsApp a ${esc(name || "este alumno")}" aria-label="Enviar WhatsApp a ${esc(name || "este alumno")}"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38a9.9 9.9 0 0 0 4.74 1.21c5.46 0 9.91-4.45 9.91-9.91S17.5 2 12.04 2Zm0 18.15c-1.48 0-2.93-.4-4.2-1.15l-.3-.18-3.12.82.83-3.04-.2-.31a8.2 8.2 0 0 1-1.26-4.38c0-4.54 3.7-8.24 8.25-8.24s8.24 3.7 8.24 8.24-3.7 8.24-8.24 8.24Zm4.52-6.16c-.25-.12-1.47-.72-1.69-.81-.23-.08-.39-.12-.56.12-.17.25-.64.81-.78.97-.14.17-.29.19-.54.06-.25-.12-1.05-.39-2-1.23-.74-.66-1.23-1.47-1.38-1.72-.14-.25-.02-.38.11-.5.11-.11.25-.29.37-.43.12-.14.17-.25.25-.41.08-.17.04-.31-.02-.43-.06-.12-.56-1.34-.76-1.84-.2-.48-.41-.42-.56-.43h-.48c-.17 0-.43.06-.66.31-.22.25-.86.85-.86 2.07s.89 2.4 1.01 2.56c.12.17 1.75 2.67 4.23 3.74.59.26 1.05.41 1.41.52.59.19 1.13.16 1.56.1.48-.07 1.47-.6 1.67-1.18.21-.58.21-1.07.14-1.18-.06-.1-.23-.16-.48-.29Z"/></svg></a>`;
}
async function membersPage() {
  if (!isStaff()) throw new Error("Solo los profesores y administradores pueden acceder a esta sección.");
  const [usersSnap, requestsSnap] = await Promise.all([
    getDocs(managedUsersQuery()), isAdmin() ? getDocs(collection(db, "paymentRequests")) : Promise.resolve(null)
  ]);
  const users = docs(usersSnap).filter(user => isAdmin() || user.role === "student")
    .sort((a, b) => (a.name || "").localeCompare(b.name || "", "es", { sensitivity: "base" }));
  const requests = requestsSnap ? docs(requestsSnap) : [];
  return `${pageHead("Gestión de alumnos", "Consulta los miembros y administra sus perfiles.")}
${(() => {
    const head = `<thead><tr><th>Miembro</th><th>Correo</th><th>Contacto</th><th>Acciones</th></tr></thead>`;
    const row = u => {
      const suspended = suspensionOf(u).active;
      const menu = u.id === state.user.uid ? "Tu cuenta" : `<details class="admin-menu member-menu"><summary>Acciones</summary><div class="admin-menu-list">${isAdmin() && u.role === "student" ? `<button type="button" data-action="manage-payments" data-return="members" data-id="${esc(u.id)}">Pago y Acceso</button>` : ""}<button type="button" data-action="edit-member" data-id="${esc(u.id)}">Editar Perfil</button>${isAdmin() ? `<button type="button" data-action="edit-account" data-id="${esc(u.id)}">Editar Acceso</button>` : ""}</div></details>`;
      return `<tr><td><div class="user-cell">${avatar(u.name, u.photoUrl, "small-avatar")}<strong>${esc(u.name)}</strong><span class="badge ${suspended ? "orange" : "green"}">${esc(roleLabel(u.role))}${suspended ? " · Suspendido" : ""}</span></div></td><td>${esc(u.email)}</td><td>${esc(u.phone || "Sin teléfono")}${isAdmin() ? whatsappLink(u.phone, u.name) : ""}<br>${esc(u.address || "Sin dirección")}</td><td>${menu}</td></tr>`;
    };
    const staff = users.filter(u => u.role !== "student");
    const students = users.filter(u => u.role === "student");
    return (staff.length ? `<h2 class="member-group-title">Profesores y administradores</h2><div class="panel table-wrap member-table"><table>${head}<tbody>${staff.map(row).join("")}</tbody></table></div>` : "")
      + `<h2 class="member-group-title">Alumnos</h2><div class="panel table-wrap member-table"><table>${head}<tbody>${students.map(row).join("")}</tbody></table></div>`;
  })()}<p class="muted">Un alumno con acceso anterior puede no tener un pago registrado. Las cuentas nuevas se crean mediante el registro.</p>`;
}
async function settingsPage() {
  if (isAdmin()) {
    const [payment, curriculumSnap] = await Promise.all([
      paymentSettings(),
      getDoc(doc(db, "settings", "curriculum"))
    ]);
    const curriculum = curriculumSnap.exists() ? curriculumSnap.data() : {};
    const profile = await profilePage();
    return `${pageHead("Configuración", "Administra pagos, malla curricular y tu perfil.")}
      <div class="stack">
        <section class="panel"><h2>Configuración de pagos</h2><p>Configura el enlace de Mercado Pago por $15.000 CLP. Cada pago se confirma manualmente.</p>
          <form class="form-grid" data-form="payment-settings">${field("Enlace de pago de Mercado Pago", "url", payment?.url || "", { type: "url", maxlength: 2048 })}
            <div class="field"><label for="payment-scope">El pago cubre</label><select id="payment-scope" name="scope"><option value="all" ${payment?.scope !== "course" ? "selected" : ""}>Todos los cursos</option><option value="course" ${payment?.scope === "course" ? "selected" : ""}>Un curso</option></select></div>
            <div><button class="btn small">Guardar enlace de pago</button></div></form></section>
        <section class="panel"><h2>Malla curricular global</h2><p>Este contenido aparece en el dashboard de todos los alumnos.</p>
          <form class="form-grid" data-form="curriculum-settings">${field("Título", "title", curriculum.title || "Malla curricular", { required: true, maxlength: 100 })}${field("Contenido", "body", curriculum.body || "", { richText: true, html: curriculum.bodyHtml, maxlength: 10000 })}
            <div><button class="btn small">Guardar malla curricular</button></div></form></section>
        ${profile}
      </div>`;
  }
  if (isStaff()) return `${pageHead("Configuración", "Consulta y gestiona tu perfil.")}${await profilePage()}`;
  const [requestsSnap, courses] = await Promise.all([
    getDocs(query(collection(db, "paymentRequests"), where("userId", "==", state.user.uid))),
    getCourses()
  ]);
  const requests = byNewest(docs(requestsSnap));
  const profile = await profilePage();
  return `${pageHead("Configuración", "Consulta tu perfil y el estado de tus pagos.")}
    <div class="stack">
      ${profile}
      <section class="panel"><div class="section-head"><h2>Estado de pago</h2></div>
        <div class="rows">${requests.length ? requests.map(request => `<div class="row"><div><strong>${esc(request.reference)}</strong><p>${request.scope === "all" ? "Todos los cursos" : esc(courses.find(course => course.id === request.courseId)?.title || "Curso no disponible")} · $15.000 CLP</p></div><span class="badge ${request.status === "paid" ? "green" : "orange"}">${request.status === "paid" ? request.accessGrantedAt ? "Verificado · acceso habilitado" : "Verificado · acceso pendiente" : "Pendiente de verificación"}</span></div>`).join("") : empty("Sin pagos informados", "Cuando informes un pago, aquí podrás revisar su estado.")}</div>
      </section>
    </div>`;
}
async function certificatesPage() {
  if (!isAdmin()) throw new Error("Solo los administradores pueden gestionar certificados.");
  const people = docs(await getDocs(collection(db, "certificates"))).sort((a, b) => (a.name || "").localeCompare(b.name || "", "es", { sensitivity: "base" }));
  const lists = await Promise.all(people.map(async person => docs(await getDocs(collection(db, "certificates", person.id, "items"))).sort((a, b) => (b.issuedAt || "").localeCompare(a.issuedAt || ""))));
  const edit = state.certEdit;
  const groups = new Map();
  people.forEach((person, index) => lists[index].forEach(item => {
    const key = (item.title || "Sin curso").trim();
    if (!groups.has(key)) groups.set(key, { size: 0, rows: [] });
    groups.get(key).size += Number(item.fileSize) || 0;
    groups.get(key).rows.push(`<tr><td>${esc(person.rut || formatRut(person.id))}</td><td>${esc(person.name)}</td><td><span class="badge ${item.type === "Diploma" ? "green" : "orange"}">${esc(item.type)}</span></td><td>${esc(certificateDate(item.issuedAt))}</td><td><div class="row-actions"><button type="button" class="btn secondary small" data-action="download-certificate" data-rut="${esc(person.id)}" data-id="${esc(item.id)}">Descargar</button><button type="button" class="btn secondary small" data-action="edit-certificate" data-rut="${esc(person.id)}" data-id="${esc(item.id)}">Editar</button><button type="button" class="btn danger small" data-action="delete-certificate" data-rut="${esc(person.id)}" data-id="${esc(item.id)}">Eliminar</button></div></td></tr>`);
  }));
  const rows = [...groups].sort((x, y) => x[0].localeCompare(y[0], "es", { sensitivity: "base" })).map(([course, { size, rows: list }]) => `<details class="cert-group"><summary><span>${esc(course)} <span class="muted">(${list.length})</span></span><span class="cert-size">${fileSize(size)}</span></summary><div class="table-wrap"><table><thead><tr><th>RUT</th><th>Alumno</th><th>Tipo</th><th>Emisión</th><th>Acciones</th></tr></thead><tbody>${list.join("")}</tbody></table></div></details>`);
  return `${pageHead("Certificados y diplomas", "Emite documentos que cualquier persona puede validar y descargar en la página pública “Validación de Documentos” con el RUT del alumno.")}
    <div class="stack">
      <section class="panel"><h2>${edit ? "Editar documento" : "Emitir documento"}</h2>
        <form class="form-grid" data-form="certificate" ${edit ? `data-id="${esc(edit.id)}"` : ""}>
          ${field("RUT del alumno (C.I.)", "rut", edit ? formatRut(edit.rutKey) : "", { required: true, maxlength: 14, readonly: Boolean(edit) })}
          ${field("Nombre completo del alumno", "name", edit?.name || "", { required: true, maxlength: 100 })}
          <div class="field"><label for="certificate-type">Tipo de documento</label><select id="certificate-type" name="type"><option ${edit?.type !== "Diploma" ? "selected" : ""}>Certificado</option><option ${edit?.type === "Diploma" ? "selected" : ""}>Diploma</option></select></div>
          ${field("Curso", "title", edit?.title || "", { required: true, maxlength: 150 })}
          ${field("Descripción (cursos impartidos)", "description", edit?.description || "", { textarea: true, maxlength: 2000 })}
          ${field("Fecha de emisión", "issuedAt", edit?.issuedAt || new Date().toISOString().slice(0, 10), { type: "date", required: true })}
          <label class="field"><span>${edit ? "Reemplazar archivo (opcional)" : "Archivo (PDF o imagen)"}</span><input type="file" name="file" accept=".pdf,.jpg,.jpeg,.png,.webp" ${edit ? "" : "required"}><small>${edit ? `Actual: ${esc(edit.fileName || "archivo")}. ` : ""}Máximo 20 MB.</small></label>
          <div class="row-actions"><button class="btn">${edit ? "Guardar cambios" : "Emitir y publicar"}</button>${edit ? `<button type="button" class="btn secondary" data-action="cancel-certificate-edit">Cancelar</button>` : ""}</div>
        </form></section>
      <section class="panel"><h2>Documentos emitidos</h2>
        ${rows.length ? rows.join("") : empty("Sin documentos", "Los certificados y diplomas que emitas aparecerán aquí.")}</section>
    </div>`;
}
async function paymentInfoPage() {
  if (!isAdmin()) throw new Error("Solo los administradores pueden acceder a esta sección.");
  const [usersSnap, requestsSnap, courses] = await Promise.all([
    getDocs(collection(db, "users")), getDocs(collection(db, "paymentRequests")), getCourses()
  ]);
  const users = new Map(docs(usersSnap).map(user => [user.id, user]));
  const edit = state.certEdit;
  const groups = new Map();
  for (const request of docs(requestsSnap)) {
    if (request.status !== "pending" && request.status !== "paid") continue;
    if (!groups.has(request.userId)) groups.set(request.userId, []);
    groups.get(request.userId).push(request);
  }
  const students = [...groups].map(([id, requests]) => ({
    id, user: users.get(id), requests: requests.sort(paymentNewestFirst),
    pending: requests.filter(paymentNeedsAttention).length
  })).sort((a, b) =>
    paymentNewestFirst(a.requests[0], b.requests[0]) ||
    (a.user?.name || "").localeCompare(b.user?.name || ""));
  return `${pageHead("Información de Pagos", "Revisa los pagos informados y habilita el acceso cuando corresponda.")}
    <p class="muted">Pendientes incluye pagos por verificar y pagos confirmados cuyo acceso aún no se ha habilitado.</p>
    <div class="panel rows">${students.length ? students.map(({ id, user, requests, pending }) => {
      const verified = requests.filter(request => request.status === "paid").length;
      const unverified = requests.filter(request => request.status === "pending").length;
      return `<div class="row"><div class="payment-person">${avatar(user?.name, user?.photoUrl)}<div><h3><button class="link-button" data-action="manage-payments" data-id="${esc(id)}">${esc(user?.name || "Usuario sin perfil")}</button></h3><dl class="payment-details"><div><dt>Correo</dt><dd>${esc(user?.email || "Correo no disponible")}</dd></div><div><dt>Pagos confirmados</dt><dd>${verified}</dd></div><div><dt>Pagos por confirmar</dt><dd>${unverified}</dd></div></dl>${requests.map(request => paymentSummary(request, courses)).join("")}</div></div><div class="row-actions">${pending ? `<span class="badge orange">${pending} pendiente(s)</span>` : `<span class="badge green">Sin pendientes</span>`}<button class="btn secondary small" data-action="manage-payments" data-id="${esc(id)}">Ver pagos y acceso</button></div></div>`;
    }).join("") : empty("Sin pagos informados", "Los pagos de los alumnos aparecerán aquí.")}</div>`;
}
function paymentNewestFirst(a, b) {
  return (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0) ||
    (b.createdAt?.nanoseconds || 0) - (a.createdAt?.nanoseconds || 0);
}
function paymentSummary(request, courses) {
  const course = request.scope === "all" ? "Todos los cursos" : courses.find(item => item.id === request.courseId)?.title || "Curso no disponible";
  const amount = Number.isFinite(request.amount) && request.amount > 0
    ? `$${request.amount.toLocaleString("es-CL")} CLP`
    : "Monto no registrado";
  return `<dl class="payment-details payment-record"><div><dt>Operación</dt><dd>${esc(request.reference)}</dd></div><div><dt>Curso</dt><dd>${esc(course)}</dd></div><div><dt>${request.status === "paid" ? "Monto confirmado" : "Monto informado"}</dt><dd>${esc(amount)}</dd></div><div><dt>Estado del pago</dt><dd>${request.status === "paid" ? "Pago confirmado" : request.status === "pending" ? "Pendiente de revisión" : "Estado no reconocido"}</dd></div></dl>`;
}
async function managePayments() {
  if (!isAdmin()) throw new Error("Solo los administradores pueden acceder a esta sección.");
  const [user, requests, courses] = await Promise.all([
    getDoc(doc(db, "users", state.paymentUser)),
    getDocs(query(collection(db, "paymentRequests"), where("userId", "==", state.paymentUser))),
    getCourses()
  ]);
  const entries = docs(requests).sort(paymentNewestFirst);
  const profile = user.exists() ? user.data() : null;
  return `${back("back-payments")} ${pageHead(`Pagos y acceso: ${profile?.name || "Usuario sin perfil"}`, profile?.email || state.paymentUser)}
    ${profile?.role === "student" ? `<p><span class="badge ${entries.some(r => r.status === "paid") ? "green" : "orange"}">${entries.some(r => r.status === "paid") ? "Pago confirmado" : "Sin pago confirmado"}</span>${entries.some(r => r.status === "pending") ? ` <small>${entries.filter(r => r.status === "pending").length} pendiente(s)</small>` : ""}</p>` : ""}
    <div class="panel"><p>Antes de confirmar, comprueba en Mercado Pago que la operación esté aprobada, sea de $15.000 CLP y corresponda a este alumno y a la modalidad indicada. Una captura de pantalla no confirma el pago.</p>
      ${profile ? "" : `<p class="error">El perfil de este usuario ya no existe; no es posible confirmar pagos ni habilitar acceso.</p>`}
      <div class="rows">${entries.length ? entries.map(request => `<div class="row"><div class="payment-operation"><div class="payment-person">${avatar(profile?.name, profile?.photoUrl)}<dl class="payment-details"><div><dt>Nombre</dt><dd><strong>${esc(profile?.name || "Usuario sin perfil")}</strong></dd></div><div><dt>Correo</dt><dd>${esc(profile?.email || "Correo no disponible")}</dd></div></dl></div>${paymentSummary(request, courses)}</div>
        ${request.status === "pending" ? `<div class="row-actions"><span class="badge orange">Acceso por este pago no habilitado</span>${profile ? `<button class="btn secondary small" data-action="confirm-payment" data-id="${esc(request.id)}">Confirmar pago verificado</button>` : ""}</div>` : request.status === "paid" && request.accessGrantedAt ? `<span class="badge green">Acceso habilitado con este pago</span>` : request.status === "paid" ? `<div class="row-actions"><span class="badge orange">Acceso por este pago no habilitado</span>${profile ? `<button class="btn small" data-action="grant-payment" data-id="${esc(request.id)}">Dar acceso</button>` : ""}</div>` : `<span class="badge orange">Estado no reconocido</span>`}</div>`).join("") : empty("Sin pagos informados", "El alumno debe informar el número de operación desde el aula.")}</div></div>`;
}
async function manageCourse() {
  const snap = await getDoc(courseRef(state.course));
  if (!snap.exists()) throw new Error("El curso ya no existe.");
  const [topics, resources, tasks, quizzes] = await Promise.all(["topics", "resources", "tasks", "quizzes"].map(async name => sorted(docs(await getDocs(courseCollection(state.course, name))))));
  await Promise.all(quizzes.map(quiz => migrateExam(state.course, quiz.id)));
  const descriptions = {
    resources: "Sube documentos (PDF, PowerPoint, Word, etc.) para que los alumnos inscritos puedan descargarlos como material de apoyo.",
    tasks: "Crea actividades con instrucciones para recibir respuestas de los alumnos y revisar sus entregas.",
    quizzes: "Diseña pruebas en línea con preguntas, tiempo límite y publicación para los alumnos inscritos."
  };
  const section = (title, kind, items) => `<div class="section-head"><h2>${title}</h2><button class="btn small" data-action="edit-content" data-kind="${kind}">+ Añadir</button></div>${descriptions[kind] ? `<p class="muted">${descriptions[kind]}</p>` : ""}<div class="panel rows">${items.length ? items.map(item => `<div class="row"><div class="section-item">${kind === "topics" && item.imageUrl ? `<img class="thumb" src="${esc(item.imageUrl)}" alt="">` : ""}${kind === "resources" ? `<span class="resource-icon">📄</span>` : ""}<div><h3>${esc(item.title)}</h3><p>${kind === "resources" ? `${esc(item.name)}${item.size ? ` · ${fileSize(item.size)}` : ""}` : `${kind === "quizzes" ? `${item.timeLimit || 30} min · ${item.published ? "Publicada" : "Borrador"}` : `Orden: ${esc(item.order ?? 0)}`}`}</p></div></div><div class="row-actions">${kind === "tasks" ? `<button class="btn secondary small" data-action="review-task" data-id="${esc(item.id)}">Revisar entregas</button>` : ""}${kind === "quizzes" ? `<button class="btn secondary small" data-action="review-exam" data-id="${esc(item.id)}">Ver resultados</button>` : ""}<button class="btn ghost small" data-action="edit-content" data-kind="${kind}" data-id="${esc(item.id)}">Editar</button><button class="btn danger small" data-action="delete-content" data-kind="${kind}" data-id="${esc(item.id)}" data-name="${esc(item.title)}">Eliminar</button></div></div>`).join("") : empty("Sin contenido", "Añade contenido a esta sección.")}</div>`;
  return `${back("back-admin")} ${pageHead(`Gestionar: ${snap.data().title}`, "Añade y actualiza el contenido del curso.", `<button class="btn secondary" data-action="preview-course">Ver curso</button>`)}
    ${section("Temas de estudio", "topics", topics)}${section("Documentos de apoyo", "resources", resources)}${section("Actividades", "tasks", tasks)}${section("Pruebas del aula", "quizzes", quizzes)}`;
}
async function reviewTask() {
  const taskSnap = await getDoc(doc(db, "courses", state.course, "tasks", state.task));
  if (!taskSnap.exists()) throw new Error("La actividad ya no existe.");
  const submissions = docs(await getDocs(collection(db, "courses", state.course, "tasks", state.task, "submissions")));
  return `${back("back-manage")} ${pageHead(`Entregas: ${taskSnap.data().title}`, "Revisa las respuestas y asigna una calificación de 0 a 100.")}
    <div class="stack">${submissions.length ? submissions.map(s => `<article class="panel"><h3>${esc(s.userName)}</h3><p class="pre">${esc(s.text)}</p><small>Última entrega: ${esc(shortDate(s.updatedAt))}</small><form class="form-grid" data-form="grade" data-id="${esc(s.id)}">
      ${field("Calificación (0 a 100)", "grade", s.grade ?? "", { id: `grade-${s.id}`, type: "number", min: 0, max: 100, required: true })}${field("Comentarios", "feedback", s.feedback || "", { id: `feedback-${s.id}`, textarea: true, maxlength: 3000 })}<button class="btn small">Guardar revisión</button></form></article>`).join("") : `<div class="panel">${empty("Sin entregas", "Las respuestas de los estudiantes aparecerán aquí.")}</div>`}</div>`;
}
async function reviewExam() {
  if (!isStaff()) throw new Error("Solo los profesores y administradores pueden revisar pruebas.");
  await migrateExam(state.course, state.examId);
  const privateRef = doc(db, "courses", state.course, "quizzes", state.examId);
  const [exam, attemptsSnap, usersSnap] = await Promise.all([
    getDoc(privateRef), getDocs(collection(examRef(state.course, state.examId), "attempts")), getDocs(managedUsersQuery())
  ]);
  if (!exam.exists()) throw new Error("La prueba ya no existe.");
  const users = Object.fromEntries(docs(usersSnap).map(user => [user.id, user]));
  const attempts = await Promise.all(docs(attemptsSnap).map(async item => ({
    ...item, ...await gradeExamAttempt(state.course, state.examId, item.id)
  })));
  return `${back("back-manage")} ${pageHead(`Resultados: ${exam.data().title}`, "Las entregas se califican automáticamente al abrir esta revisión. Puedes habilitar un nuevo intento.")}
    <div class="panel rows">${attempts.length ? attempts.map(attempt => {
      const user = users[attempt.id];
      const status = attempt.submittedAt ? `${attempt.score} / ${attempt.questionCount} · ${Math.round(attempt.score / attempt.questionCount * 100)}%` : attempt.expiresAt <= Date.now() ? "Tiempo vencido" : "En curso";
      const answers = attempt.submittedAt ? `<details><summary>Ver respuestas</summary>${attempt.questions.map((q, index) => `<p><strong>${esc(q.question)}</strong><br>Respuesta: ${esc(q.options[attempt.answers[index]] ?? "Sin respuesta")}<br>Correcta: ${esc(q.options[q.answer])}</p>`).join("")}</details>` : "";
      return `<div class="row"><div><h3>${esc(user?.name || "Usuario sin perfil")}</h3><p>${esc(user?.email || attempt.id)} · ${esc(status)}</p>${answers}</div><button class="btn danger small" data-action="reset-exam" data-id="${esc(attempt.id)}">Habilitar nuevo intento</button></div>`;
    }).join("") : empty("Sin intentos", "Los resultados de los estudiantes aparecerán aquí.")}</div>`;
}
function questionOptionHtml(group, value = "", selected = false) {
  return `<div class="question-option"><label><input type="radio" name="correct-${esc(group)}" ${selected ? "checked" : ""} required> Correcta</label><input type="text" class="option-text" aria-label="Texto de la opción" value="${esc(value)}" maxlength="500" required><button type="button" class="btn ghost small" data-action="remove-option">Quitar</button></div>`;
}
function questionEditorHtml(question = { question: "", options: ["", ""], answer: 0 }) {
  const group = crypto.randomUUID();
  return `<fieldset class="question-editor"><legend>Pregunta</legend><label class="field"><span>Enunciado</span><textarea class="question-text" maxlength="2000" required>${esc(question.question)}</textarea></label>
    <p class="muted">Marca la respuesta correcta.</p><div class="question-options">${question.options.map((option, index) => questionOptionHtml(group, option, index === question.answer)).join("")}</div>
    <div class="row-actions"><button type="button" class="btn secondary small" data-action="add-option">+ Opción</button><button type="button" class="btn danger small" data-action="remove-question">Eliminar pregunta</button></div></fieldset>`;
}
async function profilePage() {
  const editing = state.profileEditing;
  const details = editing
    ? `${field("Nombre completo", "name", state.profile.name, { required: true, maxlength: 100 })}${field("Dirección", "address", state.profile.address || "", { maxlength: 300 })}${field("Teléfono", "phone", state.profile.phone || "", { type: "tel", maxlength: 30 })}`
    : `<dl class="profile-details"><div><dt>Nombre</dt><dd>${esc(state.profile.name)}</dd></div><div><dt>Correo</dt><dd>${esc(state.profile.email)}</dd></div><div><dt>Dirección</dt><dd>${esc(state.profile.address || "Sin indicar")}</dd></div><div><dt>Teléfono</dt><dd>${esc(state.profile.phone || "Sin indicar")}</dd></div></dl>`;
  return `<section class="panel profile-panel">${avatar(state.profile.name, state.profile.photoUrl, "large-avatar")}<div><div class="section-head"><h2>Mi perfil</h2><span class="badge">${esc(roleLabel(state.profile.role))}</span></div>
      <form class="form-grid" data-form="profile">${details}
      ${editing ? `<label class="field"><span>Foto de perfil (opcional)</span><input type="file" name="photo" accept="image/jpeg,image/png,image/webp"><small>JPG, PNG o WebP de hasta 10 MB; se reducirá y guardará como JPG.</small></label>` : ""}
      <p class="muted">Tu dirección y teléfono solo son visibles para ti y el personal autorizado.</p><div class="row-actions">${editing ? `<button class="btn small">Guardar perfil</button><button class="btn ghost small" type="button" data-action="cancel-profile">Cancelar</button>${state.profile.photoUrl ? `<button class="btn danger small" type="button" data-action="delete-photo">Quitar foto</button>` : ""}` : `<button class="btn secondary small" type="button" data-action="edit-profile">Editar perfil</button>`}</div></form></div></section>`;
}
async function editorPage() {
  const { kind, id } = state.editor;
  let item = {};
  let supportPdfName = "";
  let supportPdfUrl = "";
  let meetingUrl = "";
  if (id) {
    const ref = kind === "course" ? courseRef(id) : kind === "member" ? doc(db, "users", id) : doc(db, "courses", state.course, kind, id);
    const snap = await getDoc(ref);
    if (!snap.exists()) throw new Error("El contenido ya no existe.");
    item = snap.data();
    if (kind === "course") {
      const [pdf, meeting] = await Promise.all([
        getDoc(doc(db, "courses", id, "materials", "supportPdf")),
        getDoc(doc(db, "courses", id, "materials", "meeting"))
      ]);
      if (pdf.exists()) {
        supportPdfName = pdf.data().name;
        supportPdfUrl = googleDriveFileUrl(pdf.data().downloadUrl) || "";
      } else {
        supportPdfName = item.supportPdfName || "";
        supportPdfUrl = googleDriveFileUrl(item.supportPdfUrl) || "";
      }
      if (meeting.exists()) meetingUrl = meeting.data().url;
    }
  }
  const titles = { course: "curso", member: "miembro", tasks: "actividad", quizzes: "prueba", topics: "tema", resources: "documento", announcement: "anuncio" };
  const title = titles[kind] || "contenido";
  let fields = kind === "member"
    ? field("Nombre completo", "name", item.name || "", { required: true, maxlength: 100 })
      + field("Dirección", "address", item.address || "", { maxlength: 300 })
      + field("Teléfono", "phone", item.phone || "", { type: "tel", maxlength: 30 })
      + `<label class="field"><span>Foto de perfil (opcional)</span><input type="file" name="photo" accept="image/jpeg,image/png,image/webp"><small>JPG, PNG o WebP de hasta 10 MB.</small></label>${item.photoUrl ? `<label class="check"><input type="checkbox" name="removePhoto"> Quitar la foto actual</label>` : ""}`
    : field("Título", "title", item.title || "", { required: true, maxlength: 150 });
  if (kind === "course") fields += field("Descripción", "description", item.description || "", { richText: true, html: item.descriptionHtml, maxlength: 10000 })
    + `<label class="field"><span>Imagen de portada (opcional)</span><input type="file" name="coverImage" accept="${imageTypes.join(",")}"><small>JPG, PNG o WebP de hasta 10 MB; se comprimirá para el aula.</small>${item.coverImageUrl ? `<img class="course-editor-cover" src="${esc(item.coverImageUrl)}" alt="Portada actual">` : ""}</label>`
    + (!supportPdfUrl ? `<p class="muted">Para compartir material de apoyo (PDF, PowerPoint, etc.), usa la sección “Documentos de apoyo” al gestionar el curso.</p>` : `<label class="field"><span>Enlace del PDF de apoyo en Google Drive (material anterior)</span><input type="url" name="supportPdfUrl" value="${esc(supportPdfUrl)}" maxlength="2048" placeholder="https://drive.google.com/file/d/..."><small>Sube el PDF a Drive, habilita el acceso para tus alumnos y pega el enlace del archivo.${supportPdfName && !supportPdfUrl ? ` Material anterior: ${esc(supportPdfName)}; pega un enlace para reemplazarlo.` : " Borra el enlace para quitarlo del curso."}</small></label>`)
    + `<label class="field"><span>Enlace de Google Meet (opcional)</span><input type="url" name="meetingUrl" value="${esc(meetingUrl)}" maxlength="2048" placeholder="https://meet.google.com/..."><small>Solo se aceptan enlaces seguros de meet.google.com. Se mostrará únicamente en cursos habilitados para el alumno.</small></label>`
    + `<label class="check"><input type="checkbox" name="published" ${item.published ? "checked" : ""}> Publicar curso en el catálogo</label>`;
  if (kind === "topics") fields += field("Descripción", "description", item.description || "", { richText: true, html: item.descriptionHtml, maxlength: 10000 }) + `<label class="field"><span>Imagen del tema (opcional)</span><input type="file" name="image" accept="image/jpeg,image/png,image/webp"><small>JPG, PNG o WebP de hasta 10 MB; se comprimirá para Firestore.</small></label>`;
  if (kind === "resources") fields += `<label class="field"><span>Documento (PDF, PowerPoint, Word, Excel…)</span><input type="file" name="resourceFile" accept=".pdf,.ppt,.pptx,.doc,.docx,.xls,.xlsx,.odt,.rtf,.txt,.jpg,.jpeg,.png,.webp" ${id ? "" : "required"}><small>Máximo 20 MB. El archivo se guarda en el almacenamiento del aula.${id ? ` Documento actual: ${esc(item.name || "sin nombre")}. Si no eliges otro archivo, se conserva.` : ""}</small></label>`;
  if (kind === "tasks") fields += field("Instrucciones", "description", item.description || "", { richText: true, html: item.descriptionHtml, required: true, maxlength: 10000 }) + field("Fecha orientativa (opcional)", "dueDate", item.dueDate || "", { type: "date" });
  if (kind === "quizzes") fields += field("Instrucciones", "description", item.description || "", { richText: true, html: item.descriptionHtml, maxlength: 10000 })
    + field("Tiempo en minutos", "timeLimit", item.timeLimit ?? 30, { type: "number", min: 1, max: 180, required: true })
    + `<p class="muted">Las respuestas se guardan en Firebase. La nota se calcula al revisar la entrega como administrador. Cada estudiante dispone de un intento; el profesor puede habilitar otro.</p>
      <div id="question-editors" class="stack">${(item.questions?.length ? item.questions : [undefined]).map(questionEditorHtml).join("")}</div>
      <div><button type="button" class="btn secondary small" data-action="add-question">+ Añadir pregunta</button></div>`
    + `<label class="check"><input type="checkbox" name="published" ${item.published ? "checked" : ""}> Publicar prueba para alumnos inscritos</label>`;
  if (kind === "announcement") fields += field("Mensaje", "body", item.body || "", { richText: true, html: item.bodyHtml, required: true, maxlength: 10000 });
  if (["tasks", "quizzes", "topics", "resources"].includes(kind)) fields += field("Orden", "order", item.order ?? 0, { type: "number", min: 0, required: true });
  return `${back(kind === "announcement" ? "back-announcements" : kind === "member" ? "back-members" : kind === "course" ? "back-admin" : "back-manage")} ${pageHead(`${id ? "Editar" : "Crear"} ${title}`, kind === "member" ? "Estos cambios solo modifican el perfil; no cambian el correo ni el acceso de Firebase Authentication." : "Completa los datos y guarda los cambios.")}<div class="panel"><form class="form-grid" data-form="editor" enctype="multipart/form-data">${fields}<div><button class="btn">Guardar ${title}</button></div></form></div>`;
}
async function accountEditorPage() {
  if (!isAdmin() || !state.accountUser || state.accountUser === state.user.uid) throw new Error("No se puede gestionar esta cuenta.");
  const snap = await getDoc(doc(db, "users", state.accountUser));
  if (!snap.exists()) throw new Error("No se encontró el perfil de esta cuenta.");
  const suspension = suspensionOf(snap.data());
  const account = { email: snap.data().email || "", role: snap.data().role, suspended: suspension.active, until: suspension.until, name: snap.data().name || "" };
  if (!["student", "teacher", "admin"].includes(account.role)) throw new Error("El perfil tiene un rol no válido.");
  return `${back("back-members")} ${pageHead("Editar acceso", `Rol y estado de acceso de ${account.name || "este usuario"}.`)}
    <div class="panel"><form class="form-grid" data-form="account">
      <div class="field"><label>Correo de acceso</label><p>${esc(account.email)}</p></div>
      <div class="field"><label for="account-role">Rol</label><select id="account-role" name="role">
        ${["student", "teacher", "admin"].map(role => `<option value="${role}" ${role === account.role ? "selected" : ""}>${esc(roleLabel(role))}</option>`).join("")}
      </select></div>
      <label class="check"><input type="checkbox" name="disabled" ${account.suspended ? "checked" : ""}> Suspender acceso</label>
      <div class="field"><label for="account-duration">Duración de la suspensión</label><select id="account-duration" name="duration">
        ${account.suspended ? `<option value="keep" selected>Mantener la actual (${account.until ? `restan ${esc(countdownText(account.until - Date.now()))}` : "indefinida"})</option>` : ""}
        ${[["1h", "1 hora"], ["1d", "1 día"], ["3d", "3 días"], ["7d", "7 días"], ["15d", "15 días"], ["30d", "30 días"], ["indef", "Indefinida (hasta reactivar manualmente)"]].map(([v, l]) => `<option value="${v}" ${!account.suspended && v === "7d" ? "selected" : ""}>${l}</option>`).join("")}
      </select></div>
      <p class="muted">El profesor gestiona cursos, tareas, promedios y perfiles de alumnos, pero no pagos ni roles. Al suspender el acceso, la persona deja de ver y modificar datos del aula.</p>
      <div><button class="btn">Guardar acceso</button></div>
    </form></div>`;
}
async function render() {
  const version = ++renderVersion;
  saveView();
  if (!isStaff()) state.studentAccess = null;
  root.innerHTML = shell(`<div class="loading" style="min-height:300px"><span class="spinner"></span><p>Cargando...</p></div>`);
  try {
    if (!isStaff()) {
      const access = await getStudentAccess();
      if (version !== renderVersion) return;
      state.studentAccess = access;
    }
    let content;
    switch (state.page) {
      case "dashboard": content = await dashboard(); break;
      case "catalog": content = await courseListing(false); break;
      case "my-courses": content = await courseListing(true); break;
      case "announcements": content = await announcementsPage(); break;
      case "settings": content = await settingsPage(); break;
      case "me-profile": case "me-courses": case "me-grades": case "me-progress":
        if (isStaff()) throw new Error("Esta sección es solo para alumnos.");
        content = await studentSpacePage(state.page);
        break;
      case "teacher-profile":
        if (!isStaff()) throw new Error("Solo los profesores pueden acceder a esta sección.");
        content = `${pageHead("Perfil del Profesor", "Consulta y gestiona tus datos personales.")}${await profilePage()}`;
        break;
      case "review-tasks": content = await taskCoursesPage(true); break;
      case "create-task": content = await taskCoursesPage(false); break;
      case "assignment-management":
        if (!isStaff()) throw new Error("Solo los profesores y administradores pueden fijar entregas.");
        content = `${pageHead("Fijar entrega", "Programa fechas para los trabajos y pruebas del calendario.")}${await assignmentDashboard(await getDashboardAssignments())}`;
        break;
      case "averages": content = await averagesPage(); break;
      case "course-averages": content = await courseAveragesPage(); break;
      case "payment": content = await paymentPage(); break;
      case "course": content = await coursePage(); break;
      case "admin": content = await adminPage(); break;
      case "directory": content = await directoryPage(); break;
      case "members": content = await membersPage(); break;
      case "account-editor": content = await accountEditorPage(); break;
      case "payment-info": content = await paymentInfoPage(); break;
      case "certificates": content = await certificatesPage(); break;
      case "manage-payments": content = await managePayments(); break;
      case "manage": content = await manageCourse(); break;
      case "review": content = await reviewTask(); break;
      case "review-exam": content = await reviewExam(); break;
      case "editor": content = await editorPage(); break;
      default: throw new Error("Página no disponible.");
    }
    if (version === renderVersion) root.innerHTML = shell(content);
  } catch (error) {
    if (version === renderVersion) {
      report(error);
      root.innerHTML = shell(`<div class="panel error">No se pudo cargar esta sección. ${esc(error.message || "")}</div><p><button class="btn secondary" data-action="navigate" data-page="dashboard">Volver al inicio</button></p>`);
    }
  }
}

  installRichEditor(root, report);
  root.addEventListener("keydown", event => {
    if (event.key === "Escape" && root.querySelector(".public-header.menu-open")) {
      setMobileNavigationOpen(false);
    } else if (event.key === "Escape" && state.menuOpen) {
      setSidebarOpen(false);
    } else if (event.key === "Escape" && root.querySelector(".admin-menu[open]")) {
      const menu = root.querySelector(".admin-menu");
      menu.open = false;
      menu.querySelector("summary").focus();
    }
  });
  root.addEventListener("click", async event => {
    const adminMenu = root.querySelector(".admin-menu[open]");
    if (adminMenu && !adminMenu.contains(event.target)) adminMenu.open = false;
    if (event.target.closest(".public-nav a") && root.querySelector(".public-header.menu-open")) {
      setMobileNavigationOpen(false);
    }
    const button = event.target.closest("[data-action]");
    if (!button) return;
    const { action, id, page, tab, kind, offset, date } = button.dataset;
    try {
      if (action === "sidebar-toggle") {
        setSidebarOpen(!state.menuOpen);
        return;
      }
      if (action === "sidebar-close") {
        setSidebarOpen(false);
        return;
      }
      if (action === "public-menu-toggle") {
        const header = root.querySelector(".public-header");
        setMobileNavigationOpen(!header?.classList.contains("menu-open"));
        return;
      }
      if (action === "public-menu-close") {
        setMobileNavigationOpen(false);
        return;
      }
      if (action === "public-login") {
        if (root.querySelector(".public-header.menu-open")) setMobileNavigationOpen(false);
        renderAuth();
        return;
      }
      if (action === "public-home") {
        renderPublicHome();
        return;
      }
      if (action.startsWith("auth-")) {
        renderAuth(action.slice(5));
        return;
      }
      if (action === "logout") {
        state.menuOpen = false;
        ++renderVersion;
        await signOut(auth);
        return;
      }
      if (action === "navigate") {
        state.menuOpen = false;
        state.exam = null;
        state.profileEditing = false;
        state.page = page;
      } else if (action === "view-student-photo") {
        const student = state.directoryStudents?.get(id);
        const dialog = root.querySelector(".student-photo-dialog");
        if (!student?.photoUrl || !dialog) throw new Error("La foto ya no está disponible.");
        const image = dialog.querySelector("img");
        image.src = student.photoUrl;
        image.alt = `Foto de ${student.name}`;
        dialog.showModal();
        return;
      } else if (action === "close-student-photo") {
        root.querySelector(".student-photo-dialog")?.close();
        return;
      } else if (action === "calendar-month") {
        if (!["-1", "1"].includes(offset)) throw new Error("El cambio de mes solicitado no es válido.");
        const [year, month] = (state.calendarMonth || calendarMonthKey()).split("-").map(Number);
        state.calendarMonth = calendarMonthKey(new Date(year, month - 1 + Number(offset), 1, 12));
        state.calendarSelectedDate = "";
      } else if (action === "calendar-date") {
        if (!parseDateKey(date)) throw new Error("La fecha seleccionada no es válida.");
        state.calendarSelectedDate = state.calendarSelectedDate === date ? "" : date;
      } else if (action === "calendar-clear") {
        state.calendarSelectedDate = "";
      } else if (action === "toggle-assignment-form") {
        if (isStaff()) throw new Error("Solo los alumnos pueden entregar actividades.");
        const form = button.closest(".assignment-card")?.querySelector(".assignment-delivery-form");
        if (!form) throw new Error("No se encontró el formulario de entrega.");
        form.hidden = !form.hidden;
        button.textContent = form.hidden ? (button.dataset.submitted === "true" ? "Actualizar entrega" : "Entregar") : "Cancelar";
        button.setAttribute("aria-expanded", String(!form.hidden));
        if (!form.hidden) form.querySelector('input[type="file"]')?.focus();
        return;
      } else if (action === "load-assignment-submissions") {
        if (!isStaff()) throw new Error("Solo el profesor puede revisar las entregas.");
        const card = button.closest(".assignment-card");
        const list = card?.querySelector(".assignment-submission-list");
        if (!list) throw new Error("No se encontró la lista de entregas.");
        button.disabled = true;
        try {
          const snapshot = await getDocs(collection(db, "assignments", id, "submissions"));
          const submissions = docs(snapshot);
          list.innerHTML = submissions.length
            ? submissions.map(entry => `<article><strong>${esc(entry.userName || "Alumno")}</strong><small>${esc(shortDate(entry.updatedAt))}</small><div class="row-actions">${assignmentFileLink(entry, id, entry.id)}${entry.link ? resourceLink(entry.link) : ""}</div>${assignmentFileDeleteAction(entry, id, entry.id)}${entry.fileDeletedAt ? `<small class="muted">Archivo eliminado después de confirmar su descarga.</small>` : assignmentFileExpired(entry) ? `<small class="muted">Archivo eliminado automáticamente después de 30 días.</small>` : ""}</article>`).join("")
            : empty("Aún no hay entregas", "Las entregas de los alumnos aparecerán aquí.");
          list.hidden = false;
          button.textContent = `Actualizar entregas (${submissions.length})`;
          button.setAttribute("aria-expanded", "true");
        } finally {
          button.disabled = false;
        }
        return;
      } else if (action === "download-certificate") {
        window.location.assign(await publicCertificateUrl(button.dataset.rut, id));
        return;
      } else if (action === "edit-certificate") {
        if (!isAdmin()) throw new Error("Solo los administradores pueden editar certificados.");
        const rutKey = button.dataset.rut;
        const [person, item] = await Promise.all([getDoc(doc(db, "certificates", rutKey)), getDoc(doc(db, "certificates", rutKey, "items", id))]);
        if (!item.exists()) throw new Error("El documento ya no existe.");
        state.certEdit = { rutKey, id, name: person.data()?.name || "", ...item.data() };
        await render();
        window.scrollTo({ top: 0, behavior: "smooth" });
        return;
      } else if (action === "cancel-certificate-edit") {
        state.certEdit = null;
        await render();
        return;
      } else if (action === "delete-certificate") {
        if (!isAdmin()) throw new Error("Solo los administradores pueden eliminar certificados.");
        const rutKey = button.dataset.rut;
        if (!confirm("¿Retirar este documento del aula? Dejará de poder validarse y descargarse, pero su archivo se conservará en el almacenamiento.")) return;
        const itemRef = doc(db, "certificates", rutKey, "items", id);
        await deleteDoc(itemRef);
        const remaining = await getDocs(collection(db, "certificates", rutKey, "items"));
        if (remaining.empty) await deleteDoc(doc(db, "certificates", rutKey));
        notify("Documento retirado del aula. No se solicitó borrar su archivo.");
        await render();
        return;
      } else if (action === "download-material") {
        const result = await requestAssignmentFile({ operation: "download-material", courseId: state.course, resourceId: id });
        if (typeof result.url !== "string") throw new Error("El servicio no devolvió una dirección de descarga.");
        const downloadUrl = new URL(result.url, `${supabaseConfig.url}/`);
        if (downloadUrl.origin !== new URL(supabaseConfig.url).origin || downloadUrl.protocol !== "https:") {
          throw new Error("El servicio devolvió una dirección de descarga no válida.");
        }
        window.location.assign(downloadUrl.href);
        return;
      } else if (action === "download-assignment-file") {
        const studentUid = button.dataset.uid || state.user?.uid;
        if (!isStaff() && studentUid !== state.user?.uid) throw new Error("Solo puedes descargar tus propias entregas.");
        const result = await requestAssignmentFile({ operation: "download", assignmentId: id, studentUid });
        if (typeof result.url !== "string") throw new Error("El servicio no devolvió una dirección de descarga.");
        const downloadUrl = new URL(result.url, `${supabaseConfig.url}/`);
        if (downloadUrl.origin !== new URL(supabaseConfig.url).origin || downloadUrl.protocol !== "https:") {
          throw new Error("El servicio devolvió una dirección de descarga no válida.");
        }
        window.location.assign(downloadUrl.href);
        return;
      } else if (action === "delete-assignment-file") {
        if (!isStaff()) throw new Error("Solo el profesor puede eliminar archivos revisados.");
        const studentUid = button.dataset.uid;
        if (!studentUid) throw new Error("No se pudo identificar al alumno de esta entrega.");
        if (!confirm("¿Ya descargaste y guardaste este archivo? Se eliminará permanentemente de Supabase Storage.")) return;
        button.disabled = true;
        const submissionRef = doc(db, "assignments", id, "submissions", studentUid);
        const submissionSnap = await getDoc(submissionRef);
        if (!submissionSnap.exists()) throw new Error("La entrega ya no está disponible.");
        const submission = submissionSnap.data();
        const expectedPrefix = `assignment-submissions/${id}/${studentUid}/`;
        const path = submission.filePath || "";
        if (!path.startsWith(expectedPrefix) || path.includes("..") || path.includes("\\")) {
          throw new Error("La ruta del archivo no corresponde a esta entrega.");
        }
        if (submission.storageProvider === "supabase") {
          await requestAssignmentFile({ operation: "delete-after-download", assignmentId: id, studentUid });
        } else if (!submission.storageProvider || submission.storageProvider === "firebase") {
          await removeStoredFile(path);
        } else {
          throw new Error("El proveedor del archivo no es válido.");
        }
        try {
          await updateDoc(submissionRef, {
            filePath: deleteField(),
            storageProvider: deleteField(),
            fileUrl: deleteField(),
            fileName: deleteField(),
            fileSize: deleteField(),
            fileUploadedAt: deleteField(),
            fileDeletedAt: serverTimestamp()
          });
        } catch (error) {
          console.error("The file was removed, but the submission metadata could not be updated.", error);
          throw new Error("El archivo se eliminó, pero no se pudo actualizar el registro de la entrega. Recarga la página y revisa Firestore.");
        }
        const article = button.closest("article");
        article?.querySelector("[data-assignment-file-download]")?.remove();
        button.remove();
        notify("Archivo eliminado después de confirmar la descarga.");
        return;
      } else if (action === "open-course") {
        state.exam = null;
        state.course = id;
        state.tab = "topics";
        state.page = "course";
      } else if (action === "tab") {
        state.tab = tab;
      } else if (action === "back-catalog") {
        state.page = "catalog";
      } else if (action === "back-admin") {
        state.page = "admin";
      } else if (action === "back-announcements") {
        state.page = "announcements";
      } else if (action === "back-members") {
        state.page = "members";
      } else if (action === "back-payments") {
        state.page = state.paymentReturnPage || "payment-info";
      } else if (action === "manage-payments") {
        if (!isAdmin()) throw new Error("Solo el administrador puede gestionar pagos.");
        state.paymentUser = id;
        state.paymentReturnPage = button.dataset.return === "members" ? "members" : "payment-info";
        state.page = "manage-payments";
      } else if (action === "confirm-payment") {
        if (!isAdmin()) throw new Error("Solo el administrador puede gestionar pagos.");
        if (!confirm("¿Verificaste en Mercado Pago la operación aprobada por $15.000 CLP, el alumno y la modalidad?")) return;
        button.disabled = true;
        const requestRef = doc(db, "paymentRequests", id);
        await runTransaction(db, async transaction => {
          const request = await transaction.get(requestRef);
          if (!request.exists() || request.data().userId !== state.paymentUser || request.data().status !== "pending") throw new Error("La solicitud ya no está pendiente.");
          const reference = request.data().reference;
          if (!/^[A-Z0-9_-]{5,64}$/.test(reference)) throw new Error("El número de operación no es válido.");
          const receiptRef = doc(db, "paymentReceipts", reference);
          if ((await transaction.get(receiptRef)).exists()) throw new Error("Esta operación ya fue confirmada para otra solicitud.");
          transaction.set(receiptRef, { requestId: id, userId: state.paymentUser, verifiedAt: serverTimestamp() });
          transaction.update(requestRef, { status: "paid", verifiedAt: serverTimestamp(), verifiedBy: state.user.uid });
        });
        notify("Pago confirmado. Ahora puedes dar acceso.");
      } else if (action === "grant-payment") {
        if (!isAdmin()) throw new Error("Solo el administrador puede gestionar pagos.");
        if (!confirm("¿Habilitar el acceso correspondiente a este pago confirmado?")) return;
        button.disabled = true;
        const requestRef = doc(db, "paymentRequests", id);
        await runTransaction(db, async transaction => {
          const request = await transaction.get(requestRef);
          if (!request.exists() || request.data().userId !== state.paymentUser || request.data().status !== "paid") throw new Error("El pago no está confirmado.");
          const payment = request.data();
          if (payment.accessGrantedAt) throw new Error("Este pago ya habilitó acceso.");
          const userRef = doc(db, "users", state.paymentUser);
          const user = await transaction.get(userRef);
          if (!user.exists()) throw new Error("El alumno ya no existe.");
          let enrollmentRef;
          let enrollment;
          if (payment.scope === "course" && payment.courseId) {
            const course = await transaction.get(courseRef(payment.courseId));
            if (!course.exists()) throw new Error("El curso ya no existe.");
            enrollmentRef = doc(db, "courses", payment.courseId, "enrollments", state.paymentUser);
            enrollment = await transaction.get(enrollmentRef);
          } else if (payment.scope !== "all") {
            throw new Error("La modalidad del pago no es válida.");
          }
          if (payment.scope === "all") transaction.update(userRef, { accessAll: true });
          else if (!enrollment.exists()) transaction.set(enrollmentRef, { userId: state.paymentUser, createdAt: serverTimestamp(), completedLessons: [] });
          transaction.update(requestRef, { accessGrantedAt: serverTimestamp(), accessGrantedBy: state.user.uid });
        });
        notify("Acceso habilitado. El alumno puede actualizar la página.");
      } else if (action === "back-manage") {
        state.page = "manage";
      } else if (action === "manage-course") {
        if (id) state.course = id;
        state.page = "manage";
      } else if (action === "create-course-task") {
        if (!isStaff()) throw new Error("Solo los profesores y administradores pueden crear tareas.");
        state.course = id;
        state.editor = { kind: "tasks" };
        state.page = "editor";
      } else if (action === "review-course-task") {
        if (!isStaff()) throw new Error("Solo los profesores y administradores pueden revisar tareas.");
        state.course = button.dataset.course;
        state.task = id;
        state.page = "review";
      } else if (action === "course-averages") {
        if (!isStaff()) throw new Error("Solo los profesores y administradores pueden consultar promedios.");
        state.course = id;
        state.page = "course-averages";
      } else if (action === "share-grade-report") {
        if (!isStaff()) throw new Error("Solo los profesores y administradores pueden enviar informes.");
        const reportData = state.gradeReports?.get(id);
        if (!reportData?.result) throw new Error("No se encontró el informe solicitado.");
        button.disabled = true;
        const blob = await createGradeReport(reportData);
        const file = new File([blob], "calificaciones.pdf", { type: "application/pdf" });
        let shared = false;
        if (typeof navigator.share === "function" && navigator.canShare?.({ files: [file] })) {
          try {
            await navigator.share({ files: [file], title: "Informe de calificaciones", text: `Informe de ${reportData.student} · ${reportData.course}${reportData.email ? ` · Destinatario: ${reportData.email}` : ""}` });
            shared = true;
          } catch (error) {
            if (error.name === "AbortError") {
              button.disabled = false;
              return;
            }
            if (error.name !== "NotAllowedError") throw error;
          }
        }
        if (!shared) {
          const url = URL.createObjectURL(blob);
          const link = document.createElement("a");
          link.href = url;
          link.download = file.name;
          link.click();
          setTimeout(() => URL.revokeObjectURL(url), 60000);
          notify("PDF descargado. Adjunta el archivo en el correo.");
          window.location.href = `mailto:${encodeURIComponent(reportData.email)}?subject=${encodeURIComponent("Informe de calificaciones")}`;
        }
        button.disabled = false;
        return;
      } else if (action === "back-averages") {
        state.page = "averages";
      } else if (action === "preview-course") {
        state.tab = "topics";
        state.page = "course";
      } else if (action === "edit-profile") {
        state.profileEditing = true;
      } else if (action === "cancel-profile") {
        state.profileEditing = false;
      } else if (action === "edit-course") {
        state.editor = { kind: "course", id };
        state.page = "editor";
      } else if (action === "edit-member") {
        if (!isStaff() || !id || id === state.user.uid) throw new Error("No se puede editar esta cuenta desde aquí.");
        state.editor = { kind: "member", id };
        state.page = "editor";
      } else if (action === "edit-account") {
        if (!isAdmin() || !id || id === state.user.uid) throw new Error("No se puede gestionar esta cuenta.");
        state.accountUser = id;
        state.page = "account-editor";
      } else if (action === "edit-content") {
        state.editor = { kind, id };
        state.page = "editor";
      } else if (action === "new-announcement") {
        if (!isStaff()) throw new Error("Solo los profesores y administradores pueden crear anuncios.");
        state.editor = { kind: "announcement" };
        state.page = "editor";
      } else if (action === "review-task") {
        state.task = id;
        state.page = "review";
      } else if (action === "review-exam") {
        state.examId = id;
        state.page = "review-exam";
      } else if (action === "reset-exam") {
        if (!confirm("Se eliminará este intento y su resultado. ¿Habilitar un nuevo intento?")) return;
        button.disabled = true;
        const batch = writeBatch(db);
        batch.delete(examAttemptRef(state.course, state.examId, id));
        batch.delete(doc(db, "courses", state.course, "quizzes", state.examId, "attempts", id));
        await batch.commit();
        notify("Se habilitó un nuevo intento.");
      } else if (action === "start-exam") {
        if (!confirm("El tiempo comenzará ahora y seguirá transcurriendo aunque cierres la página. ¿Comenzar?")) return;
        button.disabled = true;
        state.exam = { ...await startStudentExam(state.course, id), title: button.dataset.title };
      } else if (action === "add-question") {
        const list = document.querySelector("#question-editors");
        if (list.children.length >= 50) throw new Error("Puedes añadir hasta 50 preguntas.");
        list.insertAdjacentHTML("beforeend", questionEditorHtml());
        return;
      } else if (action === "remove-question") {
        const list = document.querySelector("#question-editors");
        if (list.children.length <= 1) throw new Error("La prueba debe tener al menos una pregunta.");
        button.closest(".question-editor").remove();
        return;
      } else if (action === "add-option") {
        const list = button.closest(".question-editor").querySelector(".question-options");
        if (list.children.length >= 10) throw new Error("Puedes añadir hasta 10 opciones por pregunta.");
        const group = list.querySelector('input[type="radio"]').name.slice("correct-".length);
        list.insertAdjacentHTML("beforeend", questionOptionHtml(group));
        return;
      } else if (action === "remove-option") {
        const option = button.closest(".question-option");
        if (option.parentElement.children.length <= 2) throw new Error("Cada pregunta necesita al menos dos opciones.");
        option.remove();
        return;
      } else if (action === "delete-content") {
        if (!confirm(`¿Eliminar "${button.dataset.name}"? Esta acción no se puede deshacer.`)) return;
        button.disabled = true;
        const target = doc(db, "courses", state.course, kind, id);
        if (kind === "quizzes" || kind === "tasks") {
          const children = await getDocs(collection(target, kind === "quizzes" ? "attempts" : "submissions"));
          if (!children.empty) throw new Error("No se puede eliminar contenido con intentos o entregas registradas.");
        }
        if (kind === "quizzes") {
          const attempts = await getDocs(collection(examRef(state.course, id), "attempts"));
          if (!attempts.empty) throw new Error("No se puede eliminar una prueba con intentos registrados.");
        }
        if (kind === "topics") {
          const lessons = await getDocs(query(courseCollection(state.course, "lessons"), where("topicId", "==", id)));
          if (!lessons.empty) throw new Error("No se puede eliminar este tema porque hay registros históricos de lecciones asociados.");
        }
        const existing = await getDoc(target);
        if (kind === "quizzes") {
          const publishedRef = examRef(state.course, id);
          const batch = writeBatch(db);
          batch.delete(publishedRef);
          batch.delete(target);
          await batch.commit();
          try {
            const [versions, keys] = await Promise.all([
              getDocs(collection(publishedRef, "versions")), getDocs(collection(target, "keys"))
            ]);
            for (const item of [...versions.docs, ...keys.docs]) await deleteDoc(item.ref);
          } catch (error) {
            console.error(error);
            throw new Error("La prueba se eliminó, pero no se pudieron limpiar todas sus versiones y pautas.");
          }
        } else {
          await deleteDoc(target);
        }
        if (existing.exists()) {
          try {
            if (kind === "resources" && existing.data().storageProvider === "supabase") await requestAssignmentFile({ operation: "delete-material", courseId: state.course, path: existing.data().storagePath });
            else await removeStoredFile(kind === "resources" ? existing.data().storagePath : kind === "topics" ? existing.data().imagePath : null);
          } catch (error) {
            console.error(error);
            await render();
            throw new Error("Se eliminó el contenido, pero no se pudo eliminar su archivo de Storage.");
          }
        }
        let statsFailed = false;
        if (kind === "resources" || kind === "quizzes") {
          try {
            await refreshCourseStats(state.course);
          } catch (error) {
            console.error(error);
            statsFailed = true;
          }
        }
        notify(statsFailed ? "Contenido eliminado, pero no se actualizaron los conteos del curso." : "Contenido eliminado.", statsFailed);
      } else if (action === "enroll") {
        button.disabled = true;
        await setDoc(doc(db, "courses", state.course, "enrollments", state.user.uid), {
          userId: state.user.uid, createdAt: serverTimestamp(), completedLessons: []
        });
        notify("Inscripción realizada correctamente.");
      } else if (action === "delete-photo") {
        if (!confirm("¿Quitar tu foto de perfil?")) return;
        button.disabled = true;
        await updateDoc(doc(db, "users", state.user.uid), { photoUrl: "" });
        state.profile.photoUrl = "";
        notify("Foto quitada.");
      } else {
        return;
      }
      await render();
    } catch (error) {
      button.disabled = false;
      report(error);
    }
  });

  function parseQuestions(form) {
    const questions = [...form.querySelectorAll(".question-editor")].map(editor => {
      const options = [...editor.querySelectorAll(".question-option")];
      return {
        question: editor.querySelector(".question-text").value,
        options: options.map(option => option.querySelector(".option-text").value),
        answer: options.findIndex(option => option.querySelector('input[type="radio"]').checked)
      };
    });
    if (!Array.isArray(questions) || questions.length < 1 || questions.length > 50 ||
      questions.some(q => !q || typeof q.question !== "string" || !q.question.trim() ||
        !Array.isArray(q.options) || q.options.length < 2 || q.options.length > 10 ||
        q.options.some(option => typeof option !== "string" || !option.trim()) ||
        !Number.isInteger(q.answer) || q.answer < 0 || q.answer >= q.options.length)) {
      throw new Error("Cada pregunta necesita texto, entre 2 y 10 opciones y un índice de respuesta válido. Máximo: 50 preguntas.");
    }
    return questions.map(q => ({ question: q.question.trim(), options: q.options.map(o => o.trim()), answer: q.answer }));
  }
  async function saveEditor(form, data) {
    const { kind, id } = state.editor;
    if (kind === "member") {
      if (!isStaff() || !id || id === state.user.uid) throw new Error("No se puede editar esta cuenta desde aquí.");
      const name = data.get("name").trim();
      const address = data.get("address").trim();
      const phone = data.get("phone").trim();
      if (!name || name.length > 100 || address.length > 300 || phone.length > 30) throw new Error("Revisa el nombre, la dirección y el teléfono.");
      const changes = { name, address, phone };
      const photo = data.get("photo");
      if (photo?.name && data.has("removePhoto")) throw new Error("Selecciona una foto nueva o quita la actual, no ambas.");
      if (photo?.name) changes.photoUrl = await prepareImage(photo, 480);
      else if (data.has("removePhoto")) changes.photoUrl = "";
      await updateDoc(doc(db, "users", id), changes);
      notify("Perfil actualizado.");
      state.page = "members";
      await render();
      return;
    }
    const title = data.get("title").trim();
    if (!title) throw new Error("El título es obligatorio.");
    let payload = { title };
    if (kind === "course") {
      payload = { ...payload, ...richPayload(data, "description"), published: data.has("published") };
    } else if (kind === "announcement") {
      payload = { ...payload, ...richPayload(data, "body"), createdAt: serverTimestamp() };
      if (!payload.body) throw new Error("El mensaje es obligatorio.");
    } else {
      const order = Number(data.get("order"));
      if (!Number.isInteger(order) || order < 0) throw new Error("El orden debe ser un número entero positivo o cero.");
      payload.order = order;
      if (kind === "tasks") {
        Object.assign(payload, richPayload(data, "description"));
        payload.dueDate = data.get("dueDate");
        if (!payload.description) throw new Error("Las instrucciones son obligatorias.");
      } else if (kind === "quizzes") {
        payload.questions = parseQuestions(form);
        Object.assign(payload, richPayload(data, "description"));
        payload.timeLimit = Number(data.get("timeLimit"));
        if (!Number.isInteger(payload.timeLimit) || payload.timeLimit < 1 || payload.timeLimit > 180) throw new Error("El tiempo debe ser de 1 a 180 minutos.");
        payload.published = data.has("published");
      } else if (kind === "topics") {
        Object.assign(payload, richPayload(data, "description"));
      } else if (kind !== "resources") {
        throw new Error("Tipo de contenido no válido.");
      }
    }
    let oldPath = null;
    let newMaterialPath = null;
    let oldMaterialPath = null;
    let courseId = id;
    let supportPdfMetadata = null;
    let removeSupportPdf = false;
    let hasLegacySupportPdf = false;
    let meetingMetadata = null;
    let existingMeeting = null;
    if (kind === "course") {
      const existing = id ? await getDoc(courseRef(id)) : null;
      if (id && !existing.exists()) throw new Error("El curso ya no existe.");
      hasLegacySupportPdf = !!existing?.data()?.supportPdfUrl;
      courseId = id || doc(collection(db, "courses")).id;
      const [existingPdf, meeting] = id ? await Promise.all([
        getDoc(doc(db, "courses", id, "materials", "supportPdf")),
        getDoc(doc(db, "courses", id, "materials", "meeting"))
      ]) : [null, null];
      existingMeeting = meeting;
      const cover = data.get("coverImage");
      if (cover?.name) payload.coverImageUrl = await prepareImage(cover, 1200);
      const meetingInput = data.get("meetingUrl").trim();
      const validMeetingUrl = meetingInput ? googleMeetUrl(meetingInput) : "";
      if (meetingInput && !validMeetingUrl) throw new Error("Usa un enlace HTTPS válido de meet.google.com.");
      if (validMeetingUrl) meetingMetadata = { url: validMeetingUrl };
      const pdfInput = (data.get("supportPdfUrl") || "").trim();
      const previousPdf = existingPdf?.exists() ? existingPdf.data() : null;
      const previousUrl = previousPdf?.downloadUrl || existing?.data()?.supportPdfUrl || "";
      const previousDriveUrl = googleDriveFileUrl(previousUrl);
      if (pdfInput) {
        const pdfUrl = googleDriveFileUrl(pdfInput);
        if (!pdfUrl || pdfInput.length > 2048) throw new Error("Pega un enlace HTTPS válido de un archivo de Google Drive.");
        if (pdfUrl !== previousDriveUrl) {
          oldPath = previousPdf?.storagePath || existing?.data()?.supportPdfPath || null;
          supportPdfMetadata = { title: "Material de apoyo", name: "PDF en Google Drive", downloadUrl: pdfUrl, mimeType: "application/pdf" };
        }
      } else if (previousDriveUrl) {
        removeSupportPdf = !!previousPdf;
        if (!previousPdf && id) Object.assign(payload, {
          supportPdfUrl: deleteField(), supportPdfPath: deleteField(),
          supportPdfName: deleteField(), supportPdfSize: deleteField()
        });
      }
    }
    if (kind === "resources" || kind === "topics") {
      const existing = id ? await getDoc(doc(db, "courses", state.course, kind, id)) : null;
      if (id && !existing.exists()) throw new Error("El contenido ya no existe.");
      if (kind === "resources") {
        const file = data.get("resourceFile");
        if (file?.name && file.size) {
          if (file.size > 20 * 1024 * 1024) throw new Error("El documento debe pesar como máximo 20 MB.");
          const upload = await requestAssignmentFile({ operation: "create-material-upload", courseId: state.course, fileName: file.name, fileType: file.type, fileSize: file.size });
          const { error } = await supabaseClient.storage.from("entregas-alumnos").uploadToSignedUrl(upload.path, upload.token, file, { contentType: upload.contentType });
          if (error) throw error;
          newMaterialPath = upload.path;
          const previous = existing?.data();
          if (previous?.storageProvider === "supabase") oldMaterialPath = previous.storagePath || null;
          else oldPath = previous?.storagePath || null;
          Object.assign(payload, { name: file.name, size: file.size, mimeType: upload.contentType, storageProvider: "supabase", storagePath: upload.path });
          if (id) Object.assign(payload, { downloadUrl: deleteField(), imageData: deleteField() });
        } else if (!id) {
          throw new Error("Selecciona el documento que quieres subir.");
        }
      } else {
        const file = data.get("image");
        if (file?.name) {
          const image = await prepareImage(file, 1200);
          oldPath = existing?.data()?.imagePath;
          payload.imageUrl = image;
          if (id && oldPath) payload.imagePath = deleteField();
        }
      }
    }
    try {
    if (kind === "announcement") {
      await addDoc(collection(db, "announcements"), payload);
    } else if (kind === "course") {
      if (id) await updateDoc(courseRef(id), payload);
      else await setDoc(courseRef(courseId), {
        ...payload, supportDocumentCount: 0, onlineTestCount: 0, createdAt: serverTimestamp()
      });
      if (supportPdfMetadata) {
        try {
          await setDoc(doc(db, "courses", courseId, "materials", "supportPdf"), {
            ...supportPdfMetadata, createdAt: serverTimestamp()
          });
        } catch (error) {
          console.error(error);
          throw new Error("El curso se guardó, pero no se pudo guardar el enlace del PDF de apoyo.");
        }
      } else if (removeSupportPdf) {
        try {
          await deleteDoc(doc(db, "courses", courseId, "materials", "supportPdf"));
        } catch (error) {
          console.error(error);
          throw new Error("El curso se guardó, pero no se pudo quitar el enlace del PDF de apoyo.");
        }
      }
      if ((supportPdfMetadata || removeSupportPdf) && id && hasLegacySupportPdf) {
        try {
          await updateDoc(courseRef(courseId), {
            supportPdfUrl: deleteField(), supportPdfPath: deleteField(),
            supportPdfName: deleteField(), supportPdfSize: deleteField()
          });
        } catch (error) {
          console.error(error);
          throw new Error("Se actualizó el PDF, pero no se pudo retirar el enlace anterior del curso.");
        }
      }
      const meetingRef = doc(db, "courses", courseId, "materials", "meeting");
      try {
        if (meetingMetadata) {
          await setDoc(meetingRef, { ...meetingMetadata, updatedAt: serverTimestamp() });
        } else if (existingMeeting?.exists()) {
          await deleteDoc(meetingRef);
        }
      } catch (error) {
        throw new Error("El curso se guardó, pero no se pudo actualizar el enlace de Google Meet.");
      }
    } else if (kind === "quizzes") {
      if (id) await migrateExam(state.course, id);
      const target = id ? doc(db, "courses", state.course, kind, id) : doc(courseCollection(state.course, kind));
      const batch = writeBatch(db);
      batch.set(target, { ...payload, ...(id ? {} : { createdAt: serverTimestamp() }) }, { merge: true });
      writeExamPublication(batch, state.course, target.id, payload);
      await batch.commit();
    } else if (id) {
      await updateDoc(doc(db, "courses", state.course, kind, id), payload);
    } else {
      await addDoc(courseCollection(state.course, kind), { ...payload, createdAt: serverTimestamp() });
    }
    } catch (error) {
      if (newMaterialPath) await requestAssignmentFile({ operation: "delete-material", courseId: state.course, path: newMaterialPath }).catch(console.error);
      throw error;
    }
    if (oldMaterialPath) await requestAssignmentFile({ operation: "delete-material", courseId: state.course, path: oldMaterialPath }).catch(console.error);
    if (oldPath) {
      try {
        await removeStoredFile(oldPath);
      } catch (error) {
        console.error(error);
        state.page = kind === "course" ? "admin" : "manage";
        await render();
        throw new Error("Los cambios se guardaron, pero no se pudo eliminar el archivo anterior de Storage.");
      }
    }
    let statsFailed = false;
    if (kind === "resources" || kind === "quizzes") {
      try {
        await refreshCourseStats(state.course);
      } catch (error) {
        console.error(error);
        statsFailed = true;
      }
    }
    state.page = kind === "announcement" ? "announcements" : kind === "course" ? "admin" : "manage";
    notify(statsFailed ? "Contenido guardado, pero no se actualizaron los conteos del curso." : "Cambios guardados.", statsFailed);
    await render();
  }
  root.addEventListener("submit", async event => {
    event.preventDefault();
    const form = event.target;
    const button = form.querySelector('button[type="submit"], button:not([type])');
    const buttonLabel = button?.textContent;
    if (button) {
      button.disabled = true;
      if (form.dataset.form === "assignment-submit") button.textContent = "Enviando entrega...";
    }
    try {
      readRichFields(form);
      const data = new FormData(form);
      switch (form.dataset.form) {
        case "login":
          await signInWithEmailAndPassword(auth, data.get("email").trim(), data.get("password"));
          break;
        case "register": {
          const name = data.get("name").trim();
          const address = data.get("address").trim();
          const phone = data.get("phone").trim();
          if (!name) throw new Error("Indica tu nombre.");
          if (!address || address.length > 300 || !phone || phone.length > 30) throw new Error("Indica una dirección y un teléfono válidos.");
          state.registering = true;
          try {
            const credential = await createUserWithEmailAndPassword(auth, data.get("email").trim(), data.get("password"));
            await updateProfile(credential.user, { displayName: name });
            await enter(credential.user, { address, phone });
            notify("Cuenta creada. ¡Bienvenido al aula!");
          } finally {
            state.registering = false;
          }
          break;
        }
        case "reset":
          await sendPasswordResetEmail(auth, data.get("email").trim());
          notify("Si el correo está registrado, recibirás instrucciones para recuperar tu acceso.");
          renderAuth("login");
          break;
        case "assignment-create": {
          if (!isStaff()) throw new Error("Solo el profesor puede programar actividades.");
          const title = data.get("title").trim();
          const type = data.get("type");
          const dueDate = data.get("dueDate");
          const description = data.get("description").trim();
          if (!title || title.length > 120) throw new Error("Escribe un título de hasta 120 caracteres.");
          if (!["work", "exam"].includes(type)) throw new Error("Selecciona Trabajo o Prueba.");
          if (!parseDateKey(dueDate) || dueDate < localDateKey()) throw new Error("Elige una fecha válida de hoy en adelante.");
          if (description.length > 1500) throw new Error("Las indicaciones no pueden superar los 1500 caracteres.");
          await addDoc(collection(db, "assignments"), {
            title, type, dueDate, description, createdBy: state.user.uid,
            createdAt: serverTimestamp(), updatedAt: serverTimestamp()
          });
          state.calendarMonth = dueDate.slice(0, 7);
          state.calendarSelectedDate = dueDate;
          notify("Actividad programada y añadida al calendario de los alumnos.");
          await render();
          break;
        }
        case "assignment-submit": {
          if (isStaff()) throw new Error("Solo los alumnos pueden entregar actividades.");
          const assignmentSnap = await getDoc(doc(db, "assignments", form.dataset.id));
          if (!assignmentSnap.exists()) throw new Error("Esta actividad ya no está disponible.");
          const assignment = assignmentSnap.data();
          if (!parseDateKey(assignment.dueDate) || assignment.dueDate < localDateKey()) throw new Error("El plazo de entrega ya venció.");
          const selectedFile = data.get("file");
          const file = selectedFile instanceof File && selectedFile.name ? selectedFile : null;
          const inputLink = data.get("link").trim();
          const link = inputLink ? safeHttpsUrl(inputLink) : "";
          if (inputLink && !link) throw new Error("El enlace debe comenzar con https:// y ser válido.");
          if (!file && !link) throw new Error("Adjunta una fotografía o documento, o pega un enlace seguro.");
          if (file) {
            const extension = file.name.slice(file.name.lastIndexOf(".")).toLowerCase();
            const allowedExtensions = [".jpg", ".jpeg", ".png", ".webp", ".gif", ".heic", ".heif", ".pdf", ".doc", ".docx", ".odt", ".rtf", ".txt", ".xls", ".xlsx", ".ppt", ".pptx"];
            if (!allowedExtensions.includes(extension)) throw new Error("Ese tipo de archivo no está permitido.");
            if (file.size > 20 * 1024 * 1024) throw new Error("El archivo debe pesar como máximo 20 MB.");
          }
          const submissionRef = doc(db, "assignments", form.dataset.id, "submissions", state.user.uid);
          const previousSnap = await getDoc(submissionRef);
          const previous = previousSnap.exists() ? previousSnap.data() : null;
          const pathPrefix = `assignment-submissions/${form.dataset.id}/${state.user.uid}/`;
          const previousPath = previous?.filePath || "";
          if (previousPath && !previousPath.startsWith(pathPrefix)) throw new Error("La ruta del archivo anterior no es válida. Contacta al profesor.");
          let filePath = "";
          try {
            if (file) {
              const signedUpload = await requestAssignmentFile({
                operation: "create-upload",
                assignmentId: form.dataset.id,
                fileName: file.name,
                fileType: file.type,
                fileSize: file.size
              });
              filePath = signedUpload.path;
              const { error } = await supabaseClient.storage.from("entregas-alumnos").uploadToSignedUrl(
                signedUpload.path,
                signedUpload.token,
                file,
                { contentType: signedUpload.contentType }
              );
              if (error) throw error;
            }
            await setDoc(submissionRef, {
              userId: state.user.uid,
              userName: state.profile.name,
              link,
              ...(file
                ? {
                  filePath, storageProvider: "supabase", fileName: file.name, fileSize: file.size,
                  fileUploadedAt: serverTimestamp()
                }
                : {}),
              createdAt: previous?.createdAt || serverTimestamp(),
              updatedAt: serverTimestamp()
            });
          } catch (error) {
            if (filePath) {
              try {
                await requestAssignmentFile({
                  operation: "discard-upload",
                  assignmentId: form.dataset.id,
                  path: filePath
                });
              } catch (cleanupError) {
                console.error("No se pudo limpiar el archivo de una entrega fallida.", cleanupError);
              }
            }
            throw error;
          }
          let cleanupFailed = false;
          if (previousPath && previousPath !== filePath) {
            try {
              if (previous?.storageProvider === "supabase") {
                await requestAssignmentFile({
                  operation: "discard-upload",
                  assignmentId: form.dataset.id,
                  path: previousPath
                });
              } else {
                await removeStoredFile(previousPath);
              }
            } catch (error) {
              console.error("No se pudo eliminar el archivo anterior de la entrega.", error);
              cleanupFailed = true;
            }
          }
          notify(cleanupFailed
            ? "Entrega guardada, pero no se pudo quitar el archivo anterior."
            : "Entrega enviada. El profesor podrá revisarla.", cleanupFailed);
          await render();
          break;
        }
        case "payment-settings": {
          const url = data.get("url").trim();
          const scope = data.get("scope");
          if (url && !paymentUrl(url)) throw new Error("Usa un enlace HTTPS de Mercado Pago Chile o mpago.la.");
          if (scope !== "all" && scope !== "course") throw new Error("La modalidad de pago no es válida.");
          await setDoc(doc(db, "settings", "payment"), { url, scope });
          notify("Configuración de pagos guardada.");
          await render();
          break;
        }
        case "curriculum-settings": {
          const title = data.get("title").trim();
          const content = richPayload(data, "body");
          if (!title || title.length > 100) throw new Error("Revisa el título de la malla curricular.");
          await setDoc(doc(db, "settings", "curriculum"), { title, ...content, updatedAt: serverTimestamp(), updatedBy: state.user.uid });
          notify("Malla curricular guardada.");
          await render();
          break;
        }
        case "payment-request": {
          const settings = await paymentSettings();
          if (!settings || !paymentUrl(settings.url) || !["all", "course"].includes(settings.scope)) throw new Error("El enlace de pago no está configurado.");
          if (settings.scope !== form.dataset.scope || paymentUrl(settings.url) !== form.dataset.paymentUrl) throw new Error("La configuración de pago cambió. Contacta al administrador antes de informar esta operación.");
          const reference = data.get("reference").trim().toUpperCase();
          if (!/^[A-Z0-9_-]{5,64}$/.test(reference)) throw new Error("El número de operación debe tener entre 5 y 64 letras, números, guiones o guiones bajos.");
          const courseId = settings.scope === "course" ? data.get("courseId") : "";
          if (settings.scope === "course" && !courseId) throw new Error("Selecciona el curso que pagaste.");
          await addDoc(collection(db, "paymentRequests"), {
            userId: state.user.uid, reference, courseId, scope: settings.scope,
            amount: paymentAmount, status: "pending", createdAt: serverTimestamp()
          });
          notify("Pago informado. El administrador debe verificarlo.");
          await render();
          break;
        }
        case "profile": {
          const name = data.get("name").trim();
          const address = data.get("address").trim();
          const phone = data.get("phone").trim();
          if (!name || name.length > 100 || address.length > 300 || phone.length > 30) throw new Error("Revisa el nombre, la dirección y el teléfono.");
          const changes = { name, address, phone };
          const photo = data.get("photo");
          if (photo?.name) changes.photoUrl = await prepareImage(photo, 480);
          await updateDoc(doc(db, "users", state.user.uid), changes);
          Object.assign(state.profile, changes);
          state.profileEditing = false;
          notify("Perfil actualizado.");
          await render();
          break;
        }
        case "account": {
          if (!isAdmin() || !state.accountUser || state.accountUser === state.user.uid) throw new Error("No se puede gestionar esta cuenta.");
          if (!confirm("¿Guardar el rol y el estado de acceso de este usuario?")) break;
          const role = data.get("role");
          if (!["student", "teacher", "admin"].includes(role)) throw new Error("Rol no válido.");
          const suspend = data.has("disabled");
          const duration = data.get("duration");
          const spans = { "1h": 3600e3, "1d": 864e5, "3d": 3 * 864e5, "7d": 7 * 864e5, "15d": 15 * 864e5, "30d": 30 * 864e5 };
          const changes = { role, disabled: suspend };
          if (!suspend) changes.suspendedUntil = deleteField();
          else if (duration === "indef") changes.suspendedUntil = deleteField();
          else if (spans[duration]) changes.suspendedUntil = Timestamp.fromMillis(Date.now() + spans[duration]);
          else if (duration !== "keep") throw new Error("Duración no válida.");
          await updateDoc(doc(db, "users", state.accountUser), changes);
          notify("Acceso actualizado.");
          state.page = "members";
          await render();
          break;
        }
        case "submission": {
          const text = data.get("text").trim();
          if (!text) throw new Error("Escribe tu respuesta antes de enviar.");
          const ref = doc(db, "courses", state.course, "tasks", form.dataset.id, "submissions", state.user.uid);
          const previous = await getDoc(ref);
          if (previous.exists()) await updateDoc(ref, { text, updatedAt: serverTimestamp() });
          else await setDoc(ref, { userId: state.user.uid, userName: state.profile.name, text, updatedAt: serverTimestamp() });
          notify("Entrega guardada.");
          await render();
          break;
        }
        case "announcement-comment": {
          const body = data.get("body").trim();
          if (!body || body.length > 1000) throw new Error("El comentario debe tener entre 1 y 1000 caracteres.");
          const payment = await getDoc(doc(db, "paymentRequests", form.dataset.paymentRequest));
          if (!payment.exists() || payment.data().userId !== state.user.uid ||
              payment.data().status !== "paid" || !payment.data().verifiedAt) {
            throw new Error("Necesitas un pago verificado para comentar.");
          }
          await addDoc(collection(db, "announcements", form.dataset.id, "comments"), {
            userId: state.user.uid,
            userName: state.profile.name,
            paymentRequestId: form.dataset.paymentRequest,
            body,
            createdAt: serverTimestamp()
          });
          notify("Comentario publicado.");
          await render();
          break;
        }
        case "grade": {
          const grade = Number(data.get("grade"));
          if (!Number.isFinite(grade) || grade < 0 || grade > 100) throw new Error("La calificación debe estar entre 0 y 100.");
          await updateDoc(doc(db, "courses", state.course, "tasks", state.task, "submissions", form.dataset.id), {
            grade, feedback: data.get("feedback").trim(), gradedAt: serverTimestamp()
          });
          notify("Revisión guardada.");
          await render();
          break;
        }
        case "exam": {
          const answers = state.exam.questions.map((_, index) => data.has(`q${index}`) ? Number(data.get(`q${index}`)) : -1);
          await submitStudentExam(state.course, form.dataset.id, answers);
          state.exam = null;
          notify("Respuestas guardadas. Tu prueba está pendiente de calificación.");
          await render();
          break;
        }
        case "editor":
          await saveEditor(form, data);
          break;
        case "certificate-lookup": {
          const box = root.querySelector("#cert-results");
          const key = normalizeRut(data.get("rut"));
          if (!key) {
            box.innerHTML = `<p class="cert-message">El RUT ingresado no es válido. Revisa el número y el dígito verificador.</p>`;
            break;
          }
          box.innerHTML = `<p class="cert-message">Buscando documentos…</p>`;
          const person = await getDoc(doc(db, "certificates", key));
          const items = person.exists() ? docs(await getDocs(collection(db, "certificates", key, "items"))).sort((a, b) => (b.issuedAt || "").localeCompare(a.issuedAt || "")) : [];
          box.innerHTML = items.length
            ? items.map(item => `<article class="cert-card"><span class="cert-valid">✔ Documento válido</span><h3>${esc(item.type)} · ${esc(item.title)}</h3><p>${esc(person.data().name)} · RUT ${esc(formatRut(key))}</p>${item.description ? `<p class="cert-description">${esc(item.description)}</p>` : ""}<small>Emitido el ${esc(certificateDate(item.issuedAt))}</small><button type="button" class="btn small" data-action="download-certificate" data-rut="${esc(key)}" data-id="${esc(item.id)}">Descargar ${esc(item.type.toLowerCase())}</button></article>`).join("")
            : `<p class="cert-message">No se encontraron documentos emitidos para el RUT ${esc(formatRut(key))}. Si crees que es un error, contacta a Idecav.</p>`;
          break;
        }
        case "certificate": {
          if (!isAdmin()) throw new Error("Solo los administradores pueden emitir certificados.");
          const rutKey = normalizeRut(data.get("rut"));
          if (!rutKey) throw new Error("El RUT no es válido. Revisa el número y el dígito verificador.");
          const name = data.get("name").trim();
          const title = data.get("title").trim();
          const description = (data.get("description") || "").trim();
          const type = data.get("type");
          const issuedAt = data.get("issuedAt");
          const file = data.get("file");
          const itemId = form.dataset.id || "";
          if (!name || !title) throw new Error("Completa el nombre y el curso.");
          if (!["Certificado", "Diploma"].includes(type)) throw new Error("Tipo de documento no válido.");
          if (!/^\d{4}-\d{2}-\d{2}$/.test(issuedAt)) throw new Error("Indica una fecha de emisión válida.");
          const hasFile = Boolean(file?.name && file.size);
          if (!hasFile && !itemId) throw new Error("Selecciona el archivo del documento.");
          if (hasFile && file.size > 20 * 1024 * 1024) throw new Error("El archivo debe pesar como máximo 20 MB.");
          if (itemId) {
            const itemRef = doc(db, "certificates", rutKey, "items", itemId);
            const current = await getDoc(itemRef);
            if (!current.exists()) throw new Error("El documento ya no existe.");
            const changes = { type, title, description, issuedAt, updatedAt: serverTimestamp() };
            if (hasFile) {
              const upload = await uploadCertificate(rutKey, file);
              Object.assign(changes, { fileName: file.name, fileSize: file.size, storagePath: upload.path, storageProvider: upload.provider });
            }
            await setDoc(doc(db, "certificates", rutKey), { name, updatedAt: serverTimestamp() }, { merge: true });
            await updateDoc(itemRef, changes);
            state.certEdit = null;
            notify("Documento actualizado.");
            await render();
            break;
          }
          const upload = await uploadCertificate(rutKey, file);
          await setDoc(doc(db, "certificates", rutKey), { rut: formatRut(rutKey), name, updatedAt: serverTimestamp() }, { merge: true });
          await addDoc(collection(db, "certificates", rutKey, "items"), {
            type, title, description, issuedAt, fileName: file.name, fileSize: file.size,
            storageProvider: upload.provider, storagePath: upload.path, createdAt: serverTimestamp()
          });
          notify("Documento emitido. Ya se puede validar con el RUT del alumno.");
          await render();
          break;
        }
        default:
          throw new Error("Formulario no reconocido.");
      }
    } catch (error) {
      report(error);
      if (form.dataset.form === "register" && auth.currentUser && !state.profile) {
        root.innerHTML = `<div class="loading"><p>Se creó la cuenta, pero no se pudo completar el perfil. Revisa Firebase y vuelve a iniciar sesión.</p><button class="btn secondary" data-action="logout">Cerrar sesión</button></div>`;
      }
    } finally {
      if (button) {
        button.disabled = false;
        if (buttonLabel !== undefined) button.textContent = buttonLabel;
      }
    }
  });
