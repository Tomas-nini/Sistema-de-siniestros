/**
 * SINIESTROS NINI: backend de la app de conductores (Google Apps Script).
 *
 * Recorrido de una carga:
 *   ingresar  controla el DNI y la patente en la planilla Maestro
 *   borrador  crea una carpeta provisoria en "Siniestros - Borradores"
 *   foto      guarda una foto en esa carpeta (se llama una vez por foto)
 *   enviar    controla que estén todas las fotos, escribe el .txt y el .json,
 *             le pone el nombre final y la mueve a la carpeta de siniestros
 *
 * La carpeta se mueve recién cuando está completa: el panel nunca ve una a medias.
 * Después de cambiar este archivo: Implementar > Administrar implementaciones >
 * lápiz > Nueva versión. Así se conserva la misma URL.
 */

const CONFIG = {
  // Carpeta de Drive donde quedan los siniestros terminados
  CARPETA_SINIESTROS_ID: '1mO8QWatb3Pj_2OLNK65ihNWyWAwY_MgR',
  // Se crea sola en "Mi unidad". Guarda las cargas empezadas y no enviadas.
  CARPETA_BORRADORES: 'Siniestros - Borradores',
  // Planilla Maestro - Flota y Dotacion (solo lectura)
  MAESTRO_ID: '1-7_oVBWSjl-7opbcGPUUhook96CA1rXx7Qpl8Bm3s1g',
  HOJA_CONDUCTORES: 'Conductores y Acompañantes',
  HOJA_FLOTA: 'Fichas Pólizas',
  ZONA: 'America/Argentina/Buenos_Aires',
  MAX_FOTO_BYTES: 10 * 1024 * 1024,
};

const PATENTE_REGEX = /^([A-Z]{2}\d{3}[A-Z]{2}|[A-Z]{3}\d{3})$/;
const FOTO_REGEX = /^(2RD|2RT|2CD|2CT|2PZ|Siniestro \d{2})\.jpg$/;
// Obligatorias cuando hubo otro vehículo
const FOTOS_TERCERO = {
  '2RD.jpg': 'frente del registro',
  '2RT.jpg': 'dorso del registro',
  '2CD.jpg': 'frente de la cédula',
  '2CT.jpg': 'dorso de la cédula',
  '2PZ.jpg': 'póliza del tercero',
};
const MAX_DNI_ERRADOS = 30; // cada 10 minutos, entre todos
const ARCHIVO_TXT = 'Datos del siniestro.txt';
const ARCHIVO_JSON = 'Datos del siniestro.json';

/** Ejecutar una vez desde el editor: pide los permisos y revisa las conexiones. */
function probarConexiones() {
  const destino = DriveApp.getFolderById(CONFIG.CARPETA_SINIESTROS_ID);
  Logger.log('Carpeta de siniestros: ' + destino.getName());
  Logger.log('Carpeta de borradores: ' + carpetaBorradores_().getName());
  const padron = leerPadron_();
  Logger.log('Conductores: ' + Object.keys(padron.conductores).length);
  Logger.log('Patentes: ' + padron.patentes.length);
}

/** La app lo llama al abrirse, para que el ingreso responda rápido. */
function doGet() {
  try {
    padron_(false);
  } catch (err) {
    console.error('No se pudo leer el Maestro: ' + err.message);
  }
  return json_({ ok: true, servicio: 'Siniestros NINI', version: 3 });
}

function doPost(e) {
  try {
    const p = JSON.parse(e.postData.contents);
    switch (p.accion) {
      case 'ingresar': return json_(ingresar_(p));
      case 'borrador': return json_(borrador_(p));
      case 'foto': return json_(foto_(p));
      case 'enviar': return json_(enviar_(p));
      default: return json_({ ok: false, error: 'Acción no reconocida.' });
    }
  } catch (err) {
    console.error(err.stack || err.message);
    return json_({ ok: false, codigo: err.codigo || '', error: err.message });
  }
}

/* ===== Acciones ===== */

