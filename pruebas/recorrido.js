// Recorre la app en un celular simulado. Requiere Playwright: node pruebas/recorrido.js
const assert = require('assert');
const { chromium, devices } = require('playwright');
const { crear, servir } = require('./servidor');

const CAPTURAS = process.env.CAPTURAS; // carpeta opcional para guardar pantallas

(async () => {
  const gas = crear();
  let cortar = () => null;
  const s = await servir(gas, 8123, (p) => cortar(p));
  const nav = await chromium.launch({ executablePath: process.env.CHROME || undefined });
  const ctx = await nav.newContext({ ...devices['Galaxy S9+'], locale: 'es-AR', timezoneId: 'America/Argentina/Buenos_Aires' });
  const p = await ctx.newPage();
  const errores = [];
  p.on('pageerror', (e) => errores.push(e.message));
  const captura = async (n) => { if (CAPTURAS) await p.screenshot({ path: `${CAPTURAS}/${n}.png`, fullPage: true }); };
  const boton = (t) => p.getByRole('button', { name: t }).and(p.locator(':visible')).click();
  const error = () => p.locator('.error:visible').textContent();

  // Una foto grande de verdad, para medir la compresión
  await p.goto('http://localhost:8123/');
  const foto = Buffer.from(await p.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 4000; c.height = 3000;
    const x = c.getContext('2d');
    for (let i = 0; i < 4000; i += 1) { x.fillStyle = `hsl(${i % 360} 60% ${30 + (i % 50)}%)`; x.fillRect((i * 97) % 4000, (i * 61) % 3000, 260, 180); }
    return c.toDataURL('image/jpeg', 0.95).split(',')[1];
  }), 'base64');
  const archivo = { name: 'IMG_1.jpg', mimeType: 'image/jpeg', buffer: foto };
  const cargar = async (donde, archivos = archivo, entrada = '#galeria') => { await donde.click(); await p.locator(`[data-origen=${entrada.slice(1)}]`).evaluate(() => {}); 
    const [ch] = await Promise.all([p.waitForEvent('filechooser'), p.locator(`[data-origen=${entrada.slice(1)}]`).click()]);
    await ch.setFiles(archivos); };

  // Ingreso
  await captura('0-ingreso');
  await p.fill('#dni', '123'); await boton('Empezar');
  assert.match(await error(), /Revisá el DNI/);
  await p.fill('#dni', '30.111.222'); await p.fill('#patente', 'zz999zz'); await boton('Empezar');
  await p.waitForFunction(() => /No encontramos la patente/.test(document.querySelector('#p0 .error').textContent));
  await p.fill('#patente', 'ah 980 hk'); await boton('Empezar');
  await p.waitForSelector('#p1:visible');
  assert.match(await p.textContent('#quien'), /^Juan P\. · AH980HK/);

  // Cuándo y dónde
  await boton('Siguiente'); assert.match(await error(), /cuándo/);
  await p.getByText('Recién').click();
  await p.fill('#calle', 'Av. Mitre 1200'); await p.fill('#localidad', 'Avellaneda');
  await captura('1-lugar');
  await boton('Siguiente');

  // El otro conductor: falla una subida y se reintenta sola
  let fallas = 0;
  cortar = (q) => (q.accion === 'foto' && fallas++ < 1 ? 'cortar' : null);
  await p.fill('#telefono', '11 2345 6789');
  await cargar(p.locator('[data-foto="2RD.jpg"]'), archivo, '#camara');
  await p.waitForSelector('[data-foto="2RD.jpg"].lista');
  await cargar(p.locator('[data-foto="2RT.jpg"]'));
  await p.waitForSelector('[data-foto="2RT.jpg"].lista');
  await captura('2-tercero');
  await boton('Siguiente');
  await p.waitForSelector('#falta[open]');
  await captura('2-falta');
  // Sin todos los datos no se puede seguir
  assert.deepEqual(await p.locator('#faltaLista li').allTextContents(), ['Frente de la cédula', 'Dorso de la cédula', 'Póliza del tercero']);
  assert.equal(await p.locator('#falta button').count(), 1);
  await boton('Cargar lo que falta');
  assert(await p.locator('#p2').isVisible());
  for (const n of ['2CD', '2CT', '2PZ']) {
    await cargar(p.locator(`[data-foto="${n}.jpg"]`));
    await p.waitForSelector(`[data-foto="${n}.jpg"].lista`);
  }
  await p.fill('#telefono', '11 23'); await boton('Siguiente');
  assert.deepEqual(await p.locator('#faltaLista li').allTextContents(), ['Teléfono completo']);
  await boton('Cargar lo que falta');
  await p.fill('#telefono', '11 2345 6789');
  await boton('Siguiente');
  await p.waitForSelector('#p3:visible');
  await boton('Siguiente'); assert.match(await error(), /al menos una foto/);

  // Fotos del choque: tres, se quita una
  await cargar(p.locator('#agregar'), [archivo, archivo, archivo]);
  await p.waitForFunction(() => document.querySelectorAll('.quitar').length === 3);
  await p.locator('.quitar').nth(1).click();
  await captura('3-choque');

  // Se cierra la página y se retoma donde estaba, con las fotos
  await p.waitForTimeout(400);
  await p.reload();
  await p.waitForSelector('#p3:visible');
  assert.equal(await p.locator('.quitar').count(), 2);
  assert(await p.locator('#retomada').isVisible());
  await p.goBack(); await p.waitForSelector('#p2:visible');
  assert.equal(await p.locator('.foto.lista[data-foto]').count(), 5);
  await boton('Siguiente');
  await boton('Siguiente');

  // Si al final borra un dato y vuelve con "adelante", tampoco se envía
  await p.fill('#relato', 'Estaba descargando y me chocaron.');
  await p.locator('#resumen button').nth(1).click();
  await p.fill('#telefono', ''); await p.goBack(); await p.waitForSelector('#p4:visible');
  await boton('Enviar siniestro'); assert.match(await error(), /Falta del otro conductor: teléfono/);
  await p.locator('#resumen button').nth(1).click();
  await p.fill('#telefono', '11 2345 6789'); await p.goBack(); await p.waitForSelector('#p4:visible');

  // Envío: la respuesta se pierde y el reintento no duplica
  await p.fill('#relato', '=Estaba descargando y me chocaron <b>la plataforma</b> al salir.');
  await captura('4-relato');
  let perdidas = 0;
  cortar = (q) => (q.accion === 'enviar' && perdidas++ < 1 ? 'cortar-respuesta' : null);
  await boton('Enviar siniestro');
  await p.waitForSelector('#p5:visible', { timeout: 20000 });
  await captura('5-listo');
  assert.equal(gas.enviadas().length, 1);
  const c = gas.enviadas()[0];
  assert.match(c.nombre, /^AH980HK \d\d\.\d\d\.\d\d Prueba Demo$/);
  assert.deepEqual(c.vivos().map((a) => a.nombre).sort(), ['2CD.jpg', '2CT.jpg', '2PZ.jpg', '2RD.jpg', '2RT.jpg', 'Datos del siniestro.json', 'Datos del siniestro.txt', 'Siniestro 01.jpg', 'Siniestro 03.jpg']);
  const txt = c.vivos().find((a) => /txt/.test(a.nombre)).contenido;
  const json = JSON.parse(c.vivos().find((a) => /json/.test(a.nombre)).contenido);
  assert.equal(json.telefonoTercero, '11 2345 6789');
  assert.equal(json.calle, 'Av. Mitre 1200');
  assert(json.relato.startsWith('Estaba'));
  assert.match(await p.getAttribute('#whatsapp', 'href'), /^https:\/\/wa\.me\/5491169212005\?text=Hola/);
  assert.equal(await p.getAttribute('#llamar', 'href'), 'tel:+5491169212005');
  const kb = Math.round(c.vivos()[0].contenido.length / 1024);

  // Otro siniestro: sin señal al ingresar, sin tercero, y con el borrador borrado a mitad de camino
  await boton('Cargar otro siniestro');
  cortar = (q) => (q.accion === 'ingresar' ? 'cortar' : null);
  await p.fill('#dni', '20999888'); await p.fill('#patente', 'ABC123'); await boton('Empezar');
  await p.waitForSelector('#sinPadron:visible');
  await p.fill('#apellido', 'Nuñez'); await p.fill('#nombre', 'Ana'); await boton('Empezar');
  await p.waitForSelector('#p1:visible');
  await p.getByText('Hace un rato').click();
  await p.fill('#fecha', '2031-01-01'); await p.fill('#hora', '10:00');
  await p.fill('#calle', 'Ruta 2 km 40'); await p.fill('#localidad', 'La Plata'); await boton('Siguiente');
  assert.match(await error(), /todavía no pasó/);
  await p.fill('#fecha', '2026-01-05'); await boton('Siguiente');
  await p.getByText('No hubo otro vehículo').click(); await boton('Siguiente');
  await cargar(p.locator('#agregar')); await p.waitForSelector('.quitar'); await boton('Siguiente');
  await p.waitForFunction(() => /ya están subidas/.test(document.querySelector('#subida').textContent));
  [...gas.carpetas.values()].filter((x) => /^Borrador/.test(x.nombre)).forEach((x) => { x.borrada = true; });
  await p.fill('#relato', 'Rocé una columna al entrar al depósito.');
  await boton('Enviar siniestro'); await p.waitForSelector('#p5:visible', { timeout: 20000 });
  assert.equal(gas.enviadas()[1].nombre, 'ABC123 05.01.26 Nuñez');
  assert.match(gas.enviadas()[1].vivos().find((a) => /txt/.test(a.nombre)).contenido, /OJO: el DNI/);

  // El servidor no entrega datos personales, y deja de confirmar DNI si alguien prueba muchos
  const api = (d) => JSON.parse(gas.ctx.doPost({ postData: { contents: JSON.stringify(d) } }));
  const bien = { accion: 'ingresar', dni: '30111222', patente: 'AH980HK' };
  assert.deepEqual(api(bien), { ok: true, enPadron: true, saludo: 'Juan P.', patenteEnFlota: true });
  for (let i = 0; i < 30; i += 1) api({ ...bien, dni: String(20000000 + i) });
  assert.equal(api(bien).enPadron, false);
  assert(!/Prueba/.test(gas.ctx.doGet()));

  // El servidor tampoco acepta una carga incompleta
  const incompleta = { ...bien, accion: 'enviar', apellido: 'X', fecha: '2026-01-05', hora: '10:00', calle: 'A', localidad: 'B', relato: 'C', telefonoTercero: '1123456789', fotos: ['2RD.jpg', '2RT.jpg', '2CD.jpg', '2CT.jpg', 'Siniestro 01.jpg'] };
  assert.match(api(incompleta).error, /Falta del otro conductor: póliza del tercero/);
  assert.match(api({ ...incompleta, fotos: ['2RD.jpg'] }).error, /foto del choque/);

  assert.deepEqual(errores, []);
  console.log(txt); console.log(`\nTodo bien. Foto de ${Math.round(foto.length / 1024)} KB -> ${kb} KB`);
  await nav.close(); s.close();
})().catch((e) => { console.error(e); process.exit(1); });
