/* =====================================================================
   OPINA.JS — página del QR del ticket (../opina/index.html)
   1) Lee ?t=<id del ticket impreso> del QR (lo crea mesero.js al imprimir).
   2) El cliente califica y escribe su opinión (mínimo de caracteres y palabras).
   3) Se guarda en Firestore "opiniones/<id del ticket>" y, en el mismo lote,
      "codigosOpinion/<código>" (así el código es único) y
      "confirmaOpinion/<llave secreta del celular>". Las reglas solo lo
      aceptan si el ticket existe, tiene menos de 7 días y aún no tiene
      opinión (1 por ticket). Si el cliente acepta publicarla, el mismo lote
      crea una reseña PENDIENTE en "resenas" (sale en la web al aprobarla).
   4) Se muestra el código para la próxima compra. El admin lo canjea.
   El código se guarda también en este celular (localStorage) por si
   recargan la página. La invitación a Google es opcional y para todos.
   ===================================================================== */
import { db, COLECCION_RESENAS } from './firebase-config.js';
import { doc, collection, writeBatch, getDocFromServer, serverTimestamp } from 'https://www.gstatic.com/firebasejs/12.14.0/firebase-firestore.js';
import { PREMIO, PATRON_TICKET, PATRON_CODIGO, PATRON_LLAVE, nuevoCodigo, nuevaLlave, palabrasDistintas } from './premio-opinion.js';

const $ = id => document.getElementById(id);
const mostrar = id => ['vistaSinTicket', 'vistaForm', 'vistaCodigo'].forEach(v => $(v).classList.toggle('oculto', v !== id));

const ticket = new URLSearchParams(location.search).get('t') || '';
const CLAVE = 'hornilla_opinion_' + ticket;

function leerGuardado() {
    try {
        const g = JSON.parse(localStorage.getItem(CLAVE) || 'null');
        return g && PATRON_CODIGO.test(g.codigo) ? g : null;
    } catch { return null; }
}
function guardar(datos) { try { localStorage.setItem(CLAVE, JSON.stringify(datos)); } catch { /* modo privado */ } }

const fechaCorta = ms => new Date(ms).toLocaleDateString('es-SV', { day: 'numeric', month: 'long', year: 'numeric' });

function verCodigo({ codigo, creado }) {
    $('codigo').textContent = codigo;
    const vence = (creado || Date.now()) + PREMIO.diasValidez * 864e5;
    const pasos = [
        'Toma una captura de pantalla o copia el código.',
        `En tu próxima compra de $${PREMIO.minimo} o más, muéstralo o díctalo al pedir.`,
        `Recibe ${PREMIO.texto} gratis.`,
    ];
    $('pasos').replaceChildren(...pasos.map(t => { const li = document.createElement('li'); li.textContent = t; return li; }));
    $('condiciones').textContent = `Válido hasta el ${fechaCorta(vence)}. Un código por compra, no acumulable con otros códigos, no se cambia por dinero. Sujeto a disponibilidad.`;
    mostrar('vistaCodigo');
}

/* ---------- Formulario ---------- */
let estrellas = 0;
let enviando = false;

function pintarEstrellas() {
    $('estrellas').querySelectorAll('label').forEach((l, i) => l.classList.toggle('on', i < estrellas));
}

function armarEstrellas() {
    const cont = $('estrellas');
    for (let n = 1; n <= 5; n++) {
        const l = document.createElement('label');
        l.innerHTML = `<input type="radio" name="estrellas" value="${n}"><span aria-hidden="true">★</span><span style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)">${n} ${n === 1 ? 'estrella' : 'estrellas'}</span>`;
        l.querySelector('input').addEventListener('change', () => { estrellas = n; pintarEstrellas(); });
        cont.appendChild(l);
    }
}

/* Lo que se guarda: espacios normalizados y máximo 500 caracteres reales.
   La ayuda y el envío revisan exactamente este mismo texto. */
const limpiarOpinion = v => [...String(v || '').replace(/\s+/g, ' ').trim()].slice(0, 500).join('').trim();

/* "rico rico rico…" no cuenta: se piden letras Y palabras distintas */
function revisarTexto(t) {
    const letras = [...t.replace(/\s+/g, ' ').trim()].length;   // un emoji = 1, igual que las reglas
    /* Se usa el menor de dos conteos: palabras reales (2+ letras) y el
       conteo por espacios que hacen las reglas de Firestore. */
    const reales = new Set((t.toLowerCase().match(/[a-záéíóúüñ0-9]{2,}/gi) || [])).size;
    const palabras = Math.min(reales, palabrasDistintas(t));
    return { letras, palabras, ok: letras >= PREMIO.minLetras && palabras >= PREMIO.minPalabras };
}

function ayudaTexto() {
    const r = revisarTexto(limpiarOpinion($('opinion').value));
    const a = $('ayudaOpinion');
    if (r.ok) { a.textContent = '¡Perfecto! Ya puedes enviarla.'; a.classList.add('ok'); return r; }
    a.classList.remove('ok');
    const faltan = [];
    if (r.letras < PREMIO.minLetras) faltan.push(`${PREMIO.minLetras - r.letras} caracteres`);
    if (r.palabras < PREMIO.minPalabras) faltan.push(`${PREMIO.minPalabras - r.palabras} palabras distintas`);
    a.textContent = `Te faltan ${faltan.join(' y ')}. Cuéntanos con detalle: qué pediste y qué te pareció.`;
    return r;
}

/* ¿Un envío anterior de ESTE celular sí llegó? Solo este celular conoce
   la llave, y el lote guarda la confirmación junto con la opinión. */
