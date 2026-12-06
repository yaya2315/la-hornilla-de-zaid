/* =====================================================================
   PREMIO POR OPINAR — reglas en un solo lugar (ticket, página y admin).
   El cliente escanea el QR de SU ticket, deja su opinión (privada, solo
   la ve el admin) y recibe un código único para su próxima compra.

   Para cambiar el premio, cámbialo AQUÍ. Si cambias "minLetras",
   "minPalabras", "diasParaOpinar" o "diasValidez", cámbialo también en
   firestore.rules (opiniones).
   ===================================================================== */
export const PREMIO = {
    texto: '1 taco + 1 mini soda',  // lo que se regala
    minimo: 5,                      // compra mínima en dólares para canjearlo
    diasValidez: 30,                // días para canjear el código
    diasParaOpinar: 7,              // días desde que se imprime el ticket para opinar (igual que en las reglas)
    minLetras: 60,                  // caracteres mínimos de la opinión (igual que en las reglas)
    minPalabras: 8,                 // palabras distintas mínimas (igual que en las reglas)
};

/* Palabras distintas, contadas IGUAL que en firestore.rules (piso mínimo):
   minúsculas y cortado en todo lo que no sea letra o número. Las reglas no
   pueden descartar palabras de 1 letra; la página es más estricta. */
export function palabrasDistintas(texto) {
    const t = String(texto || '').toLowerCase().replace(/^[^a-z0-9áéíóúüñ]+|[^a-z0-9áéíóúüñ]+$/g, '');
    return t ? new Set(t.split(/[^a-z0-9áéíóúüñ]+/)).size : 0;
}

/* Llave secreta del celular (24 letras/números): permite confirmar que la
   opinión sí llegó sin dejar que nadie consulte códigos ajenos. */
export const PATRON_LLAVE = /^[A-Za-z0-9]{24}$/;
const ALFANUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
export function nuevaLlave() {
    let llave = '';
    const b = new Uint8Array(1);
    while (llave.length < 24) {
        crypto.getRandomValues(b);
        if (b[0] < 248) llave += ALFANUM[b[0] % ALFANUM.length]; // 248 = 4 × 62, sin sesgo
    }
    return llave;
}

/* Dirección fija del sitio publicado: el QR siempre lleva aquí,
   aunque el ticket se imprima desde una copia local. */
export const URL_OPINAR = 'https://yaya2315.github.io/la-hornilla-de-zaid/opina/';

/* Código del premio: OP- y 6 letras/números sin I, L, O, 0 ni 1 (no se confunden). */
export const PATRON_CODIGO = /^OP-[A-HJ-KM-NP-Z2-9]{6}$/;
const LETRAS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function nuevoCodigo() {
    /* Sin sesgo: se descartan los bytes >= 248 (248 = 8 × 31). */
    let codigo = '';
    const b = new Uint8Array(1);
    while (codigo.length < 6) {
        crypto.getRandomValues(b);
        if (b[0] < 248) codigo += LETRAS[b[0] % LETRAS.length];
    }
    return 'OP-' + codigo;
}

/* El id del ticket impreso (20 letras/números de Firestore, "tickets/<id>") es lo que va en el QR. */
export const PATRON_TICKET = /^[A-Za-z0-9]{20}$/;