function ingresar_(p) {
  const dni = dni_(p.dni);
  const patente = patente_(p.patente);
  // Cualquiera con el link llega hasta acá: nunca se devuelve el apellido ni otro dato,
  // y tras muchos DNI errados se deja de confirmar (el conductor escribe su nombre y sigue).
  const cache = CacheService.getScriptCache();
  const errados = Number(cache.get('errados')) || 0;
  if (errados >= MAX_DNI_ERRADOS) return { ok: true, enPadron: false, saludo: '', patenteEnFlota: true };

  const r = buscar_(dni, patente);
  if (!r.conductor || !r.patenteEnFlota) cache.put('errados', String(errados + 1), 600);
  const confirmado = r.conductor && r.patenteEnFlota;
  return {
    ok: true,
    enPadron: Boolean(r.conductor),
    saludo: confirmado ? r.conductor.nombre.split(' ')[0] + ' ' + r.conductor.apellido.charAt(0) + '.' : '',
    patenteEnFlota: r.patenteEnFlota,
  };
}

function borrador_(p) {
  const patente = patente_(p.patente);
  const c = buscar_(dni_(p.dni), patente).conductor;
  const quien = nombreArchivo_(c ? c.apellido : p.apellido) || dni_(p.dni);
  const nombre = 'Borrador ' + fecha_(new Date(), 'dd.MM.yy HH.mm') + ' ' + patente + ' ' + quien;
  return { ok: true, carpetaId: carpetaBorradores_().createFolder(nombre).getId() };
}

function foto_(p) {
  const nombre = String(p.nombre || '');
  if (!FOTO_REGEX.test(nombre)) throw new Error('Nombre de foto no permitido.');
  const carpeta = carpetaDeCarga_(p.carpetaId);
  if (carpeta.enviada) throw new Error('Este siniestro ya fue enviado.');

  const bytes = Utilities.base64Decode(String(p.base64 || ''));
  if (!bytes.length) throw new Error('La foto llegó vacía.');
  if (bytes.length > CONFIG.MAX_FOTO_BYTES) throw new Error('La foto es demasiado pesada.');
  // JPEG: los primeros bytes son FF D8 (con signo en Apps Script)
  if ((bytes[0] & 255) !== 0xff || (bytes[1] & 255) !== 0xd8) throw new Error('El archivo no es una foto.');

  const anteriores = carpeta.folder.getFilesByName(nombre);
  while (anteriores.hasNext()) anteriores.next().setTrashed(true);
  carpeta.folder.createFile(Utilities.newBlob(bytes, 'image/jpeg', nombre));
  return { ok: true, nombre: nombre };
}