async function envioConfirmado(llave) {
    try {
        const s = await getDocFromServer(doc(db, 'confirmaOpinion', llave));
        return s.exists() && s.data().pedido === ticket;
    } catch { return false; }
}

async function enviar(e) {
    e.preventDefault();
    if (enviando) return;
    const msg = $('msgForm');
    const comentario = limpiarOpinion($('opinion').value);
    /* Se cuenta por caracteres reales (un emoji = 1), igual que las reglas de Firestore */
    const nombre = [...$('nombre').value.replace(/\s+/g, ' ').trim()].slice(0, 40).join('').trim();
    const publicar = $('publicar').checked;
    const r = revisarTexto(comentario);
    $('opinion').setAttribute('aria-invalid', r.ok ? 'false' : 'true');
    if (!estrellas) { msg.textContent = 'Elige de 1 a 5 estrellas.'; return; }
    if (!r.ok) { msg.textContent = 'Tu opinión es muy corta. ' + $('ayudaOpinion').textContent; $('opinion').focus(); return; }
    if (publicar && [...nombre].length < 2) {
        msg.textContent = 'Para que tu opinión aparezca en la página, escribe tu nombre (o desmarca la casilla).';
        $('nombre').focus();
        return;
    }

    /* El código se guarda en el celular ANTES de enviar: si se va el
       internet a medio camino, al volver a abrir se reintenta con el mismo. */
    const g = leerGuardado();
    const previo = g && PATRON_LLAVE.test(g.llave || '') ? g : null;
    const codigo = previo?.codigo || nuevoCodigo();
    const llave = previo?.llave || nuevaLlave();
    const creado = previo?.creado || Date.now();
    guardar({ codigo, llave, creado, enviado: false });

    enviando = true;
    $('btnEnviar').disabled = true;
    $('btnEnviar').textContent = 'Enviando…';
    msg.textContent = '';
    try {
        /* Opinión + reserva del código + confirmación en un solo lote: o entran
           las tres o ninguna. Las reglas rechazan el lote si el ticket ya tiene
           opinión o el código ya existe. */
        const lote = writeBatch(db);
        lote.set(doc(db, 'opiniones', ticket), {
            estrellas, comentario, nombre, codigo, llave,
            estado: 'activo', creado: serverTimestamp(),
        });
        lote.set(doc(db, 'codigosOpinion', codigo), { pedido: ticket, creado: serverTimestamp() });
        lote.set(doc(db, 'confirmaOpinion', llave), { pedido: ticket, creado: serverTimestamp() });
        /* Si acepta publicarla, va también a "resenas" como PENDIENTE (mismo lote):
           aparece en Admin → Clientes → Reseñas y sale en la página al aprobarla. */
        if (publicar) {
            lote.set(doc(collection(db, COLECCION_RESENAS)), {
                nombre, estrellas, comentario,
                estado: 'pendiente', aceptoPublicar: true, creado: serverTimestamp(),
            });
        }
        await Promise.race([
            lote.commit(),
            new Promise((_, mal) => setTimeout(() => mal(Object.assign(new Error('tiempo'), { code: 'tiempo' })), 20000)),
        ]);
        guardar({ codigo, llave, creado, enviado: true });
        verCodigo({ codigo, creado });
        if (publicar) $('notaPublicar').textContent = 'Tu opinión aparecerá en la página de La Hornilla cuando la revisemos.';
    } catch (err) {
        console.error('[opina]', err);
        /* Un intento anterior (o este mismo, si tardó más de 20 s) sí llegó:
           se confirma con el servidor. Si no, el celular conserva el mismo
           código y llave, y al volver a tocar el botón se reintenta. */
        const confirmar = err?.code === 'permission-denied' || err?.code === 'tiempo';
        if (confirmar && await envioConfirmado(llave)) {
            guardar({ codigo, llave, creado, enviado: true });
            verCodigo({ codigo, creado });
            if (publicar) $('notaPublicar').textContent = 'Tu opinión aparecerá en la página de La Hornilla cuando la revisemos.';
            return;
        }
        if (err?.code === 'permission-denied') {
            /* No se borra el código guardado: si la confirmación falló por la
               red, al reintentar se vuelve a comprobar con la misma llave. */
            msg.textContent = `No pudimos registrar tu opinión: este ticket ya se usó para opinar, tiene más de ${PREMIO.diasParaOpinar} días o no es válido. Si crees que es un error, pregunta al personal.`;
        } else {
            msg.textContent = 'No se pudo enviar. Revisa tu internet y vuelve a tocar el botón (tu código se guardará igual).';
        }
    } finally {
        enviando = false;
        $('btnEnviar').disabled = false;
        $('btnEnviar').textContent = 'Enviar y recibir mi código';
    }
}

/* ---------- Copiar ---------- */
async function copiar() {
    const c = $('codigo').textContent;
    try { await navigator.clipboard.writeText(c); $('msgCopiar').textContent = 'Código copiado.'; }
    catch { $('msgCopiar').textContent = 'No se pudo copiar: toma una captura de pantalla.'; }
}

/* ---------- Arranque ---------- */
function iniciar() {
    if (!PATRON_TICKET.test(ticket)) { mostrar('vistaSinTicket'); return; }
    const g = leerGuardado();
    if (g?.enviado) { verCodigo(g); }
    else {
        $('txtPremio').textContent = `y recibe ${PREMIO.texto} gratis`;
        $('txtSub').textContent = `en tu próxima compra de $${PREMIO.minimo} o más. Te toma 1 minuto.`;
        armarEstrellas();
        $('opinion').addEventListener('input', ayudaTexto);
        $('formOpinion').addEventListener('submit', enviar);
        ayudaTexto();
        mostrar('vistaForm');
    }
    $('btnCopiar').addEventListener('click', copiar);
}
iniciar();
