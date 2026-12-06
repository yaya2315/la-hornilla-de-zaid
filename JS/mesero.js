/* =====================================================================
   MESERO.JS — Toma de pedidos (La Hornilla de Zaid / KDS)
   ---------------------------------------------------------------------
   • El menú (platillos, pupusas, bebidas y extras) se lee EN VIVO de
     las mismas colecciones que ya administras desde tu panel — nada
     está escrito a mano aquí. Si agregas o editas algo en el admin,
     aparece solo, sin recargar la página.
   • NUEVO — Tipo de pedido: Comer aquí / Para llevar / Domicilio.
     - Comer aquí: se elige una mesa (1–6), igual que antes; si esa
       mesa ya tiene un pedido activo, se carga para editarlo.
     - Para llevar / Domicilio: no hay mesa — se escribe el nombre del
       cliente (y la dirección, si es domicilio). Siempre arma un
       pedido nuevo, no busca uno existente para editar.
   • El pedido se guarda en Firestore con persistencia offline: si el
     wifi falla un instante, no se pierde nada — se sincroniza solo.
   • activarReconexionAutomatica() evita que esta pantalla se quede
     "pegada" si se deja abierta todo el turno.
   ===================================================================== */

import {
    db, COLECCION_MENU, COLECCION_PUPUSAS, COLECCION_CATEGORIAS,
    COLECCION_BEBIDAS, COLECCION_EXTRAS, activarReconexionAutomatica
} from './firebase-config.js';
import { collection, onSnapshot, enableIndexedDbPersistence, doc, setDoc, serverTimestamp }
    from 'https://www.gstatic.com/firebasejs/12.14.0/firebase-firestore.js';
import {
    moneyParse, money, crearPedido, actualizarItemsPedido, buscarPedidoActivoPorMesa
} from './pedidos.js';
import { pupusasActivas } from './interruptor-pupusas.js';
import { hayBluetooth, conectar, conectada, dibujarTicket, imprimirCanvas } from './impresora.js';
import { URL_OPINAR, PATRON_TICKET } from './premio-opinion.js';

/* Offline: si hay más de una pestaña abierta del sistema, Firestore
   solo puede activar la persistencia en una — el resto sigue
   funcionando en línea con normalidad, por eso el catch queda mudo. */
try { enableIndexedDbPersistence(db); } catch { /* ya activa en otra pestaña, o navegador sin soporte */ }

const MESAS = [1, 2, 3, 4, 5, 6];
const TIPOS_PEDIDO = [
    { id: 'local',     icono: 'cubiertos', label: 'Comer aquí' },
    { id: 'llevar',    icono: 'bolsa',     label: 'Para llevar' },
    { id: 'domicilio', icono: 'moto',      label: 'Domicilio' }
];

/* Íconos dibujados (trazo de 2 px, mismo estilo en toda la pantalla) en vez de emojis */
const TRAZOS = {
    cubiertos: '<path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2"/><path d="M7 2v20"/><path d="M21 15V2a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3zm0 0v7"/>',
    bolsa: '<path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><path d="M3 6h18"/><path d="M16 10a4 4 0 0 1-8 0"/>',
    moto: '<circle cx="18.5" cy="17.5" r="3.5"/><circle cx="5.5" cy="17.5" r="3.5"/><circle cx="15" cy="5" r="1"/><path d="M12 17.5V14l-3-3 4-3 2 3h2"/>',
    pin: '<path d="M20 10c0 4.99-5.54 10.19-7.4 11.8a1 1 0 0 1-1.2 0C9.54 20.19 4 14.99 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/>',
    cerrar: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
};
function icono(nombre) {
    return `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${TRAZOS[nombre] || ''}</svg>`;
}

/* ===== ESTADO EN MEMORIA ============================================ */
const menu = { categorias: [], principal: [], pupusas: [], bebidas: [], extras: [] };
let fichas = [];            // menú ya normalizado y listo para pintar
let grupoActivo = 'todo';
let conPupusas = false;     // menú de pupusas activo en el admin (interruptor-pupusas.js)
let termino = '';
let fichaAbierta = null;    // id de la ficha con el panel de opciones abierto

let tipoActual = 'local';   // 'local' | 'llevar' | 'domicilio'
let mesaActual = null;      // solo aplica a tipo 'local'
let clienteActual = '';     // aplica a 'llevar' / 'domicilio'
let direccionActual = '';   // aplica solo a 'domicilio'
let telefonoActual = '';    // aplica solo a 'domicilio'
let ubicacionLat = null;         // pin marcado en el mapa (domicilio)
let ubicacionLng = null;
let ubicacionLinkActual = '';    // enlace de Maps pegado a mano (ej. ubicación que envió el cliente)
let mapaLeaflet = null;          // instancia de Leaflet (se crea una sola vez)
let mapaMarcador = null;
let pedidoIdActual = null;  // null = pedido nuevo
let estadoPedidoActual = null; // estado de cocina del pedido activo (pendiente/preparando/listo)
let itemsCarrito = [];      // { platillo, cantidad, notas, precio }
let ticketImpreso = null;   // { firma, id } del QR del premio (ver idTicketParaQR)