function enviar_(p) {
  const d = datosDelSiniestro_(p);
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    const carpeta = carpetaDeCarga_(p.carpetaId);
    // Si el celular no recibió la respuesta y reintenta, no se carga dos veces
    if (carpeta.enviada) return { ok: true };

    const faltan = ordenarFotos_(carpeta.folder, d.fotos);
    if (faltan.length) {
      return { ok: false, codigo: 'FALTAN_FOTOS', faltan: faltan, error: 'Faltan subir fotos.' };
    }

    const destino = DriveApp.getFolderById(CONFIG.CARPETA_SINIESTROS_ID);
    const nombre = nombreLibre_(destino, nombreCarpeta_(d));
    carpeta.folder.createFile(ARCHIVO_TXT, textoDelSiniestro_(d), 'text/plain');
    carpeta.folder.createFile(ARCHIVO_JSON, JSON.stringify(d, null, 2), 'application/json');
    carpeta.folder.setName(nombre);
    carpeta.folder.moveTo(destino);
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

/* ===== Datos ===== */

function datosDelSiniestro_(p) {
  const dni = dni_(p.dni);
  const patente = patente_(p.patente);
  const r = buscar_(dni, patente);
  const nombre = r.conductor ? r.conductor.nombre : texto_(p.nombre, 60);
  const apellido = r.conductor ? r.conductor.apellido : texto_(p.apellido, 60);
  if (!nombreArchivo_(apellido)) throw new Error('Falta el apellido del conductor.');

  const fecha = String(p.fecha || '');
  const hora = String(p.hora || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || !/^\d{2}:\d{2}$/.test(hora)) {
    throw new Error('Falta la fecha o la hora del siniestro.');
  }
  const calle = texto_(p.calle, 150);
  const localidad = texto_(p.localidad, 100);
  const relato = texto_(p.relato, 3000);
  if (!calle || !localidad) throw new Error('Falta la calle o la localidad.');
  if (!relato) throw new Error('Falta contar qué pasó.');

  const fotos = (Array.isArray(p.fotos) ? p.fotos : []).filter(function (n) {
    return FOTO_REGEX.test(n);
  });
  if (!fotos.some(function (n) { return n.indexOf('Siniestro') === 0; })) {
    throw new Error('Falta al menos una foto del choque.');
  }
  const huboTercero = p.huboTercero !== false;
  const telefono = String(p.telefonoTercero || '').replace(/[^\d+ ()-]/g, '').trim().slice(0, 30);
  if (huboTercero) {
    const faltan = Object.keys(FOTOS_TERCERO).filter(function (n) { return fotos.indexOf(n) < 0; })
      .map(function (n) { return FOTOS_TERCERO[n]; });
    if (telefono.replace(/\D/g, '').length < 8) faltan.unshift('teléfono');
    // Le puede pasar a quien tenía abierta la versión anterior de la página
    if (faltan.length) {
      throw new Error('Falta del otro conductor: ' + faltan.join(', ') + '. Si no ves dónde cargarlo, cerrá la página y volvé a abrirla: no perdés nada.');
    }
  }

  // El panel lee estas claves: si se renombra una, hay que avisarle a ese módulo
  return {
    ticketId: 'SIN-' + fecha.replace(/-/g, '') + '-' + Utilities.getUuid().slice(0, 5).toUpperCase(),
    cargado: fecha_(new Date(), "yyyy-MM-dd'T'HH:mm:ssXXX"),
    fecha: fecha,
    hora: hora,
    patente: patente,
    patenteEnFlota: r.patenteEnFlota,
    conductor: (nombre + ' ' + apellido).trim(),
    apellido: apellido,
    dni: dni,
    conductorEnPadron: Boolean(r.conductor),
    calle: calle,
    localidad: localidad,
    huboTercero: huboTercero,
    telefonoTercero: huboTercero ? telefono : '',
    faltantes: (Array.isArray(p.faltantes) ? p.faltantes : []).slice(0, 10).map(function (f) {
      return texto_(f, 60);
    }),
    relato: relato,
    fotos: fotos,
  };
}

function textoDelSiniestro_(d) {
  const lineas = [
    'SINIESTRO ' + nombreCarpeta_(d),
    '',
    'Cargado el: ' + fecha_(new Date(d.cargado), "dd/MM/yyyy 'a las' HH:mm"),
    'Ocurrió el: ' + d.fecha.split('-').reverse().join('/') + ' a las ' + d.hora,
    'Calle: ' + d.calle,
    'Localidad: ' + d.localidad,
    '',
    'Conductor: ' + d.conductor + ' (DNI ' + d.dni + ')' + (d.conductorEnPadron ? '' : ' - OJO: el DNI no figura en el Maestro'),
    'Patente: ' + d.patente + (d.patenteEnFlota ? '' : ' - OJO: no figura en el Maestro'),
    'Teléfono del tercero: ' + (d.huboTercero ? d.telefonoTercero || 'No se consiguió' : 'No hubo tercero'),
  ];
  if (d.faltantes.length) lineas.push('No se pudo conseguir: ' + d.faltantes.join(', '));
  lineas.push('', 'QUÉ PASÓ', d.relato, '', 'Referencia: ' + d.ticketId);
  return lineas.join('\r\n');
}

/** "AH980HI 21.12.26 Parra": el formato que lee el panel. */
function nombreCarpeta_(d) {
  const f = d.fecha.split('-');
  return d.patente + ' ' + f[2] + '.' + f[1] + '.' + f[0].slice(2) + ' ' + nombreArchivo_(d.apellido);
}

/* ===== Planilla Maestro ===== */

function buscar_(dni, patente) {
  let padron = { conductores: {}, patentes: [] };
  try {
    padron = padron_(false);
    // Puede ser un alta reciente: se vuelve a leer la planilla antes de decir que no está
    if (!padron.conductores[dni] || padron.patentes.indexOf(patente) < 0) padron = padron_(true);
  } catch (err) {
    // Sin Maestro igual se puede cargar: el conductor escribe su nombre
    console.error('No se pudo leer el Maestro: ' + err.message);
  }
  const c = padron.conductores[dni];
  return {
    conductor: c ? { nombre: c[0], apellido: c[1] } : null,
    patenteEnFlota: padron.patentes.indexOf(patente) >= 0,
  };
}

function padron_(releer) {
  const cache = CacheService.getScriptCache();
  const guardado = cache.get('padron');
  // Como mucho una relectura por minuto
  if (guardado && (!releer || cache.get('padron_reciente'))) return JSON.parse(guardado);
  const padron = leerPadron_();
  cache.put('padron', JSON.stringify(padron), 21600);
  cache.put('padron_reciente', '1', 60);
  return padron;
}

function leerPadron_() {
  const ss = SpreadsheetApp.openById(CONFIG.MAESTRO_ID);
  const filas = ss.getSheetByName(CONFIG.HOJA_CONDUCTORES).getDataRange().getDisplayValues();
  const titulos = filas[1].map(function (t) { return t.trim().toLowerCase(); });
  const iApellido = titulos.indexOf('apellido');
  const iNombre = titulos.indexOf('nombre');
  const iDni = titulos.indexOf('dni');
  if (iApellido < 0 || iNombre < 0 || iDni < 0) throw new Error('Cambiaron las columnas de conductores.');

  const conductores = {};
  filas.slice(2).forEach(function (f) {
    const dni = f[iDni].replace(/\D/g, '');
    if (dni) conductores[dni] = [f[iNombre].trim(), f[iApellido].trim()];
  });

  const flota = ss.getSheetByName(CONFIG.HOJA_FLOTA);
  const patentes = flota.getRange(1, 1, flota.getLastRow(), 1).getDisplayValues()
    .map(function (f) { return f[0].toUpperCase().replace(/[^A-Z0-9]/g, ''); })
    .filter(function (x) { return PATENTE_REGEX.test(x); });
  return { conductores: conductores, patentes: patentes };
}

/* ===== Drive ===== */

function carpetaBorradores_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('BORRADORES_ID');
  if (id) {
    try {
      const f = DriveApp.getFolderById(id);
      if (!f.isTrashed()) return f;
    } catch (err) {
      console.error('No se encontró la carpeta de borradores, se crea otra.');
    }
  }
  const nueva = DriveApp.createFolder(CONFIG.CARPETA_BORRADORES);
  props.setProperty('BORRADORES_ID', nueva.getId());
  return nueva;
}

