export function installSiteUpdateNotice(currentAppUrl) {
  if (!["http:", "https:"].includes(location.protocol)) return;

  const appUrl = new URL(currentAppUrl, location.href);
  const stylesheet = document.querySelector('link[rel="stylesheet"][href]');
  if (!stylesheet) {
    console.warn("No se pudo comprobar la versión del aula: falta la hoja de estilos.");
    return;
  }
  const styleUrl = new URL(stylesheet.getAttribute("href"), location.href);
  let checking = false;
  let checkAgain = false;
  let notice = null;

  async function checkForUpdates() {
    if (notice || document.hidden) return;
    if (checking) {
      checkAgain = true;
      return;
    }
    checking = true;
    try {
      const response = await fetch(location.href, { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const page = new DOMParser().parseFromString(await response.text(), "text/html");
      const findAsset = (selector, attribute, current) => {
        const element = [...page.querySelectorAll(selector)].find(item =>
          new URL(item.getAttribute(attribute), location.href).pathname === current.pathname);
        if (!element) throw new Error(`No se encontró ${current.pathname} en la página publicada.`);
        return new URL(element.getAttribute(attribute), location.href).href;
      };
      const publishedApp = findAsset('script[type="module"][src]', "src", appUrl);
      const publishedStyle = findAsset('link[rel="stylesheet"][href]', "href", styleUrl);
      if (publishedApp === appUrl.href && publishedStyle === styleUrl.href) return;

      notice = document.createElement("div");
      notice.className = "site-update-notice";
      notice.setAttribute("role", "status");
      notice.innerHTML = `<span>Hay una nueva versión del aula disponible.</span><button type="button">Actualizar</button><button type="button" aria-label="Avisar más tarde">×</button>`;
      notice.querySelector("button").addEventListener("click", () => {
        const url = new URL(location.href);
        url.searchParams.set("_update", Date.now().toString());
        location.assign(url.href);
      });
      notice.querySelector('[aria-label="Avisar más tarde"]').addEventListener("click", () => {
        notice.remove();
        notice = null;
      });
      document.body.append(notice);
    } catch (error) {
      console.warn("No se pudo comprobar si hay una actualización del aula.", error);
    } finally {
      checking = false;
      if (checkAgain) {
        checkAgain = false;
        checkForUpdates();
      }
    }
  }

  document.addEventListener("visibilitychange", checkForUpdates);
  checkForUpdates();
}
