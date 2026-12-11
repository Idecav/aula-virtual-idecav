# Aula Virtual IDECAV

Aplicación web estática de IDE CAV. La autenticación, los cursos, las evaluaciones y los metadatos de las entregas usan Firebase; los archivos nuevos de las entregas se integrarán con Supabase Storage. GitHub Pages solo publica los archivos de la interfaz.

## Publicar en GitHub Pages

El flujo de GitHub Actions de `.github/workflows/pages.yml` publica el contenido de la rama `main` automáticamente. En el repositorio, ve a **Settings → Pages** y selecciona **GitHub Actions** como origen si GitHub todavía no lo ha seleccionado. Cada actualización en `main` iniciará un nuevo despliegue.

Después de publicar, en Firebase Console agrega el dominio de GitHub Pages (por ejemplo, `idecav.github.io`) a **Authentication → Settings → Authorized domains**. El sitio anterior en Firebase Hosting puede mantenerse activo.

## Chat en vivo

Los miembros que inician sesión pueden abrir **Chat** junto a **Abrir mi Biblia**. Incluye una conversación grupal y conversaciones privadas entre dos miembros, sin requisito de pago. Cada mensaje muestra el nombre y la foto actuales del perfil; si no hay foto, muestra una inicial. Los miembros aparecen como contactos después de iniciar sesión al menos una vez desde que se active el chat.

Las miniaturas muestran la presencia aproximada de los miembros conectados, excepto administradores. Una desconexión puede tardar hasta aproximadamente 90 segundos en reflejarse. Los nuevos inicios de sesión de alumnos se anuncian junto al campo de mensaje durante cinco segundos mientras el chat está abierto en la página. Cada sesión no administrativa activa actualiza su presencia en Firestore aproximadamente cada 30 segundos, lo que consume escrituras.

El historial se guarda en Firestore y se pueden cargar mensajes anteriores. Las reglas permiten leer cada conversación privada solo a sus participantes y cada grupo de trabajo solo a sus integrantes; no es cifrado de extremo a extremo. El nombre y la foto se comparten con los miembros autenticados para el directorio del chat. Las escuchas en tiempo real y el historial consumen lecturas y almacenamiento de Firestore; revisa las cuotas del plan.

Al iniciar una conversación privada nueva se envía una solicitud con el primer mensaje. El destinatario puede leerla y aceptarla o rechazarla; hasta que la acepte no se pueden enviar más mensajes ni confirmar su lectura. Una vez aceptada, los mensajes muestran **Leído** al remitente cuando el destinatario los ve en el chat abierto. Las conversaciones privadas anteriores permanecen habilitadas. Las solicitudes no aceptadas vencen a los siete días y su mensaje se elimina para ambos cuando cualquiera de los participantes vuelve a conectarse; la eliminación puede retrasarse si ninguno abre el chat. Después de eliminarse se puede enviar una solicitud nueva.

Cerrar una conversación privada oculta su pestaña solo para quien la cerró, también en sus otros dispositivos. Los mensajes se conservan; la pestaña vuelve al abrirla o al recibir un mensaje nuevo.

Cualquier miembro puede crear un grupo de trabajo desde el chat. El creador selecciona a quién invitar y el destinatario debe aceptar la invitación para entrar. Cada grupo aceptado aparece como pestaña con su nombre; solo sus integrantes pueden leer y escribir sus mensajes. Los mensajes de grupos y de conversaciones privadas aceptadas no caducan automáticamente.

Un integrante puede salir de un grupo y volver únicamente si recibe otra invitación. Para salir, el creador debe transferirlo a otro integrante; si está solo, puede eliminarlo. El creador o un administrador pueden eliminar el grupo, sus mensajes e invitaciones para todos tras confirmar. Los administradores pueden ver los nombres de todos los grupos para gestionarlos, pero no sus mensajes salvo para completar su eliminación. La eliminación se realiza mientras el usuario mantiene la conexión; si se interrumpe, el grupo queda bloqueado y el creador o un administrador puede seleccionar **Continuar eliminación**.

