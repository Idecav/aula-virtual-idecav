"""Run against a disposable Firestore emulator on 127.0.0.1:18080, project demo-aula."""

import base64
import json
import os
import time
import urllib.error
import urllib.request

if os.environ.get("AULA_DISPOSABLE_EMULATOR") != "1":
    raise SystemExit("Set AULA_DISPOSABLE_EMULATOR=1 only for an isolated, disposable emulator.")

PROJECT = "demo-aula"
BASE = "http://127.0.0.1:18080/v1/projects/" + PROJECT + "/databases/(default)/documents/"


def b64(data):
    return base64.urlsafe_b64encode(json.dumps(data).encode()).decode().rstrip("=")


def token(uid):
    now = int(time.time())
    return ".".join([
        b64({"alg": "none", "typ": "JWT"}),
        b64({"iss": "https://securetoken.google.com/" + PROJECT, "aud": PROJECT,
             "sub": uid, "user_id": uid, "iat": now, "exp": now + 3600,
             "email": uid + "@example.test",
             "firebase": {"sign_in_provider": "password"}}),
        "",
    ])


def value(item):
    if isinstance(item, bool):
        return {"booleanValue": item}
    if isinstance(item, str):
        return {"stringValue": item}
    if isinstance(item, int):
        return {"integerValue": str(item)}
    if isinstance(item, list):
        return {"arrayValue": {"values": [value(v) for v in item]}}
    if isinstance(item, dict) and "timestampValue" in item:
        return item
    raise TypeError(item)


def request(method, url, user, payload=None):
    headers = {"Authorization": "Bearer " + user, "Content-Type": "application/json"}
    body = None if payload is None else json.dumps(payload).encode()
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=10) as response:
            return response.status
    except urllib.error.HTTPError as error:
        return error.code


def patch(path, user, fields):
    return request("PATCH", BASE + path, user,
                   {"fields": {key: value(item) for key, item in fields.items()}})


def create(path, user, fields):
    resource = "projects/" + PROJECT + "/databases/(default)/documents/" + path
    return request("POST", BASE[:-1] + ":commit", user, {"writes": [{
        "update": {"name": resource, "fields": {k: value(v) for k, v in fields.items()}},
        "updateTransforms": [{"fieldPath": "createdAt", "setToServerValue": "REQUEST_TIME"}]
    }]})


def expect(label, status, allowed):
    if (allowed and status >= 300) or (not allowed and status != 403):
        raise AssertionError(f"{label}: HTTP {status}")
    print(label + ": OK")


for path, fields in [
    ("users/admin", {"role": "admin", "name": "Profesor"}),
    ("users/student", {"role": "student", "name": "Alumno"}),
    ("users/other", {"role": "student", "name": "Otro"}),
    ("courses/legacy", {"title": "Anterior", "published": True}),
    ("courses/new", {"title": "Nuevo", "published": True}),
    ("courses/legacy/enrollments/student", {"userId": "student", "completedLessons": ["one"]}),
    ("courses/legacy/lessons/one", {"title": "Lección anterior"}),
    ("courses/new/lessons/one", {"title": "Lección nueva"}),
    ("courses/new/materials/supportPdf", {"name": "apoyo.pdf", "downloadUrl": "https://example.test/apoyo.pdf"}),
    ("settings/payment", {"url": "https://mpago.la/example", "scope": "all"}),
    ("paymentReceipts/EXISTING", {"userId": "other"}),
]:
    expect("Preparar " + path, patch(path, "owner", fields), True)

student, admin, other = token("student"), token("admin"), token("other")
expect("Impedir perfil sin dirección", create("users/new-student", token("new-student"), {
    "name": "Nuevo alumno", "email": "new-student@example.test", "role": "student", "phone": "12345678"
}), False)
expect("Crear perfil con dirección y teléfono", create("users/new-student", token("new-student"), {
    "name": "Nuevo alumno", "email": "new-student@example.test", "role": "student",
    "address": "Calle de prueba 123", "phone": "12345678"
}), True)
expect("Preparar anuncio para comentarios", create("announcements/sample", admin,
    {"title": "Aviso", "body": "Contenido"}), True)
comment_payment = {"userId": "student", "reference": "COMMENT-123", "courseId": "",
                   "scope": "all", "amount": 15000, "status": "pending"}
