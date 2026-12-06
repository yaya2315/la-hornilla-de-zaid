/* =====================================================================
   ADMIN-PREMIOS.JS — Sub-pestaña "Premios por opinar" (admin.html)
   • Busca un código OP-XXXXXX que trae el cliente y dice si está vigente,
     ya canjeado o vencido.
   • "Canjear" lo marca como usado (transacción: si dos celulares lo
     intentan a la vez, solo uno lo logra).
   • Lista las últimas opiniones privadas que dejaron los clientes.
   Datos en Firestore "opiniones/<id del pedido>" (ver JS/opina.js).
   ===================================================================== */
import { db } from './firebase-config.js';
import {
    collection, query, orderBy, limit, onSnapshot, doc, getDocFromServer, runTransaction, serverTimestamp
} from 'https://www.gstatic.com/firebasejs/12.14.0/firebase-firestore.js';
import { PREMIO, PATRON_CODIGO } from './premio-opinion.js';

const $ = id => document.getElementById(id);
function esc(s = '') { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
const msDe = ts => (ts?.toMillis ? ts.toMillis() : 0);
const fechaLarga = ms => ms ? new Date(ms).toLocaleDateString('es-SV', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
const venceEn = o => msDe(o.creado) + PREMIO.diasValidez * 864e5;

function estrellas(n) {
    const v = Math.max(0, Math.min(5, Number(n) || 0));
    return `${'★'.repeat(v)}<i>${'★'.repeat(5 - v)}</i>`;
}

/* vigente | canjeado | vencido */
function estadoDe(o) {
    if (o.estado === 'canjeado') return 'canjeado';
    if (!msDe(o.creado) || Date.now() > venceEn(o)) return 'vencido';
    return 'vigente';
}
const ETIQUETA = {
    vigente: { txt: 'VIGENTE: puedes darlo', color: 'var(--ok)' },
    canjeado: { txt: 'YA SE CANJEÓ', color: 'var(--bad)' },
    vencido: { txt: 'VENCIDO', color: 'var(--bad)' },
};

/* Normaliza lo que escribe el personal: "op abc234", "ABC234", "op-abc234" */
function normalizar(t) {
    const limpio = String(t || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const cuerpo = limpio.startsWith('OP') && limpio.length === 8 ? limpio.slice(2) : limpio;
    return 'OP-' + cuerpo;
}

function tarjetaOpinion(o, { conCanje = false } = {}) {
    const est = estadoDe(o);
    const e = ETIQUETA[est];
    const detalle = est === 'canjeado'
        ? `Canjeado el ${fechaLarga(msDe(o.canjeadoEn))}`
        : est === 'vencido' ? `Venció el ${fechaLarga(venceEn(o))}` : `Vence el ${fechaLarga(venceEn(o))}`;
    return `
        <article class="resena-adm">
            <div>
                <h3>${esc(o.codigo)} <span class="fecha">${fechaLarga(msDe(o.creado))}${o.nombre ? ' · ' + esc(o.nombre) : ''}</span></h3>
                <p style="font-weight:700;color:${e.color};margin:4px 0 2px">${e.txt} <span style="font-weight:400;color:var(--muted)">· ${detalle}</span></p>
                <div class="stars" role="img" aria-label="${Number(o.estrellas) || 0} de 5 estrellas">${estrellas(o.estrellas)}</div>
                <p>${esc(o.comentario)}</p>
            </div>
            ${conCanje && est === 'vigente' ? `
            <div class="acciones-col">
                <button type="button" class="btn-mini ok" data-canjear="${esc(o.id)}" style="min-height:44px">Canjear (dar ${esc(PREMIO.texto)})</button>
            </div>` : ''}
        </article>`;
}

/* ---------- Buscar ---------- */
let buscando = false;
async function buscar(e) {
    e.preventDefault();
    if (buscando) return;
    const caja = $('resultadoCanje');
    const codigo = normalizar($('canjeCodigo').value);
    if (!PATRON_CODIGO.test(codigo)) {
        caja.innerHTML = '<p class="empty" style="padding:14px">Ese código no tiene el formato correcto. Debe verse así: <b>OP-ABC234</b> (6 letras o números después de OP-).</p>';
        return;
    }
    $('canjeCodigo').value = codigo;
    buscando = true;
    $('btnBuscarCanje').disabled = true;
    caja.innerHTML = '<p class="loading">Buscando…</p>';
    try {
        /* codigosOpinion/<código> dice de qué pedido es (el código es único) */
        const reserva = await getDocFromServer(doc(db, 'codigosOpinion', codigo));
        const pedido = reserva.exists() ? String(reserva.data().pedido || '') : '';
        const op = pedido ? await getDocFromServer(doc(db, 'opiniones', pedido)) : null;
        if (!op?.exists()) {
            caja.innerHTML = `<p class="empty" style="padding:14px"><b>${esc(codigo)}</b> no existe. Revisa que esté bien escrito (no usamos I, L, O, 0 ni 1). Si el cliente lo acaba de sacar sin internet, pídele que abra otra vez la página de su ticket.</p>`;
            return;
        }
        const o = { id: op.id, ...op.data() };
        caja.innerHTML = `<p style="margin-bottom:8px;color:var(--muted)">Antes de canjear, confirma que la compra de hoy sea de <b>$${PREMIO.minimo} o más</b> y que no use otro código.</p>`
            + tarjetaOpinion(o, { conCanje: true });
    } catch (err) {
        console.error('[premios] buscar', err);
        caja.innerHTML = '<p class="empty" style="padding:14px">No se pudo buscar. Revisa el internet y vuelve a intentar.</p>';
    } finally {
        buscando = false;
        $('btnBuscarCanje').disabled = false;
    }
}

/* ---------- Canjear (una sola vez) ---------- */
async function canjear(id, boton) {
    if (!confirm(`¿Canjear este código? Entrega ${PREMIO.texto} y no se podrá usar otra vez.`)) return;
    boton.disabled = true;
    const caja = $('resultadoCanje');
    try {
        const ref = doc(db, 'opiniones', id);
        const final = await runTransaction(db, async tx => {
            const s = await tx.get(ref);
            if (!s.exists()) throw Object.assign(new Error('no existe'), { code: 'no-existe' });
            const o = { id: s.id, ...s.data() };
            /* El vencimiento lo revisan las reglas con la hora del servidor
               (si venció, el canje se rechaza con permission-denied). */
            if (o.estado === 'canjeado') throw Object.assign(new Error('canjeado'), { code: 'canjeado' });
            tx.update(ref, { estado: 'canjeado', canjeadoEn: serverTimestamp() });
            return { ...o, estado: 'canjeado', canjeadoEn: { toMillis: () => Date.now() } };
        });
        caja.innerHTML = `<p style="font-weight:700;color:var(--ok);margin-bottom:8px">Listo: canjeado. Entrega ${esc(PREMIO.texto)}.</p>` + tarjetaOpinion(final);
        $('canjeCodigo').value = '';
    } catch (err) {
        console.error('[premios] canjear', err);
        const txt = err?.code === 'canjeado' ? 'Este código ya se había canjeado (quizá desde otro celular). No lo entregues.'
            : err?.code === 'permission-denied' ? `Este código ya venció (pasaron más de ${PREMIO.diasValidez} días). No lo entregues.`
            : err?.code === 'no-existe' ? 'Este código ya no existe.'
            : 'No se pudo canjear. Revisa el internet y vuelve a intentar.';
        caja.insertAdjacentHTML('afterbegin', `<p style="font-weight:700;color:var(--bad);margin-bottom:8px">${esc(txt)}</p>`);
        boton.disabled = false;
    }
}

/* ---------- Últimas opiniones (en vivo) ---------- */
function escucharOpiniones() {
    onSnapshot(query(collection(db, 'opiniones'), orderBy('creado', 'desc'), limit(40)), snap => {
        $('loadingOpiniones').classList.add('hidden');
        const ops = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        $('cntOpiniones').textContent = ops.length;
        $('vacioOpiniones').classList.toggle('hidden', ops.length > 0);
        $('listaOpiniones').innerHTML = ops.map(o => tarjetaOpinion(o)).join('');
    }, err => {
        console.error('[premios] opiniones', err);
        $('loadingOpiniones').textContent = 'No se pudieron cargar las opiniones (revisa que las reglas de Firestore estén actualizadas).';
    });
}

let iniciado = false;
export function iniciarPremios() {
    if (iniciado || !$('subPremios')) return;
    iniciado = true;
    $('formCanje').addEventListener('submit', buscar);
    $('resultadoCanje').addEventListener('click', e => {
        const b = e.target.closest('[data-canjear]');
        if (b && !b.disabled) canjear(b.dataset.canjear, b);
    });
    escucharOpiniones();
}