/** Solo acepta carpetas de Borradores, o ya enviadas (para los reintentos). */
function carpetaDeCarga_(id) {
  let folder = null;
  let madre = '';
  try {
    folder = DriveApp.getFolderById(String(id || ''));
    const padres = folder.getParents();
    madre = padres.hasNext() ? padres.next().getId() : '';
  } catch (err) {
    folder = null;
  }
  const enviada = madre === CONFIG.CARPETA_SINIESTROS_ID;
  if (!folder || folder.isTrashed() || (!enviada && madre !== carpetaBorradores_().getId())) {
    const error = new Error('No se encontró la carga. Hay que volver a subir las fotos.');
    error.codigo = 'SIN_BORRADOR';
    throw error;
  }
  return { folder: folder, enviada: enviada };
}

/** Deja solo las fotos declaradas, una de cada una. Devuelve las que faltan. */
function ordenarFotos_(folder, fotos) {
  const vistas = {};
  const archivos = folder.getFiles();
  while (archivos.hasNext()) {
    const a = archivos.next();
    const n = a.getName();
    if (fotos.indexOf(n) < 0) {
      a.setTrashed(true);
    } else if (!vistas[n]) {
      vistas[n] = a;
    } else if (a.getDateCreated() > vistas[n].getDateCreated()) {
      vistas[n].setTrashed(true);
      vistas[n] = a;
    } else {
      a.setTrashed(true);
    }
  }
  return fotos.filter(function (n) { return !vistas[n]; });
}

function nombreLibre_(destino, base) {
  let nombre = base;
  for (let i = 2; destino.getFoldersByName(nombre).hasNext(); i += 1) nombre = base + ' (' + i + ')';
  return nombre;
}

/* ===== Utilidades ===== */

function dni_(v) {
  const dni = String(v || '').replace(/\D/g, '');
  if (!/^\d{7,8}$/.test(dni)) throw new Error('El DNI tiene que tener 7 u 8 números.');
  return dni;
}

function patente_(v) {
  const patente = String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!PATENTE_REGEX.test(patente)) throw new Error('Revisá la patente. Ejemplo: AH980HK.');
  return patente;
}

/** Saca los signos iniciales que una planilla tomaría como fórmula. */
function texto_(v, max) {
  return String(v || '').replace(/\r/g, '').trim().replace(/^[=+@\-\s]+/, '').slice(0, max);
}

function nombreArchivo_(v) {
  return texto_(v, 60).replace(/[\/\\:*?"<>|,;]/g, ' ').replace(/\s+/g, ' ').trim();
}

function fecha_(d, formato) {
  return Utilities.formatDate(d, CONFIG.ZONA, formato);
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