En computador, **Enter** envía y **Shift+Enter** inserta un salto de línea; en Android y otros móviles, Enter inserta un salto de línea. Al pulsar un mensaje se puede abrir un privado con su autor o reaccionar con 👍 ❤️ 😂 😮 😢 🙏. Cada persona puede elegir una reacción por mensaje; al pulsarla de nuevo la quita. En el chat grupal, los administradores pueden fijar únicamente sus propios mensajes por una hora, un día o una semana; al vencer dejan de mostrarse como fijados. Los mensajes originales y los registros de fijación no se eliminan automáticamente.

El indicador del botón y el título de la pestaña avisan de mensajes nuevos mientras el aula está abierta. Los avisos no se guardan al recargar ni llegan con la app cerrada: las notificaciones push quedan pendientes. La app Android usa la web publicada. Después de publicar, la página comprueba al abrirla y al volver a primer plano si hay una versión nueva y permite actualizarla sin borrar datos de navegación. La primera vez puede ser necesario cerrar y abrir la app o esperar a que caduque la caché anterior; guarda los cambios pendientes antes de actualizar.

Con el chat abierto, la pestaña de una conversación con mensajes pendientes palpita; si está fuera de vista se mueve al principio. Al abrir la conversación, el aviso se limpia. Los chats privados se identifican con la foto del perfil o una inicial.

Antes de publicar la web, despliega las reglas de `firestore.rules` en el proyecto correcto. El chat no funcionará con las reglas anteriores. Comprueba después el acceso con dos cuentas de prueba y una tercera cuenta ajena.

Las pruebas visuales simuladas se pueden abrir en `tests/chat_test.html` desde el servidor local. Las pruebas `tests/chat_rules_test.html` y `tests/chat_integration_test.html` requieren un emulador de Firestore **desechable** en `127.0.0.1:18764` para `demo-aula-chat`, con estas reglas cargadas. Ambas borran los datos de ese proyecto en el emulador antes de ejecutarse: nunca las uses con datos que quieras conservar.

## Calendario y entregas

Las actividades y los metadatos de cada entrega continúan en Firestore, en `assignments/{assignmentId}/submissions/{studentUid}`. Una vez desplegadas las funciones y configurada la clave pública, los archivos nuevos se guardarán en el bucket privado `entregas-alumnos` de Supabase Storage, con un máximo de 20 MB. No se habilitan políticas de acceso directo al bucket: las Edge Functions validan el ID token de Firebase y el rol guardado en `users/{uid}` antes de emitir una URL temporal de carga o descarga. El alumno solo puede operar sobre su propia ruta; el profesor puede revisar las entregas y eliminar un archivo únicamente después de confirmar su descarga.

Al retirar o reemplazar un certificado o diploma, el aula no solicita borrar el archivo anterior de Supabase. Al retirarlo, el registro deja de estar disponible para validación pública. Las cargas fallidas también pueden dejar archivos sin registro; su conservación consume almacenamiento. Despliega primero la función `assignment-files` y después publica la web para proteger también las solicitudes de versiones anteriores. Estos cambios no migran archivos a Oracle.

El código local incluye una integración **experimental y desactivada** de certificados con Oracle Object Storage. Las cargas siguen usando Supabase por defecto y los documentos ya existentes no se migran. La función usa exclusivamente variables de entorno del servidor para `ORACLE_ACCESS_KEY_ID`, `ORACLE_SECRET_ACCESS_KEY` y `ORACLE_NAMESPACE`; nunca se deben agregar al sitio ni al repositorio. La opción de carga `ORACLE_CERTIFICATE_UPLOADS` debe permanecer desactivada: antes de habilitarla faltan pruebas reales de permisos, tamaño, CORS y compatibilidad con clientes antiguos que siguen abiertos. Un cliente antiguo no reconoce las URL de descarga de Oracle ni actualiza el proveedor al reemplazar un certificado. Tampoco se han integrado en Oracle las entregas, los materiales, las fotos o el chat.

