// Corre Code.gs con un Drive y una planilla de mentira en memoria, y sirve la app.
// Uso: node pruebas/servidor.js  ->  http://localhost:8123
const fs = require('fs');
const path = require('path');
const http = require('http');
const vm = require('vm');
const crypto = require('crypto');

const RAIZ = path.join(__dirname, '..');
const DESTINO = '1mO8QWatb3Pj_2OLNK65ihNWyWAwY_MgR';

function crear() {
  const carpetas = new Map();
  const iter = (lista) => { let i = 0; return { hasNext: () => i < lista.length, next: () => lista[i++] }; };
  let reloj = 0;
  function carpeta(nombre, madre, id = crypto.randomUUID()) {
    const c = {
      nombre, madre, id, archivos: [], borrada: false,
      getId: () => id, getName: () => c.nombre, setName: (n) => { c.nombre = n; },
      isTrashed: () => c.borrada, getParents: () => iter(c.madre ? [c.madre] : []),
      moveTo: (d) => { c.madre = d; }, createFolder: (n) => carpeta(n, c),
      getFoldersByName: (n) => iter([...carpetas.values()].filter((x) => x.madre === c && x.nombre === n)),
      vivos: () => c.archivos.filter((a) => !a.borrado),
      getFiles: () => iter(c.vivos()), getFilesByName: (n) => iter(c.vivos().filter((a) => a.nombre === n)),
      createFile: (a, contenido) => {
        const creado = reloj += 1;
        const f = {
          nombre: typeof a === 'string' ? a : a.nombre, contenido: typeof a === 'string' ? contenido : a.bytes,
          borrado: false, getName: () => f.nombre, setTrashed: (b) => { f.borrado = b; }, getDateCreated: () => creado,
        };
        c.archivos.push(f);
        return f;
      },
    };
    carpetas.set(id, c);
    return c;
  }
  const destino = carpeta('Siniestros Conductores', null, DESTINO);
  const hojas = {
    'Conductores y Acompañantes': [['ID'], ['Ubicación', '', 'Apellido', 'Nombre', 'DNI'], ['La Plata', 'Conductor', 'Prueba Demo', 'Juan', '30.111.222']],
    'Fichas Pólizas': [['DATOS'], ['Dominio'], ['AH980HK'], ['Fletes']],
  };
  const hoja = (f) => ({
    getDataRange: () => ({ getDisplayValues: () => f }), getLastRow: () => f.length,
    getRange: () => ({ getDisplayValues: () => f.map((x) => [x[0]]) }),
  });
  const cache = {}; const props = {};
  const ctx = vm.createContext({
    console: { error: () => {} }, Logger: console,
    DriveApp: { getFolderById: (id) => { if (!carpetas.has(id)) throw new Error('no'); return carpetas.get(id); }, createFolder: (n) => carpeta(n, null) },
    SpreadsheetApp: { openById: () => ({ getSheetByName: (n) => hoja(hojas[n]) }) },
    CacheService: { getScriptCache: () => ({ get: (k) => cache[k] || null, put: (k, v) => { cache[k] = v; } }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] || null, setProperty: (k, v) => { props[k] = v; } }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    ContentService: { MimeType: {}, createTextOutput: (t) => ({ setMimeType: () => t }) },
    Utilities: {
      base64Decode: (b) => [...new Int8Array(Buffer.from(b, 'base64'))],
      newBlob: (bytes, tipo, nombre) => ({ bytes, nombre }), getUuid: () => crypto.randomUUID(),
      formatDate: (d, z, f) => {
        const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: z, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(d).map((x) => [x.type, x.value]));
        return f.replace(/yyyy/g, p.year).replace(/yy/g, p.year.slice(2)).replace(/MM/g, p.month).replace(/dd/g, p.day)
          .replace(/HH/g, p.hour).replace(/mm/g, p.minute).replace(/ss/g, p.second).replace('XXX', '-03:00').replace(/'/g, '');
      },
    },
  });
  vm.runInContext(fs.readFileSync(path.join(RAIZ, 'apps-script/Code.gs'), 'utf8'), ctx);
  return { ctx, carpetas, destino, enviadas: () => [...carpetas.values()].filter((c) => c.madre === destino) };
}

function servir(gas, puerto = 8123, interceptar = () => null) {
  const tipos = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };
  return new Promise((ok) => {
    const s = http.createServer((req, res) => {
      const ruta = req.url.split('?')[0];
      if (ruta === '/api') {
        let cuerpo = '';
        req.on('data', (d) => { cuerpo += d; });
        req.on('end', () => {
          const p = cuerpo ? JSON.parse(cuerpo) : {};
          const antes = interceptar(p);
          if (antes === 'cortar') return req.socket.destroy();
          const r = req.method === 'POST' ? gas.ctx.doPost({ postData: { contents: cuerpo } }) : gas.ctx.doGet();
          if (antes === 'cortar-respuesta') return req.socket.destroy();
          return res.end(r);
        });
        return;
      }
      if (ruta === '/config.js') {
        res.setHeader('Content-Type', 'text/javascript');
        res.end(fs.readFileSync(path.join(RAIZ, 'docs/config.js'), 'utf8').replace(/API: '[^']+'/, "API: '/api'"));
        return;
      }
      const archivo = path.join(RAIZ, 'docs', path.basename(ruta) || 'index.html');
      if (!fs.existsSync(archivo)) { res.statusCode = 404; res.end(); return; }
      res.setHeader('Content-Type', tipos[path.extname(archivo)]);
      res.end(fs.readFileSync(archivo));
    });
    s.listen(puerto, () => ok(s));
  });
}

module.exports = { crear, servir };
if (require.main === module) servir(crear()).then(() => console.log('http://localhost:8123'));
