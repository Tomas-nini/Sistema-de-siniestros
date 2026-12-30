# Siniestros NINI: app de conductores

El conductor abre un link en el celular, carga los datos y fotos de un choque, y todo queda en una carpeta de Google Drive.

| Carpeta | Qué es |
|---|---|
| `docs/` | La página que abre el conductor. HTML, CSS y JavaScript, sin instalar nada |
| `apps-script/Code.gs` | El servidor, en Google Apps Script |
| `pruebas/` | Recorrido automático en un celular simulado, con Drive de mentira |

## Recorrido del conductor
1. DNI y patente. Se controlan en la planilla Maestro; la página solo recibe el nombre de pila y la inicial. Si el DNI no figura, escribe apellido y nombre y sigue igual.
2. Cuándo y dónde: fecha, hora, calle y localidad.
3. El otro conductor: teléfono, registro, cédula y póliza. Todo es obligatorio, salvo que marque que no hubo otro vehículo.
4. Fotos del choque, de 1 a 12.
5. Relato, repaso y envío. Al final puede llamar a Tomas V.

Las fotos se suben mientras el conductor sigue completando. Si se corta la señal o se cierra la página, la carga se retoma durante 48 horas.

## Qué queda en Drive
Una carpeta `PATENTE DD.MM.YY Apellido`, por ejemplo `AH980HK 21.12.26 Perez`, con:
- `2RD.jpg`, `2RT.jpg`: registro del tercero, frente y dorso. `2CD.jpg`, `2CT.jpg`: cédula. `2PZ.jpg`: póliza.
- `Siniestro 01.jpg` en adelante.
- `Datos del siniestro.txt`: para leer.
- `Datos del siniestro.json`: lo lee el panel. No cambiar los nombres de sus campos sin avisar allá.

Mientras se carga, la carpeta está en `Siniestros - Borradores`. Pasa a la carpeta de siniestros recién cuando está completa.

## Publicar cambios
- **Servidor:** pegar `Code.gs` en el proyecto de Apps Script, ejecutar `probarConexiones` si cambiaron los permisos, y después Implementar > Administrar implementaciones > lápiz > Nueva versión.
- **Página:** subir a `main`. Se publica con GitHub Pages desde `docs/`. Si cambia un archivo, subir el número de `?v=` en `index.html`.
- El link del servidor, el teléfono de contacto y el máximo de fotos están en `docs/config.js`.

## Probar
```
node pruebas/servidor.js     # abre la app en http://localhost:8123 sin tocar Drive
node pruebas/recorrido.js    # recorrido completo, necesita Playwright
```