/* ===== UTILIDADES ==================================================== */
function esc(s = '') {
    return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function toast(msg, tipo = 'ok') {
    const cont = document.getElementById('kdsToasts');
    if (!cont) return;
    const el = document.createElement('div');
    el.className = `kds-toast kds-toast--${tipo}`;
    el.textContent = msg;
    cont.appendChild(el);
    requestAnimationFrame(() => el.classList.add('is-visible'));
    setTimeout(() => {
        el.classList.remove('is-visible');
        setTimeout(() => el.remove(), 300);
    }, 2600);
}

/* ¿Hay suficiente información para poder enviar el pedido? */
function origenListo() {
    if (tipoActual === 'local') return !!mesaActual;
    if (tipoActual === 'domicilio') return clienteActual.trim().length > 0 && telefonoActual.trim().length > 0;
    return clienteActual.trim().length > 0;
}

/* ===== NORMALIZAR EL MENÚ A "FICHAS" ================================ */
function normalizarPlato(p, grupo) {
    if (p.activo === false) return null;
    if (p.destacado && p.precioUnico != null) {
        return {
            id: p.id, grupo, nombre: p.nombre, categoria: p.categoria || '',
            nota: p.etiqueta || '', descripcion: p.descripcion || '',
            opciones: [{ label: null, precio: moneyParse(p.precioUnico) }]
        };
    }
    const opciones = (p.variantes || []).map(v => ({ label: v.texto || '', precio: moneyParse(v.precio) }));
    if (!opciones.length) return null;
    return {
        id: p.id, grupo, nombre: p.nombre, categoria: p.categoria || '',
        nota: p.nota || '', descripcion: '', opciones,
        /* Carne a elección (papa asada y lo que el admin marque así): se elige al agregar */
        pideCarne: grupo === 'Menú mexicano' && (p.carneModo === 'eleccion' || /papa\s+asada/i.test(p.nombre || ''))
    };
}

/* Carnes para los platillos con "carne a elección" (las mismas que "Pedir en línea":
   web-react/src/paginas/pedido/carrito.ts → CARNES). Los combos usan otra lista (promos.js). */
const CARNES_PLATO = ['Pastor', 'Pollo pastor', 'Suadero', 'Cochinita pibil', 'Birria'];

function renderSelectorCarne(f) {
    if (!f.pideCarne) return '';
    return `
        <label class="ficha-lbl ficha-lbl--carne">Carne
            <select class="ficha-notas ficha-carne">
                ${CARNES_PLATO.map(c => `<option>${esc(c)}</option>`).join('')}
            </select>
        </label>`;
}

function reconstruirFichas() {
    const platosPrincipal = menu.principal.map(p => normalizarPlato(p, 'Menú mexicano')).filter(Boolean);
    const platosPupusas   = conPupusas ? menu.pupusas.map(p => normalizarPlato(p, 'Pupusas')).filter(Boolean) : [];
    const bebidas = menu.bebidas.filter(b => b.activo !== false).map(b => ({
        id: b.id, grupo: 'Bebidas', nombre: b.nombre, categoria: b.grupo === 'caliente' ? 'Caliente' : 'Fría',
        nota: '', descripcion: '', opciones: [{ label: null, precio: moneyParse(b.precio) }]
    }));
    const extras = menu.extras.filter(e => e.activo !== false).map(e => ({
        id: e.id, grupo: 'Extras', nombre: e.nombre, categoria: '', nota: '', descripcion: '',
        opciones: [{ label: null, precio: moneyParse(e.precio) }]
    }));
    fichas = [...platosPrincipal, ...platosPupusas, ...bebidas, ...extras];
    renderMenu();
}

/* ===== SUSCRIPCIONES EN VIVO A FIRESTORE ============================ */
function suscribirMenu() {
    const marcarCargando = () => document.getElementById('menuEstado')?.classList.remove('hidden');
    marcarCargando();

    onSnapshot(collection(db, COLECCION_CATEGORIAS), snap => {
        menu.categorias = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        reconstruirFichas();
    }, err => console.error('[mesero] categorías:', err));

    onSnapshot(collection(db, COLECCION_MENU), snap => {
        menu.principal = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        reconstruirFichas();
    }, err => console.error('[mesero] menú principal:', err));

    onSnapshot(collection(db, COLECCION_PUPUSAS), snap => {
        menu.pupusas = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        reconstruirFichas();
    }, err => console.error('[mesero] pupusas:', err));

    onSnapshot(collection(db, COLECCION_BEBIDAS), snap => {
        menu.bebidas = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        reconstruirFichas();
    }, err => console.error('[mesero] bebidas:', err));

    onSnapshot(collection(db, COLECCION_EXTRAS), snap => {
        menu.extras = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        reconstruirFichas();
    }, err => console.error('[mesero] extras:', err));
}

/* ===== RENDER: GRID DE PLATILLOS ===================================== */
function coincideBusqueda(f) {
    if (!termino) return true;
    return f.nombre.toLowerCase().includes(termino) || (f.categoria || '').toLowerCase().includes(termino);
}
function coincideGrupo(f) {
    if (grupoActivo === 'todo') return true;
    return f.grupo === grupoActivo;
}

function renderPills() {
    const wrap = document.getElementById('grupoPills');
    if (!wrap) return;
    const grupos = ['todo', 'Menú mexicano', 'Pupusas', 'Bebidas', 'Extras'].filter(g => g !== 'Pupusas' || conPupusas);
    wrap.innerHTML = grupos.map(g => `
        <button type="button" class="grupo-pill ${g === grupoActivo ? 'is-active' : ''}" data-grupo="${esc(g)}">
            ${g === 'todo' ? 'Todo' : esc(g)}
        </button>`).join('');
    wrap.querySelectorAll('.grupo-pill').forEach(btn => {
        btn.addEventListener('click', () => {
            grupoActivo = btn.dataset.grupo;
            fichaAbierta = null;
            renderPills();
            renderMenu();
        });
    });
}

function renderFichaOpciones(f) {
    if (f.opciones.length <= 1) {
        return `<input type="hidden" class="opcion-radio" value="0" checked data-precio="${f.opciones[0].precio}">`;
    }
    return `
        <div class="opciones-lista" role="radiogroup" aria-label="Variante de ${esc(f.nombre)}">
            ${f.opciones.map((o, i) => `
                <label class="opcion-item">
                    <input type="radio" class="opcion-radio" name="op-${esc(f.id)}" value="${i}" data-precio="${o.precio}" ${i === 0 ? 'checked' : ''}>
                    <span class="opcion-texto">${esc(o.label || 'Precio único')}</span>
                    <span class="opcion-precio">${money(o.precio)}</span>
                </label>`).join('')}
        </div>`;
}

function renderMenu() {
    const grid = document.getElementById('menuGrid');
    const vacio = document.getElementById('menuVacio');
    const estado = document.getElementById('menuEstado');
    if (!grid) return;
    estado?.classList.add('hidden');

    const visibles = fichas.filter(f => coincideGrupo(f) && coincideBusqueda(f));

    if (!visibles.length) {
        grid.innerHTML = '';
        vacio?.classList.remove('hidden');
        return;
    }
    vacio?.classList.add('hidden');

    grid.innerHTML = visibles.map(f => {
        const abierta = fichaAbierta === f.id;
        const precioBase = f.opciones.length === 1 ? money(f.opciones[0].precio) : `desde ${money(Math.min(...f.opciones.map(o => o.precio)))}`;
        return `
        <article class="ficha ${abierta ? 'is-abierta' : ''}" data-id="${esc(f.id)}">
            <button type="button" class="ficha-head" aria-expanded="${abierta}">
                <span class="ficha-grupo">${esc(f.grupo)}</span>
                <h3 class="ficha-nombre">${esc(f.nombre)}</h3>
                ${f.nota ? `<span class="ficha-nota">${esc(f.nota)}</span>` : ''}
                ${f.descripcion ? `<p class="ficha-desc">${esc(f.descripcion)}</p>` : ''}
                <span class="ficha-precio">${precioBase}</span>
            </button>
            <div class="ficha-panel" ${abierta ? '' : 'hidden'}>
                ${renderFichaOpciones(f)}
                ${renderSelectorCarne(f)}
                <div class="ficha-fila">
                    <label class="ficha-lbl">Cantidad
                        <div class="stepper">
                            <button type="button" class="stepper-btn" data-accion="menos" aria-label="Quitar uno">−</button>
                            <input type="number" class="stepper-valor" value="1" min="1" max="50" inputmode="numeric">
                            <button type="button" class="stepper-btn" data-accion="mas" aria-label="Agregar uno">+</button>
                        </div>
                    </label>
                    <label class="ficha-lbl ficha-lbl--notas">Notas
                        <input type="text" class="ficha-notas" placeholder="Ej. sin cebolla, extra picante" maxlength="120">
                    </label>
                </div>
                <button type="button" class="btn-agregar-comanda">Agregar a la orden <span class="arrow">→</span></button>
            </div>
        </article>`;
    }).join('');

    grid.querySelectorAll('.ficha-head').forEach(head => {
        head.addEventListener('click', () => {
            const card = head.closest('.ficha');
            const id = card.dataset.id;
            fichaAbierta = fichaAbierta === id ? null : id;
            renderMenu();
            if (fichaAbierta) card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        });
    });

    grid.querySelectorAll('.stepper-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const input = btn.parentElement.querySelector('.stepper-valor');
            const val = Math.max(1, (parseInt(input.value, 10) || 1) + (btn.dataset.accion === 'mas' ? 1 : -1));
            input.value = val;
        });
    });

    grid.querySelectorAll('.btn-agregar-comanda').forEach(btn => {
        btn.addEventListener('click', () => {
            const card = btn.closest('.ficha');
            const f = fichas.find(x => x.id === card.dataset.id);
            if (!f) return;
            const radioSel = card.querySelector('.opcion-radio:checked') || card.querySelector('.opcion-radio');
            const precio = parseFloat(radioSel.dataset.precio) || 0;
            const idxOpcion = parseInt(radioSel.value, 10) || 0;
            const label = f.opciones[idxOpcion]?.label;
            const cantidad = Math.max(1, parseInt(card.querySelector('.stepper-valor').value, 10) || 1);
            const notas = card.querySelector('input.ficha-notas').value.trim();
            const selCarne = card.querySelector('.ficha-carne');
            const carne = f.pideCarne && selCarne && CARNES_PLATO.includes(selCarne.value) ? selCarne.value : '';
            /* "Carne a elección" no se repite en el nombre si ya va la carne elegida */
            const etiqueta = label && !(carne && /carne a elecci/i.test(label)) ? label : '';
            const partes = [f.nombre, etiqueta, carne ? `de ${carne}` : ''].filter(Boolean);

            itemsCarrito.push({
                platillo: partes.join(' — '),
                cantidad, notas, precio
            });

            fichaAbierta = null;
            renderMenu();
            renderCarrito();
            toast(`${f.nombre} agregado a la orden`);
        });
    });
}

