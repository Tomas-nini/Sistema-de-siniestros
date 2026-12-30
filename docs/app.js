(() => {
  'use strict';

  const { API, CONTACTO, MAX_FOTOS } = window.CONFIG;
  const $ = (id) => document.getElementById(id);
  const PATENTE = /^([A-Z]{2}\d{3}[A-Z]{2}|[A-Z]{3}\d{3})$/;
  const DOCUMENTOS = {
    '2RD.jpg': 'Frente del registro',
    '2RT.jpg': 'Dorso del registro',
    '2CD.jpg': 'Frente de la cédula',
    '2CT.jpg': 'Dorso de la cédula',
    '2PZ.jpg': 'Póliza del tercero',
  };
  const CAMARA = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M3 7h4l2-3h6l2 3h4v13H3z"/><circle cx="12" cy="13" r="4"/></svg>';
  const VENCE = 48 * 3600 * 1000; // una carga sin terminar se puede retomar por 48 h

  const nueva = () => ({
    paso: 0, dni: '', patente: '', nombre: '', apellido: '', saludo: '',
    cuando: '', fecha: '', hora: '', calle: '', localidad: '',
    sinTercero: false, telefono: '', relato: '', carpetaId: '', numero: 0,
  });
  let carga = nueva();
  // nombre de archivo -> { blob, url, estado: 'pendiente' | 'subiendo' | 'ok' | 'error' }
  const fotos = new Map();

  /* ===== Guardado en el celular (por si se cierra la página) ===== */

  const base = new Promise((ok) => {
    try {
      const r = indexedDB.open('siniestros', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('datos');
      r.onsuccess = () => ok(r.result);
      r.onerror = () => ok(null);
    } catch { ok(null); }
  });

  async function guardado(modo, operacion) {
    const db = await base;
    if (!db) return undefined;
    return new Promise((ok) => {
      try {
        const t = db.transaction('datos', modo);
        const r = operacion(t.objectStore('datos'));
        t.oncomplete = () => ok(r.result);
        t.onerror = t.onabort = () => ok(undefined);
      } catch { ok(undefined); }
    });
  }

  const guardar = () => guardado('readwrite', (d) => d.put({ ...carga, guardada: Date.now() }, 'carga'));
  const guardarFoto = (n) => {
    const { blob, estado } = fotos.get(n);
    return guardado('readwrite', (d) => d.put({ blob, ok: estado === 'ok' }, `foto:${n}`));
  };
  const borrarFoto = (n) => guardado('readwrite', (d) => d.delete(`foto:${n}`));
  const borrarTodo = () => guardado('readwrite', (d) => d.clear());

  async function retomar() {
    const previa = await guardado('readonly', (d) => d.get('carga'));
    if (!previa || !previa.paso || Date.now() - previa.guardada > VENCE) {
      await borrarTodo();
      return false;
    }
    const claves = await guardado('readonly', (d) => d.getAllKeys()) || [];
    for (const c of claves.filter((x) => x.startsWith('foto:'))) {
      const f = await guardado('readonly', (d) => d.get(c));
      if (f) fotos.set(c.slice(5), { blob: f.blob, url: URL.createObjectURL(f.blob), estado: f.ok ? 'ok' : 'pendiente' });
    }
    carga = { ...nueva(), ...previa };
    return true;
  }

  /* ===== Servidor ===== */

  async function pedir(accion, datos, segundos = 30) {
    const corte = new AbortController();
    const reloj = setTimeout(() => corte.abort(), segundos * 1000);
    let r;
    try {
      // text/plain evita la consulta previa (CORS) que Apps Script no responde
      const resp = await fetch(API, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ accion, ...datos }),
        signal: corte.signal,
      });
      r = await resp.json();
    } catch {
      throw Object.assign(new Error('No hay buena señal.'), { codigo: 'SIN_SENAL' });
    } finally {
      clearTimeout(reloj);
    }
    if (!r.ok) throw Object.assign(new Error(r.error || 'No se pudo completar.'), { codigo: r.codigo, faltan: r.faltan });
    return r;
  }

  /* ===== Fotos: se achican y se suben solas mientras el conductor sigue ===== */

  async function achicar(archivo) {
    const url = URL.createObjectURL(archivo);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      const escala = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
      const lienzo = document.createElement('canvas');
      lienzo.width = Math.round(img.naturalWidth * escala);
      lienzo.height = Math.round(img.naturalHeight * escala);
      const c = lienzo.getContext('2d');
      c.fillStyle = '#fff';
      c.fillRect(0, 0, lienzo.width, lienzo.height);
      c.drawImage(img, 0, 0, lienzo.width, lienzo.height);
      const blob = await new Promise((ok) => { lienzo.toBlob(ok, 'image/jpeg', 0.8); });
      if (!blob) throw new Error();
      return blob;
    } catch {
      throw new Error('No se pudo abrir esa foto. Probá sacarla de nuevo.');
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  const aBase64 = (blob) => new Promise((ok, mal) => {
    const l = new FileReader();
    l.onload = () => ok(l.result.slice(l.result.indexOf(',') + 1));
    l.onerror = mal;
    l.readAsDataURL(blob);
  });

  function ponerFoto(nombre, blob) {
    const previa = fotos.get(nombre);
    if (previa) URL.revokeObjectURL(previa.url);
    // Si la anterior todavía se está subiendo, la nueva espera (ver subir)
    const ocupada = previa && previa.estado === 'subiendo';
    fotos.set(nombre, { blob, url: URL.createObjectURL(blob), estado: ocupada ? 'subiendo' : 'pendiente' });
    guardarFoto(nombre);
    subirPendientes();
  }

  function quitarFoto(nombre) {
    URL.revokeObjectURL(fotos.get(nombre).url);
    fotos.delete(nombre);
    borrarFoto(nombre);
    // En Drive la descarta el servidor al enviar
  }

  let activas = 0;
  let avisarFin = [];
  let creando = null;

  function borrador() {
    if (carga.carpetaId) return Promise.resolve(carga.carpetaId);
    creando ||= pedir('borrador', { dni: carga.dni, patente: carga.patente, apellido: carga.apellido })
      .then((r) => { carga.carpetaId = r.carpetaId; guardar(); return r.carpetaId; })
      .finally(() => { creando = null; });
    return creando;
  }

  function olvidarBorrador() {
    carga.carpetaId = '';
    fotos.forEach((f) => { if (f.estado === 'ok') f.estado = 'pendiente'; });
  }

  function subirPendientes() {
    for (const [nombre, f] of fotos) {
      if (activas >= 3) break;
      if (f.estado === 'pendiente') subir(nombre, f);
    }
    mostrarSubida();
    if (!activas) { avisarFin.forEach((ok) => ok()); avisarFin = []; }
  }

  async function subir(nombre, f) {
    activas += 1;
    f.estado = 'subiendo';
    let estado = 'error';
    for (let intento = 1; intento <= 3 && estado === 'error'; intento += 1) {
      let carpetaId = '';
      try {
        carpetaId = await borrador();
        await pedir('foto', { carpetaId, nombre, base64: await aBase64(f.blob) }, 60);
        estado = 'ok';
      } catch (e) {
        if (e.codigo === 'SIN_BORRADOR' && carga.carpetaId === carpetaId) olvidarBorrador();
        if (intento < 3) await new Promise((ok) => { setTimeout(ok, 1500 * intento); });
      }
    }
    activas -= 1;
    const actual = fotos.get(nombre);
    if (actual === f) {
      f.estado = estado;
      if (estado === 'ok') guardarFoto(nombre);
    } else if (actual) {
      actual.estado = 'pendiente'; // la cambiaron mientras se subía
    }
    subirPendientes();
  }

  function reintentarFotos() {
    fotos.forEach((f) => { if (f.estado === 'error') f.estado = 'pendiente'; });
    subirPendientes();
  }

  const terminarSubidas = () => new Promise((ok) => { avisarFin.push(ok); reintentarFotos(); });

  function mostrarSubida() {
    const usadas = nombresAEnviar();
    const listas = usadas.filter((n) => fotos.get(n).estado === 'ok').length;
    $('subida').textContent = !usadas.length ? ''
      : listas === usadas.length ? 'Las fotos ya están subidas.'
        : `Subiendo fotos: ${listas} de ${usadas.length}`;
  }

  const nombresAEnviar = () => [...fotos.keys()].filter((n) => !(carga.sinTercero && DOCUMENTOS[n])).sort();
  const fotosChoque = () => [...fotos.keys()].filter((n) => n.startsWith('Siniestro')).sort();

  /* ===== Hoja para elegir cámara o galería ===== */

  let destinoFoto = '';

  function pedirFoto(nombre, titulo) {
    destinoFoto = nombre;
    $('hojaTitulo').textContent = titulo;
    $('hoja').showModal();
  }

  async function recibirFotos(e) {
    const archivos = [...e.target.files];
    e.target.value = '';
    const form = $(`p${carga.paso}`);
    error(form, '');
    try {
      if (destinoFoto) {
        if (archivos[0]) ponerFoto(destinoFoto, await achicar(archivos[0]));
      } else {
        const lugar = MAX_FOTOS - fotosChoque().length;
        if (archivos.length > lugar) error(form, `Se pueden cargar hasta ${MAX_FOTOS} fotos.`);
        for (const a of archivos.slice(0, lugar)) {
          const blob = await achicar(a);
          carga.numero += 1;
          ponerFoto(`Siniestro ${String(carga.numero).padStart(2, '0')}.jpg`, blob);
          guardar();
          dibujarFotos();
        }
      }
    } catch (err) {
      error(form, err.message);
    }
    dibujarFotos();
  }

  function dibujarFotos() {
    document.querySelectorAll('[data-foto]').forEach((b) => {
      const f = fotos.get(b.dataset.foto);
      b.classList.toggle('lista', Boolean(f));
      b.setAttribute('aria-label', `${DOCUMENTOS[b.dataset.foto]}${f ? ', cargada. Tocá para cambiarla' : ''}`);
      b.innerHTML = f
        ? `<img src="${f.url}" alt="" /><small>✓ ${b.dataset.texto}</small>`
        : `${CAMARA}<span>${b.dataset.texto}</span>`;
    });

    const nombres = fotosChoque();
    $('choque').innerHTML = nombres.map((n, i) => `
      <div class="casilla">
        <div class="foto lista"><img src="${fotos.get(n).url}" alt="Foto ${i + 1} del choque" /></div>
        <button type="button" class="quitar" data-quitar="${n}" aria-label="Quitar foto ${i + 1}">✕</button>
      </div>`).join('')
      + (nombres.length < MAX_FOTOS
        ? `<button type="button" class="foto" id="agregar">${CAMARA}<span>${nombres.length ? 'Agregar otra' : 'Agregar foto'}</span></button>`
        : '');
    mostrarSubida();
  }

  /* ===== Pasos ===== */

  function error(form, texto) {
    const p = form.querySelector('.error');
    if (!p) return;
    p.textContent = texto;
    if (texto) p.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  function fallar(form, texto, campo) {
    error(form, texto);
    if (campo) $(campo).focus();
  }

  function mostrar(paso) {
    carga.paso = paso;
    for (let i = 0; i <= 5; i += 1) $(`p${i}`).hidden = i !== paso;
    $('avance').hidden = paso < 1 || paso > 4;
    [...$('avance').children].forEach((x, i) => x.classList.toggle('hecho', i < paso));
    $('quien').textContent = paso && paso < 5 ? `${carga.saludo} · ${carga.patente}` : '';
    if (paso !== 1) $('retomada').hidden = true;
    if (paso === 4) dibujarResumen();
    dibujarFotos();
    window.scrollTo(0, 0);
  }

  function ir(paso) {
    mostrar(paso);
    guardar();
    history.pushState({ paso }, '');
  }

  function ponerCampos() {
    ['dni', 'patente', 'nombre', 'apellido', 'fecha', 'hora', 'calle', 'localidad', 'telefono', 'relato']
      .forEach((c) => { $(c).value = carga[c]; });
    document.querySelectorAll('[name=cuando]').forEach((r) => { r.checked = r.value === carga.cuando; });
    $('fechaHora').hidden = carga.cuando !== 'antes';
    $('sinTercero').checked = carga.sinTercero;
    $('tercero').hidden = carga.sinTercero;
  }

  const ocupado = (boton, si, texto) => { boton.disabled = si; boton.textContent = texto; };

  // Paso 0: DNI y patente
  let patenteAvisada = '';
  async function ingresar(form) {
    const boton = form.querySelector('.principal');
    const dni = $('dni').value.replace(/\D/g, '');
    const patente = $('patente').value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!/^\d{7,8}$/.test(dni)) return fallar(form, 'Revisá el DNI: son 7 u 8 números.', 'dni');
    if (!PATENTE.test(patente)) return fallar(form, 'Revisá la patente. Ejemplo: AH980HK.', 'patente');

    ocupado(boton, true, 'Un momento…');
    let r = null;
    try {
      r = await pedir('ingresar', { dni, patente }, 12);
    } catch (e) {
      if (e.codigo !== 'SIN_SENAL') return fallar(form, e.message);
    } finally {
      ocupado(boton, false, 'Empezar');
    }

    let nombre = '';
    let apellido = '';
    let saludo = r ? r.saludo : '';
    if (!r || !r.enPadron) {
      const pedidos = !$('sinPadron').hidden;
      $('sinPadron').hidden = false;
      nombre = $('nombre').value.trim();
      apellido = $('apellido').value.trim();
      if (!pedidos) return fallar(form, r ? 'No encontramos tu DNI. Revisalo, o escribí tu apellido y nombre para seguir.' : 'Hay poca señal. Escribí tu apellido y nombre para seguir igual.', 'apellido');
      if (!apellido || !nombre) return fallar(form, 'Escribí tu apellido y tu nombre.', apellido ? 'nombre' : 'apellido');
      saludo = `${nombre} ${apellido}`;
    }
    if (r && !r.patenteEnFlota && patenteAvisada !== patente) {
      patenteAvisada = patente;
      return fallar(form, `No encontramos la patente ${patente}. Si está bien escrita, tocá Empezar otra vez.`, 'patente');
    }
    Object.assign(carga, { dni, patente, nombre, apellido, saludo: saludo || `DNI ${dni}` });
    return ir(1);
  }

  // Paso 1: cuándo y dónde
  function cuandoYDonde(form) {
    if (!carga.cuando) return fallar(form, 'Elegí cuándo fue.');
    if (carga.cuando === 'antes') {
      if (!carga.fecha || !carga.hora) return fallar(form, 'Completá la fecha y la hora.', carga.fecha ? 'hora' : 'fecha');
      const elegida = new Date(`${carga.fecha}T${carga.hora}`);
      if (elegida > new Date()) return fallar(form, 'Esa fecha y hora todavía no pasó. Revisala.', 'fecha');
      if (elegida.getFullYear() < 2020) return fallar(form, 'Revisá el año de la fecha.', 'fecha');
    }
    if (!carga.calle.trim()) return fallar(form, 'Escribí la calle o la ruta.', 'calle');
    if (!carga.localidad.trim()) return fallar(form, 'Escribí la localidad.', 'localidad');
    return ir(2);
  }

  function ponerAhora() {
    const d = new Date();
    const dos = (n) => String(n).padStart(2, '0');
    carga.fecha = `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}`;
    carga.hora = `${dos(d.getHours())}:${dos(d.getMinutes())}`;
  }

  // Paso 2: el otro conductor
  function faltantes() {
    if (carga.sinTercero) return [];
    const lista = Object.keys(DOCUMENTOS).filter((n) => !fotos.has(n)).map((n) => DOCUMENTOS[n]);
    if (carga.telefono.replace(/\D/g, '').length < 8) lista.unshift('Teléfono completo');
    return lista;
  }

  function otroConductor() {
    const faltan = faltantes();
    if (!faltan.length) return ir(3);
    $('faltaLista').innerHTML = faltan.map((f) => `<li>${f}</li>`).join('');
    return $('falta').showModal();
  }

  // Paso 4: relato y envío
  function dibujarResumen() {
    const faltan = faltantes();
    const cantidad = fotosChoque().length;
    const filas = [
      [1, `${carga.fecha.split('-').reverse().join('/')} a las ${carga.hora}. ${carga.calle}, ${carga.localidad}`],
      [2, carga.sinTercero ? 'No hubo otro vehículo' : faltan.length ? `Otro conductor: falta ${faltan.join(', ').toLowerCase()}` : 'Otro conductor: completo'],
      [3, cantidad === 1 ? '1 foto del choque' : `${cantidad} fotos del choque`],
    ];
    $('resumen').replaceChildren(...filas.map(([paso, texto]) => {
      const b = document.createElement('button');
      b.type = 'button';
      const s = document.createElement('span');
      s.textContent = texto;
      const c = document.createElement('b');
      c.textContent = 'Cambiar';
      b.append(s, c);
      b.onclick = () => ir(paso);
      return b;
    }));
  }

  async function enviar(form) {
    if (carga.relato.trim().length < 15) return fallar(form, 'Contá un poco más de lo que pasó.', 'relato');
    const faltan = faltantes();
    if (faltan.length) return fallar(form, `Falta del otro conductor: ${faltan.join(', ').toLowerCase()}. Tocá Cambiar para completarlo.`);
    if (!fotosChoque().length) return fallar(form, 'Falta al menos una foto del choque.');
    const boton = form.querySelector('.principal');
    ocupado(boton, true, 'Enviando…');
    form.inert = true;
    try {
      let listo = false;
      for (let vuelta = 1; !listo; vuelta += 1) {
        await terminarSubidas();
        if (nombresAEnviar().some((n) => fotos.get(n).estado !== 'ok')) throw new Error();
        try {
          await pedir('enviar', {
            carpetaId: carga.carpetaId,
            dni: carga.dni, patente: carga.patente, nombre: carga.nombre, apellido: carga.apellido,
            fecha: carga.fecha, hora: carga.hora, calle: carga.calle, localidad: carga.localidad,
            huboTercero: !carga.sinTercero, telefonoTercero: carga.sinTercero ? '' : carga.telefono,
            faltantes: faltantes(), relato: carga.relato, fotos: nombresAEnviar(),
          }, 60);
          listo = true;
        } catch (e) {
          if (vuelta >= 3) throw e;
          if (e.codigo === 'SIN_BORRADOR') olvidarBorrador();
          else if (e.codigo === 'FALTAN_FOTOS') e.faltan.forEach((n) => { fotos.get(n).estado = 'pendiente'; });
          else if (e.codigo !== 'SIN_SENAL') throw e;
        }
      }
      terminar();
    } catch (e) {
      error(form, !e.message || e.codigo === 'SIN_SENAL'
        ? 'No se pudo enviar por la señal. No perdiste nada: tocá Enviar otra vez cuando tengas mejor señal.'
        : e.message);
    } finally {
      form.inert = false;
      ocupado(boton, false, 'Enviar siniestro');
    }
    return undefined;
  }

  function terminar() {
    const cual = `${carga.patente} del ${carga.fecha.split('-').reverse().join('/')}`;
    const mensaje = `Hola Tomas, soy ${carga.saludo}. Cargué el siniestro de ${cual}.`;
    $('carpeta').textContent = cual;
    $('whatsapp').textContent = `Llamar a ${CONTACTO.nombre} por WhatsApp`;
    $('whatsapp').href = `https://wa.me/${CONTACTO.telefono}?text=${encodeURIComponent(mensaje)}`;
    $('llamar').textContent = 'Llamar por teléfono';
    $('llamar').href = `tel:+${CONTACTO.telefono}`;
    limpiar();
    mostrar(5);
    history.pushState({ paso: 5 }, '');
  }

  function limpiar() {
    fotos.forEach((f) => URL.revokeObjectURL(f.url));
    fotos.clear();
    carga = nueva();
    borrarTodo();
    ponerCampos();
  }

  function empezarDeNuevo() {
    limpiar();
    $('sinPadron').hidden = true;
    patenteAvisada = '';
    history.pushState({ paso: 0 }, '');
    mostrar(0);
  }

  /* ===== Eventos ===== */

  const PASOS = [ingresar, cuandoYDonde, otroConductor, (form) => (
    fotosChoque().length ? ir(4) : fallar(form, 'Agregá al menos una foto del choque.')
  ), enviar];
  PASOS.forEach((accion, i) => {
    $(`p${i}`).addEventListener('submit', (e) => {
      e.preventDefault();
      error(e.target, '');
      accion(e.target);
    });
    $(`p${i}`).addEventListener('input', (e) => error(e.currentTarget, ''));
  });

  ['fecha', 'hora', 'calle', 'localidad', 'telefono', 'relato'].forEach((c) => {
    $(c).addEventListener('input', () => { carga[c] = $(c).value; guardar(); });
  });
  document.querySelectorAll('[name=cuando]').forEach((r) => r.addEventListener('change', () => {
    carga.cuando = r.value;
    if (r.value === 'recien') ponerAhora();
    else { carga.fecha = ''; carga.hora = ''; }
    $('fecha').value = carga.fecha;
    $('hora').value = carga.hora;
    $('fechaHora').hidden = r.value !== 'antes';
    guardar();
  }));
  $('sinTercero').addEventListener('change', (e) => {
    carga.sinTercero = e.target.checked;
    $('tercero').hidden = carga.sinTercero;
    guardar();
  });

  document.querySelectorAll('[data-foto]').forEach((b) => {
    b.addEventListener('click', () => pedirFoto(b.dataset.foto, DOCUMENTOS[b.dataset.foto]));
  });
  $('choque').addEventListener('click', (e) => {
    const quitar = e.target.closest('[data-quitar]');
    if (quitar) { quitarFoto(quitar.dataset.quitar); dibujarFotos(); }
    else if (e.target.closest('#agregar')) pedirFoto('', 'Foto del choque');
  });
  document.querySelectorAll('[data-origen]').forEach((b) => b.addEventListener('click', () => {
    $('hoja').close();
    const entrada = $(b.dataset.origen);
    if (entrada.id === 'galeria') entrada.multiple = !destinoFoto;
    entrada.click();
  }));
  $('camara').addEventListener('change', recibirFotos);
  $('galeria').addEventListener('change', recibirFotos);

  document.querySelectorAll('[data-cerrar]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));
  $('reiniciar').addEventListener('click', empezarDeNuevo);
  $('otro').addEventListener('click', empezarDeNuevo);

  document.querySelectorAll('[data-volver]').forEach((b) => b.addEventListener('click', () => history.back()));

  // El botón "atrás" del celular vuelve un paso en vez de salir
  window.addEventListener('popstate', (e) => {
    document.querySelectorAll('dialog[open]').forEach((d) => d.close());
    if (carga.paso === 5 || !$('p5').hidden) return empezarDeNuevo();
    if ($('p4').inert) return history.pushState({ paso: 4 }, '');
    return mostrar(e.state ? e.state.paso : 0);
  });
  window.addEventListener('online', reintentarFotos);

  /* ===== Inicio ===== */

  fetch(API).catch(() => {}); // despierta al servidor para que el ingreso sea rápido
  retomar().then((si) => {
    ponerCampos();
    history.replaceState({ paso: 0 }, '');
    if (si) {
      for (let i = 1; i <= carga.paso; i += 1) history.pushState({ paso: i }, '');
      mostrar(carga.paso);
      $('retomada').hidden = false;
      subirPendientes();
    } else {
      mostrar(0);
    }
  });
})();