Las pruebas aisladas de este flujo se ejecutan con Node.js 24: `node --test tests/oracle-certificates.test.cjs tests/oracle-certificate-client.test.cjs tests/certificate-retention.test.cjs`. Simulan los servicios y no sustituyen las pruebas de integración reales.

Una vez configurado el job diario, los archivos que aún estén pendientes se eliminan al cumplir 30 días. El job usa `storage.objects` solo para enumerar archivos; la eliminación se hace por la Storage API, no mediante SQL directo. Las entregas antiguas que todavía tengan `fileUrl` de Firebase siguen mostrando ese enlace hasta que se reemplacen o se eliminen.

Al actualizar una entrega se reemplaza su documento completo en Firestore, conservando la fecha de creación y omitiendo los campos del archivo anterior que ya no correspondan.

### Promedios por curso

El profesor puede consultar los promedios desde **Administración → Gestionar Promedios**. Se incluyen tareas y pruebas calificadas del curso con igual ponderación; las entregas pendientes no se incluyen. Cada porcentaje se convierte linealmente a la escala de 1,0 a 7,0 (`1 + 6 × porcentaje / 100`), y el promedio se muestra con un decimal. Las pruebas deben revisarse primero para que su calificación quede disponible.

El detalle muestra las evaluaciones y sus porcentajes. **Enviar PDF** genera el informe con el logo en el dispositivo: si permite compartir archivos, se puede elegir una aplicación de correo; en caso contrario se descarga y abre el correo para adjuntarlo manualmente. El informe no se envía automáticamente.

En **Miembros y alumnos**, cada estudiante ve los nombres y fotos de sus compañeros, pero solo sus propios cursos y promedios. El listado se obtiene mediante la función Firebase `classroomAccess`, que exige un token válido, sin publicar perfiles completos. Si hay varios cursos, se muestra un promedio por curso; los pagos históricos no registrados aparecen como no confirmados.

En **Gestión de alumnos**, el profesor puede editar nombre, contacto y foto de los alumnos. El administrador también puede editar el correo de acceso, el rol y la suspensión mediante **Editar acceso**. Los roles son Alumno, Profesor (gestión académica y perfiles de alumnos) y Administrador (además, pagos y roles). La modificación del acceso requiere que el administrador haya iniciado sesión durante los últimos cinco minutos. Cambiar el correo elimina la verificación anterior. Si la actualización de Authentication y Firestore queda incompleta, vuelve a abrir la cuenta, comprueba los datos y vuelve a guardarlos.

### Configurar directorio y gestión de cuentas

Antes de habilitar estas funciones, configura y despliega en conjunto las reglas, `assignment-files` y `classroomAccess`. Mientras `classroomAccess` no esté configurada, el directorio y **Editar acceso** mostrarán un error; la edición del perfil sigue disponible. Cloud Functions requiere el plan Blaze y puede generar costos de compilación, almacenamiento y uso.

1. Crea la cuenta de servicio `classroom-access@aula-virtual-idecav.iam.gserviceaccount.com` en Google Cloud, sin crear claves. Concédele un rol personalizado con `datastore.entities.get`, `datastore.entities.list`, `datastore.entities.update`, `firebaseauth.users.get` y `firebaseauth.users.update`. La identidad de despliegue necesita permiso para usar esa cuenta de servicio. Firestore autoriza esta identidad mediante IAM, no mediante las reglas de cliente.
2. Instala Node.js 22 y Firebase CLI, inicia sesión y ejecuta `npm ci --prefix functions` seguido de `firebase deploy --only functions:classroomAccess --project aula-virtual-idecav`. La función usa la identidad administrada de esa cuenta y no necesita claves privadas.
3. Despliega `supabase functions deploy assignment-files` y publica las reglas de Firestore indicadas más abajo. Publica el frontend cuando ambos servicios estén listos. Prueba primero con cuentas de prueba de cada rol y verifica que el profesor no pueda gestionar pagos ni modificar roles.

