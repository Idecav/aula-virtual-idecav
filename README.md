# Aula Virtual IDECAV

Aplicación web estática de IDE CAV. La autenticación, los cursos, las evaluaciones y los archivos siguen usando el proyecto Firebase existente; GitHub Pages solo publica los archivos de la interfaz.

## Publicar en GitHub Pages

El flujo de GitHub Actions de `.github/workflows/pages.yml` publica el contenido de la rama `main` automáticamente. En el repositorio, ve a **Settings → Pages** y selecciona **GitHub Actions** como origen si GitHub todavía no lo ha seleccionado. Cada actualización en `main` iniciará un nuevo despliegue.

Después de publicar, en Firebase Console agrega el dominio de GitHub Pages (por ejemplo, `idecav.github.io`) a **Authentication → Settings → Authorized domains**. El sitio anterior en Firebase Hosting puede mantenerse activo.

`js/firebase-config.js` contiene configuración cliente de Firebase, visible para los usuarios de la aplicación. No pongas contraseñas ni claves privadas en ese archivo. Limita la API key a las APIs y sitios que utiliza el proyecto desde Google Cloud Console.