expect("Informar pago para comentar", create("paymentRequests/comment-payment", student,
    comment_payment), True)
comment = {"userId": "student", "userName": "Alumno", "paymentRequestId": "comment-payment",
           "body": "Comentario de prueba"}
expect("Impedir comentario con pago pendiente", create("announcements/sample/comments/pending",
    student, comment), False)
expect("Verificar pago para comentar", patch("paymentRequests/comment-payment?updateMask.fieldPaths=status&updateMask.fieldPaths=verifiedAt", admin, {
    "userId": "student", "status": "paid",
    "verifiedAt": {"timestampValue": "2026-01-01T00:00:00Z"}
}), True)
expect("Permitir comentario con pago verificado", create("announcements/sample/comments/verified",
    student, comment), True)
expect("Impedir usar pago ajeno en comentario", create("announcements/sample/comments/other-payment",
    other, dict(comment, userId="other", userName="Otro")), False)
expect("Impedir leer material sin inscripción", request("GET", BASE + "courses/new/materials/supportPdf", student), False)
expect("Conservar acceso anterior", request("GET", BASE + "courses/legacy/lessons/one", student), True)
expect("Bloquear curso sin inscripción", request("GET", BASE + "courses/new/lessons/one", student), False)
expect("Impedir inscripción sin autorización", create("courses/new/enrollments/student", student,
    {"userId": "student", "completedLessons": []}), False)
expect("Impedir autoconceder acceso general", patch("users/student?updateMask.fieldPaths=accessAll",
    student, {"accessAll": True}), False)
expect("Impedir leer recibos", request("GET", BASE + "paymentReceipts/EXISTING", student), False)
expect("Impedir crear recibos", patch("paymentReceipts/FAKE123", student, {"userId": "student"}), False)
expect("Impedir cambiar configuración", patch("settings/payment", student,
    {"url": "https://mpago.la/example", "scope": "all"}), False)

pending = {"userId": "student", "reference": "TEST-123", "courseId": "", "scope": "all",
           "amount": 15000, "status": "pending"}
expect("Informar pago pendiente", create("paymentRequests/pending", student, pending), True)
expect("Impedir leer pago ajeno", request("GET", BASE + "paymentRequests/pending", other), False)
expect("Impedir marcar como pagado", patch("paymentRequests/pending?updateMask.fieldPaths=status",
    student, {"status": "paid"}), False)
expect("Administrador confirma pago", patch("paymentRequests/pending?updateMask.fieldPaths=status",
    admin, {"status": "paid"}), True)
expect("Impedir crear pago confirmado", create("paymentRequests/fake", student,
    dict(pending, status="paid")), False)
expect("Impedir importe incorrecto", create("paymentRequests/cheap", student,
    dict(pending, amount=1)), False)
expect("Impedir suplantación", create("paymentRequests/other", student,
    dict(pending, userId="other")), False)
expect("Impedir modalidad diferente", create("paymentRequests/course", student,
    dict(pending, scope="course", courseId="new")), False)
expect("Administrador concede acceso general", patch("users/student?updateMask.fieldPaths=accessAll",
    admin, {"accessAll": True}), True)
expect("Activar curso autorizado", create("courses/new/enrollments/student", student,
    {"userId": "student", "completedLessons": []}), True)
expect("Leer curso autorizado", request("GET", BASE + "courses/new/lessons/one", student), True)
expect("Leer material con inscripción", request("GET", BASE + "courses/new/materials/supportPdf", student), True)
expect("Administrador inscribe alumno", create("courses/new/enrollments/other", admin,
    {"userId": "other", "completedLessons": []}), True)
expect("Administrador cambia modalidad", patch("settings/payment?updateMask.fieldPaths=scope",
    admin, {"scope": "course"}), True)
expect("Informar pago por curso", create("paymentRequests/course-valid", student,
    dict(pending, scope="course", courseId="new", reference="TEST-456")), True)
expect("Impedir curso inexistente", create("paymentRequests/course-invalid", student,
    dict(pending, scope="course", courseId="missing", reference="TEST-789")), False)
expect("Impedir solicitud general en modalidad por curso", create("paymentRequests/wrong-scope", student,
    dict(pending, reference="TEST-999")), False)