/* ===== TIPO DE PEDIDO ================================================ */
function renderTipoPedido() {
    const wrap = document.getElementById('tipoPedidoWrap');
    if (!wrap) return;
    wrap.innerHTML = TIPOS_PEDIDO.map(t => `
        <button type="button" class="tipo-pill ${tipoActual === t.id ? 'is-active' : ''}" data-tipo="${t.id}" role="tab" aria-selected="${tipoActual === t.id}">
            ${icono(t.icono)}<span>${t.label}</span>
        </button>`).join('');
    wrap.querySelectorAll('.tipo-pill').forEach(btn => {
        btn.addEventListener('click', () => cambiarTipoPedido(btn.dataset.tipo));
    });
}

function bannerInicial() {
    if (tipoActual === 'local') return 'Selecciona una mesa para comenzar';
    if (tipoActual === 'llevar') return 'Escribe el nombre del cliente para el pedido para llevar';
    return 'Escribe el nombre y el teléfono del cliente (la dirección es opcional)';
}

function actualizarBotonNuevo() {
    const btn = document.getElementById('btnNuevaMesa');
    if (btn) btn.textContent = tipoActual === 'local' ? 'Cambiar de mesa' : 'Nuevo pedido';
}

/* Calcula el texto del banner según lo que haya en memoria en este
   momento. Se reutiliza al cambiar de pestaña o de mesa — ninguno de
   los dos borra ya el pedido en construcción, así que el banner debe
   poder "recalcularse" en vez de fijarse una sola vez. */
