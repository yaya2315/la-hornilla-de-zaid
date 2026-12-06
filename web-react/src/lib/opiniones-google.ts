/* =====================================================================
   OPINIONES DE GOOGLE — calificación y hasta 5 reseñas del perfil de
   Google de La Hornilla, leídas EN VIVO con la API oficial de Google Maps
   (Places). No se guardan copias: así lo piden las reglas de Google.
   Si no hay clave en sitio.ts (GOOGLE_OPINIONES.clave), no se carga nada.
   ===================================================================== */
import { GOOGLE_OPINIONES } from './sitio'

export type ResenaGoogle = { autor: string; perfil?: string; foto?: string; estrellas: number; texto: string; hace: string }
export type OpinionesGoogle = { calificacion: number; total: number; resenas: ResenaGoogle[]; enlace: string }

/* La librería de Google Maps no trae tipos aquí: solo lo que usamos. */
type Revision = {
  rating?: number | null
  text?: string | null
  originalText?: string | null
  relativePublishTimeDescription?: string | null
  authorAttribution?: { displayName?: string | null; uri?: string | null; photoURI?: string | null } | null
}
type Lugar = {
  fetchFields(o: { fields: string[] }): Promise<unknown>
  rating?: number | null
  userRatingCount?: number | null
  reviews?: Revision[] | null
  googleMapsURI?: string | null
}
type LibreriaLugares = {
  Place: {
    new (o: { id: string; requestedLanguage?: string }): Lugar
    searchByText(o: Record<string, unknown>): Promise<{ places?: { id?: string }[] }>
  }
}
declare global {
  interface Window {
    __hornillaMaps?: () => void
    google?: { maps?: { importLibrary?: (nombre: string) => Promise<unknown> } }
  }
}

export const opinionesGoogleActivas = () => GOOGLE_OPINIONES.clave.trim().length > 0

let carga: Promise<void> | null = null
function cargarMaps(clave: string): Promise<void> {
  if (window.google?.maps?.importLibrary) return Promise.resolve()
  carga ??= new Promise<void>((ok, mal) => {
    const s = document.createElement('script')
    const limpiar = () => { carga = null; s.remove(); delete window.__hornillaMaps }
    /* Si Google no responde en 15 s se cancela, para poder reintentar luego. */
    const espera = window.setTimeout(() => { limpiar(); mal(new Error('Google Maps no respondió')) }, 15000)
    window.__hornillaMaps = () => { window.clearTimeout(espera); ok() }
    s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(clave)}&v=weekly&loading=async&language=es&region=SV&callback=__hornillaMaps`
    s.async = true
    s.onerror = () => { window.clearTimeout(espera); limpiar(); mal(new Error('No se pudo cargar Google Maps')) }
    document.head.appendChild(s)
  })
  return carga
}

/* Solo enlaces https a dominios de Google (nunca javascript: ni sitios ajenos). */
const HOSTS_GOOGLE = /(^|\.)(google\.com|googleusercontent\.com|ggpht\.com|goo\.gl)$/i
function seguro(u?: string | null): string | undefined {
  if (!u) return undefined
  try {
    const x = new URL(u)
    return x.protocol === 'https:' && HOSTS_GOOGLE.test(x.hostname) ? x.href : undefined
  } catch { return undefined }
}

/* El número "cid" de la ficha de La Hornilla, para comprobar que el lugar
   encontrado por nombre es el nuestro y no otro parecido. */
const cidDe = (u?: string | null) => { try { return u ? new URL(u).searchParams.get('cid') || '' : '' } catch { return '' } }

const CLAVE_ID = 'hornilla_lugar_google'

export async function leerOpinionesGoogle(): Promise<OpinionesGoogle> {
  const { clave, lugarId, busqueda, ficha } = GOOGLE_OPINIONES
  await cargarMaps(clave.trim())
  const importar = window.google?.maps?.importLibrary
  if (!importar) throw new Error('Google Maps no quedó listo')
  const { Place } = (await importar('places')) as LibreriaLugares

  /* ID del lugar: el de sitio.ts, o el guardado, o se busca una vez por nombre
     (la búsqueda que solo pide el ID no tiene costo). */
  const fijo = lugarId.trim()
  let id = fijo
  if (!id) { try { id = localStorage.getItem(CLAVE_ID) || '' } catch { /* modo privado */ } }
  if (!id) {
    const { places } = await Place.searchByText({
      textQuery: busqueda, fields: ['id'], maxResultCount: 1,
      locationBias: { lat: 13.7432352, lng: -89.7137737 },
    })
    id = places?.[0]?.id || ''
    if (!id) throw new Error('No se encontró el lugar en Google')
  }
  const olvidar = () => { if (!fijo) { try { localStorage.removeItem(CLAVE_ID) } catch { /* modo privado */ } } }

  const lugar = new Place({ id, requestedLanguage: 'es' })
  try {
    await lugar.fetchFields({ fields: ['rating', 'userRatingCount', 'reviews', 'googleMapsURI'] })
  } catch (err) {
    olvidar() // un ID guardado que ya no sirve se busca de nuevo la próxima vez
    throw err
  }
  /* Si el ID no vino de sitio.ts, solo se acepta si es la ficha de La Hornilla. */
  if (!fijo) {
    const esperado = cidDe(ficha)
    if (esperado && cidDe(lugar.googleMapsURI) !== esperado) { olvidar(); throw new Error('El lugar encontrado no es La Hornilla') }
    try { localStorage.setItem(CLAVE_ID, id) } catch { /* modo privado */ }
  }

  const resenas = (lugar.reviews ?? [])
    .map((r): ResenaGoogle => ({
      autor: String(r.authorAttribution?.displayName || 'Usuario de Google').slice(0, 80),
      perfil: seguro(r.authorAttribution?.uri),
      foto: seguro(r.authorAttribution?.photoURI),
      estrellas: Math.max(0, Math.min(5, Number(r.rating) || 0)),
      texto: String(r.text || r.originalText || ''),
      hace: String(r.relativePublishTimeDescription || ''),
    }))
    .filter((r) => r.estrellas > 0)

  return {
    calificacion: Number(lugar.rating) || 0,
    total: Number(lugar.userRatingCount) || 0,
    resenas,
    enlace: seguro(lugar.googleMapsURI) || ficha,
  }
}