La función valida el token de Firebase, el estado de la cuenta y el rol en cada solicitud. Las operaciones sensibles requieren una sesión reciente. La suspensión se refleja tanto en Authentication como en Firestore para bloquear también las solicitudes con tokens existentes; tras reactivar, el usuario debe iniciar sesión nuevamente. Las dos actualizaciones no son atómicas, por lo que un fallo intermedio se informa expresamente.

Las pruebas aisladas del servicio se ejecutan con Node.js 24: `node --test tests/classroom-access.test.cjs`. Usan datos simulados y no sustituyen las pruebas de reglas con el emulador ni una prueba de integración en Firebase y Supabase.

Para comprobar las reglas, inicia el emulador de Firestore para el proyecto de prueba `demo-idecav-security` y ejecuta `node --test tests/firestore-rules.test.cjs`. La prueba usa el puerto local 8187 por defecto; si el emulador usa otro, establece `FIRESTORE_TEST_PORT`. Esta prueba escribe datos ficticios en el emulador, nunca en el proyecto real.

### Reglas de Firestore

Las reglas completas están versionadas en `firestore.rules` y se configuran para despliegue mediante `firebase.json`. Los usuarios autenticados pueden leer actividades; el profesor y el administrador pueden gestionarlas y revisar entregas. Cada alumno puede leer y enviar únicamente su propia entrega. Solo el administrador gestiona pagos y roles; ninguno de ellos puede modificarse desde el perfil propio.

Para publicar cambios de reglas desde una terminal autenticada con Firebase CLI, ejecuta `firebase deploy --only firestore:rules --project aula-virtual-idecav`.

### Configuración de Supabase

`js/supabase-config.js` contiene la URL del proyecto y su clave pública `publishable`. Es información cliente, no una clave secreta. Nunca pongas una clave `secret`/`service_role` en el sitio.

Enlaza el directorio `supabase/` con el proyecto `lremoyqiruuucyauvhpz` y despliega las funciones:

```powershell
supabase login
supabase link --project-ref lremoyqiruuucyauvhpz
supabase functions deploy assignment-files
supabase functions deploy cleanup-assignment-files
```

La función `assignment-files` valida los tokens de Firebase directamente y consulta Firestore con el token del usuario; por eso `verify_jwt` está desactivado en el gateway de Supabase y la validación interna es obligatoria. Las funciones usan la clave privilegiada solo en el entorno servidor de Supabase.

Para activar la limpieza automática:

1. Crea un secreto aleatorio en **Edge Functions → Secrets**, con el nombre `ASSIGNMENT_CLEANUP_SECRET`.
2. Guarda el mismo valor en **Database → Vault → Secrets**, con el nombre `assignment_cleanup_secret`. No lo guardes en Git ni en el sitio web.
3. En **SQL Editor**, ejecuta `supabase/sql/schedule-assignment-cleanup.sql`.

El job se ejecuta diariamente a las 07:00 UTC. El despliegue inicial y la programación están configurados, pero la integración aún no está lista para producción: publica las reglas versionadas en `firestore.rules` y prueba el flujo completo como alumno y profesor. La aplicación ha mostrado `Missing or insufficient permissions` al consultar actividades, así que verifica el acceso al calendario y a las entregas antes de habilitarlos. Si Storage o Firestore rechazan una operación, la aplicación muestra el error; no debe habilitarse acceso público al bucket para evitarlo.

`js/firebase-config.js` contiene configuración cliente de Firebase, visible para los usuarios de la aplicación. No pongas contraseñas ni claves privadas en ese archivo. Limita la API key a las APIs y sitios que utiliza el proyecto desde Google Cloud Console.