function actualizarBannerEstado() {
    const el = document.getElementById('comandaBanner');
    if (!el) return;

    const nombreOrigen = tipoActual === 'local'
        ? (mesaActual != null ? `la mesa ${mesaActual}` : null)
        : (clienteActual.trim() || null);

    if (!itemsCarrito.length) {
        el.textContent = nombreOrigen ? `Pedido nuevo para ${nombreOrigen}` : bannerInicial();
        return;
    }
    if (pedidoIdActual) {
        const estadoTxt = estadoPedidoActual ? ` · estado: <strong>${esc(estadoPedidoActual)}</strong>` : '';
        el.innerHTML = nombreOrigen
            ? `Editando el pedido <strong>activo</strong> de ${esc(nombreOrigen)}${estadoTxt}`
            : `Editando un pedido <strong>activo</strong>${estadoTxt}`;
    } else {
        el.innerHTML = nombreOrigen
            ? `Construyendo el pedido para ${esc(nombreOrigen)} · <strong>aún sin enviar</strong>`
            : `Tienes ${itemsCarrito.length} ítem(s) en la orden · <strong>aún sin enviar</strong>`;
    }
}

/* Cambiar entre Comer aquí / Para llevar / Domicilio ya NO borra nada:
   ni los platillos agregados, ni el nombre/teléfono/dirección/pin, ni
   la mesa seleccionada. Lo único que cambia es qué formulario se ve.
   La información solo se pierde si se usa el botón explícito "Nuevo
   pedido" / "Cambiar de mesa". */
function cambiarTipoPedido(t) {
    if (t === tipoActual) return;
    tipoActual = t;
    renderTipoPedido();
    renderOrigen();
    renderCarrito();
    actualizarBotonNuevo();
    actualizarBannerEstado();
}

function renderOrigen() {
    const wrap = document.getElementById('origenPedidoWrap');
    if (!wrap) return;

    if (tipoActual === 'local') {
        wrap.innerHTML = `<nav id="mesasWrap" class="mesas-wrap" aria-label="Selección de mesa"></nav>`;
        renderMesas();
        return;
    }

    wrap.innerHTML = `
        <div class="cliente-form">
            <label class="ficha-lbl">Nombre del cliente
                <input type="text" id="clienteInput" class="ficha-notas" placeholder="Ej. Juan Pérez" maxlength="60" value="${esc(clienteActual)}">
            </label>
            ${tipoActual === 'domicilio' ? `
            <label class="ficha-lbl">Teléfono del cliente
                <input type="tel" id="telefonoInput" class="ficha-notas" placeholder="Ej. 7123-4567" maxlength="20" inputmode="tel" value="${esc(telefonoActual)}">
            </label>
            <label class="ficha-lbl">Dirección de entrega (opcional)
                <input type="text" id="direccionInput" class="ficha-notas" placeholder="Ej. Col. Escalón, casa #12" maxlength="140" value="${esc(direccionActual)}">
            </label>
            <div class="ubicacion-bloque">
                <div class="ubicacion-row">
                    <button type="button" id="btnMarcarMapa" class="btn-ubicacion-mapa">${icono('pin')}Marcar en el mapa</button>
                    <span id="ubicacionEstado" class="ubicacion-estado"></span>
                </div>
                <label class="ficha-lbl">Enlace de ubicación (opcional)
                    <input type="url" id="enlaceUbicacionInput" class="ficha-notas" placeholder="Pega aquí el enlace de Maps que te compartió el cliente" value="${esc(ubicacionLinkActual)}">
                </label>
            </div>` : ''}
        </div>`;

    document.getElementById('clienteInput')?.addEventListener('input', e => {
        clienteActual = e.target.value;
        renderCarrito();
    });
    document.getElementById('direccionInput')?.addEventListener('input', e => {
        direccionActual = e.target.value;
    });
    document.getElementById('telefonoInput')?.addEventListener('input', e => {
        telefonoActual = e.target.value;
        renderCarrito();
    });
    document.getElementById('enlaceUbicacionInput')?.addEventListener('input', e => {
        ubicacionLinkActual = e.target.value;
    });
    document.getElementById('btnMarcarMapa')?.addEventListener('click', abrirModalMapa);
    renderEstadoUbicacion();
}

/* ===== MESAS ========================================================= */
function renderMesas() {
    const wrap = document.getElementById('mesasWrap');
    if (!wrap) return;
    wrap.innerHTML = MESAS.map(n => `
        <button type="button" class="mesa-btn ${mesaActual === n ? 'is-active' : ''}" data-mesa="${n}">
            <span class="mesa-num">${n}</span><span class="mesa-lbl">Mesa</span>
        </button>`).join('');
    wrap.querySelectorAll('.mesa-btn').forEach(btn => {
        btn.addEventListener('click', () => seleccionarMesa(parseInt(btn.dataset.mesa, 10)));
    });
}

/* Cambiar de mesa ya NO borra los ítems sin enviar. Si el carrito
   tiene algo, simplemente se reasigna a la mesa recién tocada (se
   invalida el pedidoIdActual anterior para no pisar por error el
   ticket de la mesa vieja). Si el carrito está vacío, se busca en
   Firestore si esa mesa ya tiene un pedido activo para retomarlo. */
