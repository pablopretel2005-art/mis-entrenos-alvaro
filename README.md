# Mis entrenos

App para el iPhone de Álvaro: running, natación y gimnasio, con nota de cada entreno según sus objetivos.

- **La web** (esta carpeta): se publica con GitHub Pages en `https://pablopretel2005-art.github.io/mis-entrenos-alvaro/`. En el iPhone se abre en Safari y se añade a la pantalla de inicio (Compartir → Añadir a pantalla de inicio).
- **El servidor** (`worker/`): un Worker de Cloudflare que guarda los datos en Cloudflare KV y cada hora trae del Garmin las carreras y nadadas.

## Archivos

| Archivo | Para qué sirve |
|---|---|
| `index.html` | Toda la app: pantallas, estilos y lógica |
| `config.js` | Dirección del servidor de Cloudflare (si está vacía, la app guarda solo en el móvil) |
| `manifest.webmanifest`, `sw.js`, `iconos/` | Para que se instale como app en el iPhone y abra sin cobertura |
| `worker/src/index.js` | Servidor: guarda datos y trae lo del Garmin |
| `worker/wrangler.toml` | Ajustes del servidor: nombre, hora de sincronizar, espacio de datos |

## Secretos (solo en el panel de Cloudflare, nunca aquí)

- `APP_CODE`: el código de acceso que Álvaro escribe una vez en la app.
- `GARMIN_KEY`: la clave personal de la API de Garmin Connect (caduca como mucho al año).