async function seleccionarMesa(n) {
    const cambioDeMesa = mesaActual !== n;
    mesaActual = n;
    renderMesas();

    if (itemsCarrito.length) {
        if (cambioDeMesa) { pedidoIdActual = null; estadoPedidoActual = null; }
        renderCarrito();
        actualizarBannerEstado();
        return;
    }

    pedidoIdActual = null;
    estadoPedidoActual = null;
    document.getElementById('comandaBanner').textContent = `Buscando pedido activo de la mesa ${n}…`;

    const activo = await buscarPedidoActivoPorMesa(n);
    if (activo) {
        pedidoIdActual = activo.id;
        estadoPedidoActual = activo.estado || null;
        itemsCarrito = (activo.items || []).map(it => ({ ...it }));
    }
    renderCarrito();
    actualizarBannerEstado();
}

/* ===== UBICACIÓN DE ENTREGA (domicilio) ==============================
   Tres formas de dejar la ubicación lista para el repartidor, sin
   depender de una API de pago:
   1) Marcar un pin en un mapa libre (Leaflet + OpenStreetMap).
   2) Pegar un enlace de Maps que el cliente ya haya compartido.
   3) Si no hay ni pin ni enlace, se arma un enlace de búsqueda de Maps
      a partir de la dirección escrita — siempre hay una forma de
      "cómo llegar", aunque solo se haya tecleado el texto. */
function enlaceMapsActual() {
    if (ubicacionLat != null && ubicacionLng != null) {
        return `https://www.google.com/maps?q=${ubicacionLat},${ubicacionLng}`;
    }
    if (ubicacionLinkActual.trim()) return ubicacionLinkActual.trim();
    if (direccionActual.trim()) return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(direccionActual.trim())}`;
    return null;
}

function renderEstadoUbicacion() {
    const el = document.getElementById('ubicacionEstado');
    if (!el) return;
    if (ubicacionLat != null && ubicacionLng != null) {
        el.innerHTML = `<span class="ubicacion-chip">${icono('pin')}Pin marcado <button type="button" id="btnQuitarPin" aria-label="Quitar pin">${icono('cerrar')}</button></span>`;
        document.getElementById('btnQuitarPin')?.addEventListener('click', () => {
            ubicacionLat = null; ubicacionLng = null;
            renderEstadoUbicacion();
        });
    } else {
        el.innerHTML = '';
    }
}

function abrirModalMapa() {
    document.getElementById('mapaModal')?.classList.add('is-abierto');
    document.getElementById('mapaModalBackdrop')?.classList.add('is-abierto');
    /* Leaflet necesita que su contenedor ya sea visible para calcular
       el tamaño correctamente — se inicializa justo después de abrir. */
    setTimeout(inicializarMapaPicker, 60);
}
function cerrarModalMapa() {
    document.getElementById('mapaModal')?.classList.remove('is-abierto');
    document.getElementById('mapaModalBackdrop')?.classList.remove('is-abierto');
}

function inicializarMapaPicker() {
    if (typeof L === 'undefined') {
        toast('No se pudo cargar el mapa. Revisa tu conexión.', 'error');
        return;
    }
    const centro = (ubicacionLat != null && ubicacionLng != null)
        ? [ubicacionLat, ubicacionLng]
        : [13.7225, -89.7215]; // Sonsonate centro / Sonzacate — centro por defecto (zona de reparto)

    if (!mapaLeaflet) {
        mapaLeaflet = L.map('mapaPicker').setView(centro, ubicacionLat != null ? 16 : 14);
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            attribution: '&copy; OpenStreetMap',
            maxZoom: 19
        }).addTo(mapaLeaflet);
        mapaMarcador = L.marker(centro, { draggable: true }).addTo(mapaLeaflet);
        mapaLeaflet.on('click', e => mapaMarcador.setLatLng(e.latlng));
    } else {
        mapaLeaflet.setView(centro, ubicacionLat != null ? 16 : 14);
        mapaMarcador.setLatLng(centro);
        mapaLeaflet.invalidateSize();
    }

    /* Si aún no hay pin guardado, intenta centrar en la ubicación real
       del dispositivo para ahorrar el paso de mover el pin a mano. */
    if (ubicacionLat == null && navigator.geolocation) {
        navigator.geolocation.getCurrentPosition(pos => {
            const c = [pos.coords.latitude, pos.coords.longitude];
            mapaLeaflet.setView(c, 16);
            mapaMarcador.setLatLng(c);
        }, () => { /* sin permiso o sin señal — se queda en el centro por defecto */ }, { timeout: 4000 });
    }
}

document.getElementById('btnCerrarMapa')?.addEventListener('click', cerrarModalMapa);
document.getElementById('mapaModalBackdrop')?.addEventListener('click', cerrarModalMapa);
document.getElementById('btnConfirmarMapa')?.addEventListener('click', () => {
    if (!mapaMarcador) return;
    const { lat, lng } = mapaMarcador.getLatLng();
    ubicacionLat = lat;
    ubicacionLng = lng;
    renderEstadoUbicacion();
    cerrarModalMapa();
    toast('Ubicación marcada en el mapa');
});

/* ===== CARRITO / COMANDA ============================================= */
function renderCarrito() {
    const lista = document.getElementById('carritoLista');
    const totalEl = document.getElementById('carritoTotal');
    const btnEnviar = document.getElementById('btnEnviarPedido');
    if (!itemsCarrito.length) ticketImpreso = null;   // orden vacía: el próximo ticket es otra compra
    if (!lista) return;

    if (!itemsCarrito.length) {
        lista.innerHTML = `<p class="carrito-vacio">Toca un platillo del menú para agregarlo aquí.</p>`;
    } else {
        lista.innerHTML = itemsCarrito.map((it, i) => `
            <div class="carrito-item">
                <div class="carrito-item-info">
                    <span class="carrito-item-nombre">${esc(it.platillo)}</span>
                    ${it.notas ? `<span class="carrito-item-notas">"${esc(it.notas)}"</span>` : ''}
                </div>
                <div class="carrito-item-controles">
                    <div class="stepper stepper--sm">
                        <button type="button" class="stepper-btn" data-i="${i}" data-accion="menos" aria-label="Quitar uno">−</button>
                        <span class="stepper-valor-txt">${it.cantidad}</span>
                        <button type="button" class="stepper-btn" data-i="${i}" data-accion="mas" aria-label="Agregar uno">+</button>
                    </div>
                    <span class="carrito-item-precio">${money(it.precio * it.cantidad)}</span>
                    <button type="button" class="carrito-item-quitar" data-i="${i}" aria-label="Quitar ítem">${icono('cerrar')}</button>
                </div>
            </div>`).join('');
    }

    const total = itemsCarrito.reduce((a, it) => a + it.precio * it.cantidad, 0);
    if (totalEl) totalEl.textContent = money(total);

    if (btnEnviar) {
        btnEnviar.disabled = !origenListo() || !itemsCarrito.length;
        btnEnviar.textContent = pedidoIdActual ? 'Guardar cambios' : 'Enviar pedido a cocina';
    }
    const btnTicket = document.getElementById('btnImprimirTicket');
    if (btnTicket && !imprimiendo) btnTicket.disabled = !itemsCarrito.length;

    lista.querySelectorAll('.stepper-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const i = parseInt(btn.dataset.i, 10);
            itemsCarrito[i].cantidad = Math.max(1, itemsCarrito[i].cantidad + (btn.dataset.accion === 'mas' ? 1 : -1));
            renderCarrito();
        });
    });
    lista.querySelectorAll('.carrito-item-quitar').forEach(btn => {
        btn.addEventListener('click', () => {
            itemsCarrito.splice(parseInt(btn.dataset.i, 10), 1);
            renderCarrito();
        });
    });
}

async function enviarPedido() {
    if (!origenListo() || !itemsCarrito.length) return;
    const btn = document.getElementById('btnEnviarPedido');
    btn.disabled = true;
    btn.textContent = 'Enviando…';

    const nombreOrigen = tipoActual === 'local' ? `mesa ${mesaActual}` : clienteActual.trim();
    const origen = tipoActual === 'local'
        ? { tipo: 'local', mesa: mesaActual }
        : {
            tipo: tipoActual, mesa: clienteActual.trim(), cliente: clienteActual.trim(),
            direccion: direccionActual.trim(), telefono: telefonoActual.trim(),
            ubicacionLat, ubicacionLng, ubicacionLink: ubicacionLinkActual.trim()
        };

    try {
        if (pedidoIdActual) {
            await actualizarItemsPedido(pedidoIdActual, itemsCarrito);
            toast(`Cambios guardados — ${nombreOrigen}`);
        } else {
            pedidoIdActual = await crearPedido(origen, itemsCarrito);
            estadoPedidoActual = 'pendiente';
            toast(`Pedido enviado a cocina — ${nombreOrigen}`);
        }
        actualizarBannerEstado();
        if (tipoActual === 'domicilio') abrirModalDomicilio();
    } catch (err) {
        console.error('[mesero] Error al guardar el pedido:', err);
        toast('No se pudo guardar. Revisa tu conexión — se reintentará solo.', 'error');
    } finally {
        renderCarrito();
    }
}

/* ===== TICKET IMPRESO (impresora Bluetooth X6h) ======================
   Un solo botón: si la impresora no está conectada, Chrome muestra la
   lista y se toca "X6h"; después imprime el ticket con lo que hay en la
   orden. Mientras la página siga abierta ya no vuelve a preguntar. */
let imprimiendo = false;

/* ===== QR DEL PREMIO POR OPINAR ======================================
   No depende de enviar a cocina: al imprimir se crea "tickets/<id>" y ese
   id va en el QR (las reglas solo aceptan opiniones de tickets reales y
   de menos de 7 días). Si se reimprime la MISMA orden, se reusa el mismo
   id para no regalar dos códigos por una compra. */
/* Solo en memoria, a propósito: la orden (carrito) tampoco sobrevive a una
   recarga, así que después de recargar cualquier orden es una compra nueva.
   Si la orden se vacía, también se olvida (la siguiente es de otro cliente). */
function recordarTicket(t) { ticketImpreso = t; }   // ticketImpreso se declara arriba, con el estado

function firmaOrden() {
    return JSON.stringify([pedidoIdActual, tipoActual, mesaActual, clienteActual.trim(),
        itemsCarrito.map(it => [it.platillo, Number(it.cantidad) || 0, Number(it.precio) || 0])]);
}

/* Devuelve el id para el QR, o '' si no se pudo registrar el ticket. */
async function idTicketParaQR() {
    const firma = firmaOrden();
    if (ticketImpreso?.firma === firma) return ticketImpreso.id;
    const ref = doc(collection(db, 'tickets'));
    const total = itemsCarrito.reduce((s, it) => s + (Number(it.precio) || 0) * (Number(it.cantidad) || 0), 0);
    const escritura = setDoc(ref, {
        creadoEn: serverTimestamp(),
        total: Math.round(total * 100) / 100,
        tipo: tipoParaTicket().slice(0, 60),
        items: Math.max(0, Math.round(itemsCarrito.reduce((s, it) => s + (Number(it.cantidad) || 0), 0))),
    });
    /* Sin internet la escritura queda en cola y se sube sola al volver:
       no se frena la impresión. Si las reglas la rechazan, sale sin QR. */
    const r = await Promise.race([
        escritura.then(() => 'ok', err => err),
        new Promise(ok => setTimeout(() => ok('en-cola'), 5000)),
    ]);
    if (r !== 'ok' && r !== 'en-cola') {
        console.error('[mesero] No se pudo registrar el ticket del QR:', r);
        return '';
    }
    if (r === 'en-cola') escritura.catch(err => {
        console.error('[mesero] Ticket del QR rechazado al sincronizar:', err);
        /* Que una reimpresión cree un ticket nuevo en vez de reusar este id */
        if (ticketImpreso?.id === ref.id) recordarTicket(null);
    });
    recordarTicket({ firma, id: ref.id });
    return ref.id;
}

function estadoImpresora(texto, error = false) {
    const el = document.getElementById('estadoImpresora');
    if (!el) return;
    el.textContent = texto;
    el.classList.toggle('is-error', error);
}

function tipoParaTicket() {
    if (tipoActual === 'local') return mesaActual != null ? `Mesa ${mesaActual}` : 'Comer aquí';
    const nombre = clienteActual.trim();
    return (tipoActual === 'llevar' ? 'Para llevar' : 'Domicilio') + (nombre ? ` · ${nombre}` : '');
}

async function imprimirTicket() {
    if (imprimiendo || !itemsCarrito.length) return;
    if (!hayBluetooth()) {
        estadoImpresora('Para imprimir abre esta página en Google Chrome en un celular Android.', true);
        return;
    }
    const btn = document.getElementById('btnImprimirTicket');
    imprimiendo = true;
    btn.disabled = true;
    try {
        if (!conectada()) {
            btn.textContent = 'Elige la impresora…';
            estadoImpresora('En la lista, toca la que dice X6h.');
            await conectar();
        }
        btn.textContent = 'Imprimiendo…';
        estadoImpresora('Imprimiendo ticket…');
        const id = await idTicketParaQR();
        const idTicket = PATRON_TICKET.test(id) ? id : '';
        const { canvas, zonasFoto } = await dibujarTicket({
            enlaceOpinion: idTicket ? `${URL_OPINAR}?t=${idTicket}` : '',
            numero: (pedidoIdActual || idTicket) ? String(pedidoIdActual || idTicket).slice(-4).toUpperCase() : '',
            tipo: tipoParaTicket(),
            fecha: new Date(),
            /* Las notas ("sin cebolla") van a cocina, no al ticket del cliente: así se ahorra papel. */
            items: itemsCarrito.map(it => ({ nombre: it.platillo, cant: it.cantidad, precio: it.precio })),
        }, '../');
        await imprimirCanvas(canvas, zonasFoto, {
            progreso: p => { btn.textContent = `Imprimiendo… ${Math.round(p * 100)}%`; }
        });
        estadoImpresora(idTicket
            ? 'Ticket impreso.'
            : 'Ticket impreso sin el QR del premio: no se pudo registrar el ticket. Revisa que hayas iniciado sesión y vuelve a imprimir.', !idTicket);
    } catch (err) {
        if (err?.name === 'NotFoundError') {
            estadoImpresora('No se eligió la impresora. Toca "Imprimir ticket" otra vez.', true);
        } else {
            console.error('[mesero] Error al imprimir:', err);
            estadoImpresora('No se pudo imprimir. Revisa que la impresora esté encendida y vuelve a tocar el botón.', true);
        }
    } finally {
        imprimiendo = false;
        btn.textContent = 'Imprimir ticket';
        btn.disabled = !itemsCarrito.length;
    }
}

/* ===== MODAL DE DATOS DE DOMICILIO ===================================
   Se muestra justo después de enviar (o actualizar) un pedido a
   domicilio, para que el mesero pueda pasarle al repartidor el nombre,
   teléfono y dirección sin tener que ir a buscarlos de nuevo — ya sea
   mandando una captura de la tarjeta o abriendo WhatsApp con el texto
   ya armado. */
function totalCarritoActual() {
    return itemsCarrito.reduce((a, it) => a + it.precio * it.cantidad, 0);
}

function datosDomicilioHTML() {
    return `
        <div class="domicilio-dato">
            <span class="domicilio-dato-lbl">Cliente</span>
            <span class="domicilio-dato-val">${esc(clienteActual.trim())}</span>
        </div>
        <div class="domicilio-dato">
            <span class="domicilio-dato-lbl">Teléfono</span>
            <span class="domicilio-dato-val">${esc(telefonoActual.trim())}</span>
        </div>
        <div class="domicilio-dato">
            <span class="domicilio-dato-lbl">Dirección</span>
            <span class="domicilio-dato-val">${esc(direccionActual.trim() || 'Sin dirección (coordinar por teléfono)')}</span>
        </div>
        <div class="domicilio-dato">
            <span class="domicilio-dato-lbl">Total del pedido</span>
            <span class="domicilio-dato-val domicilio-dato-total">${money(totalCarritoActual())}</span>
        </div>`;
}

function abrirModalDomicilio() {
    const cont = document.getElementById('domicilioModalDatos');
    if (cont) cont.innerHTML = datosDomicilioHTML();
    const btnMaps = document.getElementById('btnMapsDomicilio');
    const enlace = enlaceMapsActual();
    if (btnMaps) btnMaps.classList.toggle('hidden', !enlace);
    document.getElementById('domicilioModal')?.classList.add('is-abierto');
    document.getElementById('domicilioModalBackdrop')?.classList.add('is-abierto');
}
function cerrarModalDomicilio() {
    document.getElementById('domicilioModal')?.classList.remove('is-abierto');
    document.getElementById('domicilioModalBackdrop')?.classList.remove('is-abierto');
}
document.getElementById('btnCerrarDomicilio')?.addEventListener('click', cerrarModalDomicilio);
document.getElementById('domicilioModalBackdrop')?.addEventListener('click', cerrarModalDomicilio);
document.getElementById('btnMapsDomicilio')?.addEventListener('click', () => {
    const enlace = enlaceMapsActual();
    if (enlace) window.open(enlace, '_blank');
});

/* Botón "Enviar a WhatsApp" — abre WhatsApp (app o web) con el texto ya
   armado, sin número fijo, para que el mesero elija al repartidor que
   corresponda desde su lista de contactos. */
document.getElementById('btnWhatsappDomicilio')?.addEventListener('click', () => {
    const enlaceMaps = enlaceMapsActual();
    const texto = [
        '🛵 *Pedido a domicilio — La Hornilla de Zaid*',
        '',
        `👤 Cliente: ${clienteActual.trim()}`,
        `📞 Teléfono: ${telefonoActual.trim()}`,
        direccionActual.trim() ? `📍 Dirección: ${direccionActual.trim()}` : '',
        enlaceMaps ? `🗺️ Ubicación: ${enlaceMaps}` : '',
        `💵 Total: ${money(totalCarritoActual())}`
    ].filter(Boolean).join('\n');
    window.open(`https://wa.me/?text=${encodeURIComponent(texto)}`, '_blank');
});

/* Botón "Enviar captura" — genera una imagen de la tarjeta de datos con
   html2canvas. En celular, si el navegador soporta compartir archivos,
   abre directamente el panel nativo (WhatsApp incluido); si no,
   descarga la imagen para adjuntarla a mano. */
document.getElementById('btnCapturaDomicilio')?.addEventListener('click', async () => {
    const btn = document.getElementById('btnCapturaDomicilio');
    const area = document.getElementById('domicilioCapturaArea');
    if (!area) return;
    if (typeof html2canvas === 'undefined') {
        toast('No se pudo cargar el generador de capturas', 'error');
        return;
    }
    const textoOriginal = btn.innerHTML; // guarda también el ícono
    btn.disabled = true;
    btn.textContent = 'Generando…';
    try {
        const canvas = await html2canvas(area, { backgroundColor: '#1d0c03', scale: 2 });
        canvas.toBlob(async blob => {
            if (!blob) { btn.disabled = false; btn.innerHTML = textoOriginal; return; }
            const nombreArchivo = `domicilio-${clienteActual.trim().replace(/\s+/g, '-') || 'pedido'}.png`;
            const archivo = new File([blob], nombreArchivo, { type: 'image/png' });
            try {
                if (navigator.canShare && navigator.canShare({ files: [archivo] })) {
                    await navigator.share({ files: [archivo], title: 'Datos de domicilio' });
                } else {
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url; a.download = nombreArchivo;
                    document.body.appendChild(a);
                    a.click();
                    a.remove();
                    URL.revokeObjectURL(url);
                    toast('Captura descargada');
                }
            } catch (err) {
                if (err?.name !== 'AbortError') console.warn('[mesero] No se pudo compartir la captura:', err);
            } finally {
                btn.disabled = false;
                btn.innerHTML = textoOriginal;
            }
        }, 'image/png');
    } catch (err) {
        console.error('[mesero] Error al generar la captura:', err);
        toast('No se pudo generar la captura', 'error');
        btn.disabled = false;
        btn.innerHTML = textoOriginal;
    }
});

/* (Antes aquí el bloque de mesa/cliente se encogía con el scroll. Eso
   movía la página, el movimiento disparaba otro scroll y el encabezado
   "brincaba". Ahora ese bloque va fuera del encabezado fijo y se desliza
   normal con la página; arriba solo queda fija la barra corta.) */

/* ===== INICIALIZACIÓN ================================================ */
let meseroIniciado = false;
document.addEventListener('DOMContentLoaded', () => {
    /* Solo una vez: sesion-personal.js dispara DOMContentLoaded a mano al cargar */
    if (meseroIniciado) return;
    meseroIniciado = true;
    activarReconexionAutomatica();

    renderTipoPedido();
    renderOrigen();
    renderPills();
    renderCarrito();
    suscribirMenu();
    pupusasActivas().then(activo => {
        conPupusas = activo;
        if (!activo && grupoActivo === 'Pupusas') grupoActivo = 'todo';
        renderPills();
        if (menu.principal.length) reconstruirFichas();
    });
    actualizarBotonNuevo();
    actualizarBannerEstado();

    const buscar = document.getElementById('menuBuscar');
    if (buscar) {
        let t;
        buscar.addEventListener('input', () => {
            clearTimeout(t);
            t = setTimeout(() => { termino = buscar.value.trim().toLowerCase(); renderMenu(); }, 120);
        });
    }

    /* Combos de la semana (promos.js manda el combo ya armado con su carne) */
    document.addEventListener('hornilla:agregar-combo', e => {
        const { platillo, precio, cantidad } = e.detail || {};
        if (!platillo) return;
        itemsCarrito.push({ platillo: String(platillo), cantidad: Math.max(1, Number(cantidad) || 1), notas: '', precio: Math.max(0, Number(precio) || 0) });
        renderCarrito();
        toast(`${platillo} agregado a la orden`);
    });

    document.getElementById('btnEnviarPedido')?.addEventListener('click', enviarPedido);
    document.getElementById('btnImprimirTicket')?.addEventListener('click', imprimirTicket);
    document.getElementById('btnNuevaMesa')?.addEventListener('click', () => {
        if (itemsCarrito.length && !confirm('Se perderán los ítems no enviados. ¿Continuar?')) return;
        mesaActual = null; pedidoIdActual = null; estadoPedidoActual = null; itemsCarrito = [];
        recordarTicket(null);
        clienteActual = ''; direccionActual = ''; telefonoActual = '';
        ubicacionLat = null; ubicacionLng = null; ubicacionLinkActual = '';
        renderOrigen(); renderCarrito();
        actualizarBannerEstado();
    });
});