/* ============================================================
   CONFIGURACIÓN GENERAL
   ============================================================ */

// Centro aproximado de la colonia Los Romeros
const CENTRO_MAPA = [20.0355, -98.4185];
const ZOOM_INICIAL = 14;

// Radio de cobertura de cada lámpara en metros
const RADIO_LAMPARA_M = 50;

// Radio de buffer para asignar habitantes a caminos (metros)
const BUFFER_RUTA_M = 30;

// Radio máximo para considerar que un camino es "cercano" a un habitante
const RADIO_ASIGNACION_M = 200;

// Umbral de distancia (m) para considerar que existe banqueta junto a una calle
const UMBRAL_BANQUETA_M = 20;

/* ============================================================
   INVENTARIO DE ARCHIVOS (refleja la carpeta real)
   ============================================================ */

// Archivos KML de terracería
const KML_TERRACERIA = [
  'caminos-terraceria/1001 Capulines.kml',
  'caminos-terraceria/1002 Nopalera.kml',
  'caminos-terraceria/1003 Desconocida.kml',
  'caminos-terraceria/1004 Camino a Tulancingo.kml',
  'caminos-terraceria/1005 Camino a Tulancingo 2.kml',
  'caminos-terraceria/1006 Lateral.kml',
  'caminos-terraceria/1007.kml',
  'caminos-terraceria/1008.kml',
  'caminos-terraceria/1009.kml',
  'caminos-terraceria/1010.kml',
  'caminos-terraceria/1011.kml',
  'caminos-terraceria/1012.kml',
  'caminos-terraceria/1015.kml',
  'caminos-terraceria/1016.kml',
  'caminos-terraceria/1017.kml',
  'caminos-terraceria/1108.kml',
];

// Archivos KML de calles pavimentadas
const KML_PAVIMENTADA = [
  'pavimentada/1001 Avenida Mexico - Estacion.kml',
  'pavimentada/1002 Avenida Mexico.kml',
];

// Archivos KML de banquetas existentes
const KML_BANQUETAS = [
  'pavimento/1001 Avenida Mexico sur.kml',
  'pavimento/1002 Avenida Mexico norte 1.kml',
  'pavimento/1003 Avenida Mexico sur 1.kml',
];

// Archivos KML de rutas de transporte
const KML_TRANSPORTE = [
  'transporte/Romeros-Cañada.kml',
  'transporte/hospital-santiago.kml',
];

// Archivos CSV
const CSV_ALUMBRADO = 'alumbrado/2022.csv';
const CSV_POBLACION = 'poblacion/zmvt-habitantes.csv';
const CSV_COMERCIOS = 'comercios/directorio.csv';

/* ============================================================
   ESTADO GLOBAL
   ============================================================ */

// GeoJSON features cargados
let geojsonTerraceria = [];  // [{feature, nombre, longitud_m}]
let geojsonPavimentada = [];
let geojsonBanquetas = [];
let geojsonTransporte = [];
let puntosPoblacion = [];  // [{lat, lon, habitantes}]
let puntosLamparas = [];  // [{lat, lon}]
let puntosComerciosLR = [];  // [{lat, lon, nombre}] — filtrado Los Romeros

// Capas Leaflet base
let capasTerraceria = null;
let capasPavimentada = null;
let capasBanquetas = null;
let capasTransporte = null;
let capasLamparas = null;
let capasPoblacion = null;
let capasComerciosLR = null;

// Capas de análisis (se crean/destruyen al presionar botón)
let capaAnalisisActual = null;
let resultadoAlumbrado = [];
let resultadoPavimentacion = [];
let resultadoBanquetas = [];
let resultadoTransito = [];

let analisisActivo = null;
let filtroMin = 0;   // Percentil min (0-100)
let filtroMax = 100; // Percentil max (0-100)

/* ============================================================
   INICIALIZACIÓN DEL MAPA
   ============================================================ */

const mapa = L.map('mapa', {
  center: CENTRO_MAPA,
  zoom: ZOOM_INICIAL,
  zoomControl: true,
});

L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  attribution: '© <a href="https://www.openstreetmap.org/">OpenStreetMap</a> contributors',
  maxZoom: 19,
}).addTo(mapa);

/* ============================================================
   UTILIDADES: LECTURA KML
   ============================================================ */

/**
 * Parsea un archivo KML y devuelve un array de features GeoJSON LineString.
 * Soporta múltiples <Placemark> por archivo.
 */
function parsearKML(texto) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(texto, 'text/xml');
  const placemarks = doc.querySelectorAll('Placemark');
  const features = [];

  placemarks.forEach(pm => {
    const nameEl = pm.querySelector('name');
    const nombre = nameEl ? nameEl.textContent.trim() : 'Sin nombre';
    const coordsEl = pm.querySelector('LineString coordinates');
    if (!coordsEl) return;

    const rawCoords = coordsEl.textContent.trim();
    // KML: lon,lat,elev (separados por espacio o salto de línea)
    const pares = rawCoords.split(/\s+/).filter(s => s.trim().length > 0);
    const coordenadas = pares.map(par => {
      const [lon, lat] = par.split(',').map(Number);
      return [lon, lat];
    }).filter(c => !isNaN(c[0]) && !isNaN(c[1]));

    if (coordenadas.length < 2) return;

    features.push({
      type: 'Feature',
      properties: { nombre },
      geometry: { type: 'LineString', coordinates: coordenadas }
    });
  });

  return features;
}

/**
 * Carga un array de rutas KML y devuelve un array de features GeoJSON.
 */
async function cargarKMLs(rutas) {
  const features = [];
  for (const ruta of rutas) {
    try {
      const resp = await fetch(ruta);
      if (!resp.ok) { console.warn('No se pudo cargar:', ruta); continue; }
      const texto = await resp.text();
      const fts = parsearKML(texto);
      features.push(...fts);
    } catch (e) {
      console.warn('Error cargando KML:', ruta, e);
    }
  }
  return features;
}

/* ============================================================
   UTILIDADES: GEOMETRÍA / TURF
   ============================================================ */

/**
 * Calcula la longitud en metros de un LineString GeoJSON.
 */
function longitudLinestring(feature) {
  return turf.length(feature, { units: 'meters' });
}

/**
 * Precalcula buffers individuales de cada lámpara (polígonos circulares).
 * Devuelve un array de Features Polygon (compatible turf v6, sin turf.union).
 */
function buildBufferLamparas(lamparas, radioM) {
  if (!lamparas.length) return [];
  return lamparas.map(l => {
    try {
      return turf.buffer(turf.point([l.lon, l.lat]), radioM, { units: 'meters' });
    } catch (e) { return null; }
  }).filter(Boolean);
}

/**
 * Estima la longitud NO cubierta por lámparas muestreando N puntos
 * equidistantes a lo largo del linestring y verificando si cada uno
 * cae dentro de algún buffer circular.
 * Esto sustituye a turf.lineDifference (no disponible en turf v6).
 */
function longitudNoCubierta(feature, bufferPolygons) {
  const longTotal = longitudLinestring(feature);
  if (!bufferPolygons || !bufferPolygons.length) return longTotal;

  const N_MUESTRAS = 20; // puntos de muestreo
  let sinCobertura = 0;

  for (let i = 0; i < N_MUESTRAS; i++) {
    // Punto en fracción i/N a lo largo de la línea
    const fraccion = (i + 0.5) / N_MUESTRAS;
    const distM = fraccion * longTotal;
    let pt;
    try {
      pt = turf.along(feature, distM, { units: 'meters' });
    } catch (e) { sinCobertura++; continue; }

    // Verificar si este punto está dentro de algún buffer de lámpara
    const cubierto = bufferPolygons.some(poly => {
      try { return turf.booleanPointInPolygon(pt, poly); }
      catch (e) { return false; }
    });

    if (!cubierto) sinCobertura++;
  }

  // Escalar al porcentaje de longitud sin cobertura
  return longTotal * (sinCobertura / N_MUESTRAS);
}

/**
 * Dado un punto (lat, lon), determina a cuál camino del array está más cerca
 * (dentro de RADIO_ASIGNACION_M), y devuelve el índice o -1.
 */
function caminoMasCercano(lat, lon, caminos) {
  const pt = turf.point([lon, lat]);
  let minDist = Infinity;
  let idx = -1;
  caminos.forEach((camino, i) => {
    try {
      const snap = turf.nearestPointOnLine(camino, pt, { units: 'meters' });
      const dist = snap.properties.dist;
      if (dist < minDist && dist <= RADIO_ASIGNACION_M) {
        minDist = dist;
        idx = i;
      }
    } catch (e) { }
  });
  return idx;
}

/**
 * Dado un punto, determina si está dentro de UMBRAL_BANQUETA_M
 * de algún feature de banqueta.
 */
function tieneBanquetaCercana(featurePavimentada, featuresBanquetas) {
  if (!featuresBanquetas.length) return false;
  try {
    const linea = featurePavimentada;
    const midPt = turf.along(linea, turf.length(linea, { units: 'meters' }) / 2, { units: 'meters' });
    for (const bq of featuresBanquetas) {
      const snapBq = turf.nearestPointOnLine(bq, midPt, { units: 'meters' });
      if (snapBq.properties.dist <= UMBRAL_BANQUETA_M) return true;
    }
  } catch (e) { }
  return false;
}

/* ============================================================
   ESCALA DE COLOR POR PRIORIDAD
   ============================================================ */

/**
 * Interpola color del verde al rojo según prioridad normalizada [0-1].
 */
function colorPrioridad(fraccion) {
  // fraccion 0 = baja (verde), 1 = alta (rojo)
  const colores = [
    { r: 76, g: 175, b: 80 },  // verde #4caf50
    { r: 255, g: 235, b: 59 },  // amarillo #ffeb3b
    { r: 255, g: 152, b: 0 },  // naranja #ff9800
    { r: 244, g: 67, b: 54 },  // rojo #f44336
  ];
  const t = Math.max(0, Math.min(1, fraccion)) * (colores.length - 1);
  const i = Math.floor(t);
  const f = t - i;
  if (i >= colores.length - 1) return `rgb(${colores[colores.length - 1].r},${colores[colores.length - 1].g},${colores[colores.length - 1].b})`;
  const a = colores[i], b = colores[i + 1];
  return `rgb(${Math.round(a.r + f * (b.r - a.r))},${Math.round(a.g + f * (b.g - a.g))},${Math.round(a.b + f * (b.b - a.b))})`;
}

/**
 * Normaliza un array de valores numéricos a [0-1].
 */
function normalizar(valores) {
  const max = Math.max(...valores, 1);
  const min = Math.min(...valores, 0);
  return valores.map(v => (v - min) / (max - min || 1));
}

/* ============================================================
   CARGA DE DATOS
   ============================================================ */

async function cargarCSV(ruta) {
  const resp = await fetch(ruta);
  if (!resp.ok) throw new Error('No se pudo cargar: ' + ruta);
  const texto = await resp.text();
  return new Promise((resolve, reject) => {
    Papa.parse(texto, {
      header: true,
      skipEmptyLines: true,
      complete: r => resolve(r.data),
      error: e => reject(e),
    });
  });
}

/* ============================================================
   FUNCIÓN PRINCIPAL DE INICIALIZACIÓN
   ============================================================ */

async function inicializar() {
  actualizarMensaje('Cargando caminos de terracería…');

  // ---- Terracería ----
  const ftsTerraceria = await cargarKMLs(KML_TERRACERIA);
  geojsonTerraceria = ftsTerraceria;
  capasTerraceria = L.geoJSON({ type: 'FeatureCollection', features: ftsTerraceria }, {
    style: { color: '#8B4513', weight: 2.5, opacity: 0.9, dashArray: '5,4' },
    onEachFeature: (f, layer) => layer.bindTooltip('🪨 ' + (f.properties.nombre || 'Terracería'), { sticky: true })
  }).addTo(mapa);

  actualizarMensaje('Cargando calles pavimentadas…');

  // ---- Pavimentada ----
  const ftsPavimentada = await cargarKMLs(KML_PAVIMENTADA);
  // Marcar como pavimentada para ajuste de prioridad en alumbrado
  ftsPavimentada.forEach(f => { f.properties.esPavimentada = true; });
  geojsonPavimentada = ftsPavimentada;
  capasPavimentada = L.geoJSON({ type: 'FeatureCollection', features: ftsPavimentada }, {
    style: { color: '#607d8b', weight: 3.5, opacity: 0.95 },
    onEachFeature: (f, layer) => layer.bindTooltip('🛣️ ' + (f.properties.nombre || 'Pavimentada'), { sticky: true })
  }).addTo(mapa);

  actualizarMensaje('Cargando banquetas existentes…');

  // ---- Banquetas existentes ----
  const ftsBanquetas = await cargarKMLs(KML_BANQUETAS);
  geojsonBanquetas = ftsBanquetas;
  capasBanquetas = L.geoJSON({ type: 'FeatureCollection', features: ftsBanquetas }, {
    style: { color: '#4fc3f7', weight: 3, opacity: 0.9 },
    onEachFeature: (f, layer) => layer.bindTooltip('🚶 ' + (f.properties.nombre || 'Banqueta'), { sticky: true })
  }).addTo(mapa);

  actualizarMensaje('Cargando rutas de transporte…');

  // ---- Transporte ----
  const ftsTransporte = await cargarKMLs(KML_TRANSPORTE);
  geojsonTransporte = ftsTransporte;
  capasTransporte = L.geoJSON({ type: 'FeatureCollection', features: ftsTransporte }, {
    style: { color: '#ab47bc', weight: 3, opacity: 0.85 },
    onEachFeature: (f, layer) => layer.bindTooltip('🚌 ' + (f.properties.nombre || 'Transporte'), { sticky: true })
  }).addTo(mapa);

  actualizarMensaje('Cargando lámparas de alumbrado…');

  // ---- Alumbrado (CSV) ----
  try {
    const rowsAlumbrado = await cargarCSV(CSV_ALUMBRADO);
    puntosLamparas = rowsAlumbrado
      .filter(r => r.Latitud && r.Longitud)
      .map(r => ({ lat: parseFloat(r.Latitud), lon: parseFloat(r.Longitud), estado: r.Estado || '' }));

    capasLamparas = L.layerGroup();
    puntosLamparas.forEach(l => {
      const m = L.circleMarker([l.lat, l.lon], {
        radius: 5, color: '#f9a825', fillColor: '#fdd835', fillOpacity: 0.9, weight: 1.5,
      }).bindTooltip('💡 Lámpara ' + (l.estado ? '— ' + l.estado : ''), { sticky: true });
      capasLamparas.addLayer(m);
    });
    capasLamparas.addTo(mapa);
  } catch (e) { console.warn('Error cargando alumbrado:', e); }

  actualizarMensaje('Cargando datos de población…');

  // ---- Población (CSV) ----
  try {
    const rowsPoblacion = await cargarCSV(CSV_POBLACION);
    puntosPoblacion = rowsPoblacion
      .filter(r => r.Latitud && r.Longitud && r.Habitantes)
      .map(r => ({
        lat: parseFloat(r.Latitud),
        lon: parseFloat(r.Longitud),
        habitantes: parseInt(r.Habitantes, 10) || 1,
        id: r.Id,
      }));

    capasPoblacion = L.layerGroup();
    puntosPoblacion.forEach(p => {
      const radio = Math.max(4, Math.min(12, p.habitantes * 1.5));
      const m = L.circleMarker([p.lat, p.lon], {
        radius: radio, color: '#388e3c', fillColor: '#66bb6a', fillOpacity: 0.75, weight: 1.5,
      }).bindTooltip(`👥 ${p.habitantes} hab. (ID ${p.id})`, { sticky: true });
      capasPoblacion.addLayer(m);
    });
    capasPoblacion.addTo(mapa);
  } catch (e) { console.warn('Error cargando población:', e); }

  actualizarMensaje('Cargando directorio de comercios…');

  // ---- Comercios (CSV, filtrado Los Romeros) ----
  try {
    const rowsComercio = await cargarCSV(CSV_COMERCIOS);
    // Columna "Colonia:" (índice 11). PapaParse usa el nombre de columna tal cual.
    const COLONIA_KEY = Object.keys(rowsComercio[0] || {}).find(k => k.toLowerCase().includes('colonia')) || 'Colonia:';
    puntosComerciosLR = rowsComercio
      .filter(r => {
        const col = (r[COLONIA_KEY] || '').toLowerCase();
        return col.includes('romero');
      })
      .filter(r => r.Latitud && r.Longitud && !isNaN(parseFloat(r.Latitud)))
      .map(r => ({
        lat: parseFloat(r.Latitud),
        lon: parseFloat(r.Longitud),
        nombre: r['Nombre:'] || r['Nombre'] || r['Razón social'] || 'Comercio',
      }));

    capasComerciosLR = L.layerGroup();
    puntosComerciosLR.forEach(c => {
      const m = L.circleMarker([c.lat, c.lon], {
        radius: 6, color: '#c62828', fillColor: '#ef5350', fillOpacity: 0.85, weight: 1.5,
      }).bindTooltip('🏪 ' + c.nombre, { sticky: true });
      capasComerciosLR.addLayer(m);
    });
    capasComerciosLR.addTo(mapa);
  } catch (e) { console.warn('Error cargando comercios:', e); }

  actualizarMensaje('Calculando análisis de infraestructura…');

  // ---- Simulación de rutas y análisis ----
  await new Promise(r => setTimeout(r, 10)); // dar tiempo al navegador
  calcularHabitantesPorCamino();
  calcularAnalisisAlumbrado();
  calcularAnalisisPavimentacion();
  calcularAnalisisBanquetas();

  // ---- Ocultar indicador de carga ----
  document.getElementById('cargando').style.display = 'none';

  // Ajustar vista al contenido cargado
  try {
    const todosLosFeatures = [...geojsonTerraceria, ...geojsonPavimentada];
    if (todosLosFeatures.length) {
      const fc = turf.featureCollection(todosLosFeatures);
      const bb = turf.bbox(fc);
      mapa.fitBounds([[bb[1], bb[0]], [bb[3], bb[2]]], { padding: [20, 20] });
    }
  } catch (e) { }
}

/* ============================================================
   SIMULACIÓN: ASIGNACIÓN DE HABITANTES A CAMINOS
   ============================================================ */

/**
 * Simula el desplazamiento diario ponderando los caminos por Origen, 
 * Destino (Comercio) y Acceso a Transporte.
 */
function calcularHabitantesPorCamino() {
  const todosCaminos = [...geojsonTerraceria, ...geojsonPavimentada];
  todosCaminos.forEach(f => { f.properties.habitantesPonderados = 0; });

  if (!puntosPoblacion.length || !todosCaminos.length) return;

  puntosPoblacion.forEach(p => {
    // 1. Origen: Camino más cercano a la población
    const idxOrigin = caminoMasCercano(p.lat, p.lon, todosCaminos);
    if (idxOrigin >= 0) {
      todosCaminos[idxOrigin].properties.habitantesPonderados += p.habitantes;
    }

    // 2. Destino: Comercio más cercano en Los Romeros
    if (puntosComerciosLR.length > 0) {
      const ptOrig = turf.point([p.lon, p.lat]);
      const fcCom = turf.featureCollection(puntosComerciosLR.map(c => turf.point([c.lon, c.lat])));
      const nearestCom = turf.nearestPoint(ptOrig, fcCom);

      const idxCom = caminoMasCercano(nearestCom.geometry.coordinates[1], nearestCom.geometry.coordinates[0], todosCaminos);
      if (idxCom >= 0) {
        todosCaminos[idxCom].properties.habitantesPonderados += p.habitantes;
      }
    }

    // 3. Transporte: Punto más cercano a cualquier ruta de transporte
    if (geojsonTransporte.length > 0) {
      const ptOrig = turf.point([p.lon, p.lat]);
      let minDist = Infinity;
      let nearestPtOnTransp = null;

      geojsonTransporte.forEach(route => {
        try {
          const snap = turf.nearestPointOnLine(route, ptOrig, { units: 'meters' });
          if (snap.properties.dist < minDist) {
            minDist = snap.properties.dist;
            nearestPtOnTransp = snap;
          }
        } catch (e) { }
      });

      if (nearestPtOnTransp) {
        const idxTransp = caminoMasCercano(nearestPtOnTransp.geometry.coordinates[1], nearestPtOnTransp.geometry.coordinates[0], todosCaminos);
        if (idxTransp >= 0) {
          todosCaminos[idxTransp].properties.habitantesPonderados += p.habitantes;
        }
      }
    }
  });
}

/* ============================================================
   ANÁLISIS 1: ALUMBRADO FALTANTE
   ============================================================ */

function calcularAnalisisAlumbrado() {
  // Todos los caminos (terracería + pavimentada) transitados por habitantes
  const caminos = [...geojsonTerraceria, ...geojsonPavimentada]
    .filter(f => f.properties.habitantesPonderados > 0);

  if (!caminos.length) {
    resultadoAlumbrado = [];
    return;
  }

  // Buffer unión de lámparas
  const bufferUnion = buildBufferLamparas(puntosLamparas, RADIO_LAMPARA_M);

  resultadoAlumbrado = caminos.map(f => {
    const longNoCub = longitudNoCubierta(f, bufferUnion);
    let prioridad = f.properties.habitantesPonderados * longNoCub;

    // Ajuste: prioridad más baja en caminos pavimentados (factor 0.5)
    if (f.properties.esPavimentada) {
      prioridad *= 0.5;
    }

    return {
      feature: f,
      longitud_m: longitudLinestring(f),
      longNoCubierta_m: longNoCub,
      habitantes: f.properties.habitantesPonderados,
      esPavimentada: !!f.properties.esPavimentada,
      prioridad,
    };
  }).filter(r => r.longNoCubierta_m > 1);

  resultadoAlumbrado.sort((a, b) => b.prioridad - a.prioridad);
}

/* ============================================================
   ANÁLISIS 2: PAVIMENTACIÓN FALTANTE
   ============================================================ */

function calcularAnalisisPavimentacion() {
  // Solo caminos de terracería con habitantes
  const candidatos = geojsonTerraceria
    .filter(f => f.properties.habitantesPonderados > 0);

  resultadoPavimentacion = candidatos.map(f => {
    const longM = longitudLinestring(f);
    const prioridad = f.properties.habitantesPonderados * longM;
    return {
      feature: f,
      longitud_m: longM,
      habitantes: f.properties.habitantesPonderados,
      prioridad,
    };
  });

  resultadoPavimentacion.sort((a, b) => b.prioridad - a.prioridad);
}

/* ============================================================
   ANÁLISIS 3: BANQUETAS FALTANTES
   ============================================================ */

function calcularAnalisisBanquetas() {
  // Considera tanto calles pavimentadas como caminos de terracería transitados
  // sin banqueta a menos de UMBRAL_BANQUETA_M metros
  const candidatos = [...geojsonPavimentada, ...geojsonTerraceria]
    .filter(f => f.properties.habitantesPonderados > 0);

  resultadoBanquetas = candidatos.map(f => {
    const conBanqueta = tieneBanquetaCercana(f, geojsonBanquetas);
    const longM = longitudLinestring(f);
    const prioridad = conBanqueta ? 0 : f.properties.habitantesPonderados * longM;
    return {
      feature: f,
      longitud_m: longM,
      habitantes: f.properties.habitantesPonderados,
      tieneBanqueta: conBanqueta,
      prioridad,
    };
  });

  // Incluir también las que ya tienen banqueta pero con prioridad 0
  resultadoBanquetas.sort((a, b) => b.prioridad - a.prioridad);
}

/* ============================================================
   VISUALIZACIÓN: TOGGLES DE ANÁLISIS
   ============================================================ */

/**
 * Activa o desactiva la capa de análisis seleccionada.
 */
function toggleAnalisis(tipo) {
  // Si se hace clic en el análisis ya activo, lo desactiva
  if (analisisActivo === tipo) {
    desactivarAnalisis();
    return;
  }
  desactivarAnalisis();
  analisisActivo = tipo;

  // Marcar botón como activo
  document.getElementById('btn-' + tipo).classList.add('activo');

  // Mostrar controles de filtro para análisis
  document.getElementById('controles-filtro').style.display = 'block';

  // Mostrar leyenda de prioridad solo si no es tránsito
  if (tipo !== 'transito') {
    document.getElementById('leyenda-prioridad').style.display = 'block';
  }
  document.getElementById('estadisticas').style.display = 'block';

  if (tipo === 'alumbrado') mostrarCapaAlumbrado();
  if (tipo === 'pavimentacion') mostrarCapaPavimentacion();
  if (tipo === 'banquetas') mostrarCapaBanquetas();
  if (tipo === 'transito') mostrarCapaTransito();
}

/**
 * Resetea los filtros al cambiar de capa
 */
function resetFiltros() {
  filtroMin = 0;
  filtroMax = 100;
  document.getElementById('slider-min').value = 0;
  document.getElementById('slider-max').value = 100;
  document.getElementById('label-min').innerHTML = '0%';
  document.getElementById('label-max').innerHTML = '100%';
  document.getElementById('filtro-activos').textContent = '100% visible';
}

/**
 * Lógica reactiva de los sliders
 */
function cambioFiltro() {
  const sMin = document.getElementById('slider-min');
  const sMax = document.getElementById('slider-max');

  let valMin = parseInt(sMin.value);
  let valMax = parseInt(sMax.value);

  // Evitar cruce
  if (valMin >= valMax) {
    valMin = valMax - 5;
    sMin.value = valMin;
  }

  filtroMin = valMin;
  filtroMax = valMax;

  document.getElementById('label-min').innerHTML = `<b>${valMin}%</b>`;
  document.getElementById('label-max').innerHTML = `<b>${valMax}%</b>`;
  document.getElementById('filtro-activos').textContent = `${valMax - valMin}% del total`;

  // Refrescar capa activa
  if (analisisActivo === 'alumbrado') mostrarCapaAlumbrado();
  else if (analisisActivo === 'pavimentacion') mostrarCapaPavimentacion();
  else if (analisisActivo === 'banquetas') mostrarCapaBanquetas();
  else if (analisisActivo === 'transito') mostrarCapaTransito();
}

function desactivarAnalisis() {
  if (capaAnalisisActual) {
    mapa.removeLayer(capaAnalisisActual);
    capaAnalisisActual = null;
  }
  ['alumbrado', 'pavimentacion', 'banquetas', 'transito'].forEach(t => {
    const btn = document.getElementById('btn-' + t);
    if (btn) btn.classList.remove('activo');
  });
  document.getElementById('leyenda-prioridad').style.display = 'none';
  document.getElementById('estadisticas').style.display = 'none';
  document.getElementById('controles-filtro').style.display = 'none';
  document.getElementById('mapa-capa-activa').textContent = 'Haz clic en un análisis para activarlo';
  analisisActivo = null;
  resetFiltros();
}

/**
 * Filtra un array de resultados por percentil de prioridad.
 * @param {Array} arr - Resultados (alumbrado, banquetas, etc)
 * @returns {Array} Subconjunto filtrado
 */
function filtrarPorPercentil(arr) {
  if (!arr || !arr.length) return [];
  // Ordenar por prioridad descendente (ya vienen ordenados usualmente, pero aseguramos)
  const ordenado = [...arr].sort((a, b) => b.prioridad - a.prioridad);

  const idxMin = Math.floor((filtroMin / 100) * ordenado.length);
  const idxMax = Math.ceil((filtroMax / 100) * ordenado.length);

  // Queremos los de "mayor urgencia" al principio (percentiles altos)
  // Slider min 0% -> idxMin 0 (desde el principio)
  // Slider max 100% -> idxMax length (hasta el final)
  return ordenado.slice(idxMin, idxMax);
}

/**
 * Limpia la capa de análisis actual del mapa sin resetear filtros.
 */
function limpiarAnalisis() {
  if (capaAnalisisActual) {
    mapa.removeLayer(capaAnalisisActual);
    capaAnalisisActual = null;
  }
}

/* ---- CAPA ALUMBRADO ---- */
function mostrarCapaAlumbrado() {
  const filtrados = filtrarPorPercentil(resultadoAlumbrado);
  if (!filtrados.length) {
    limpiarAnalisis();
    mostrarEstadisticas('alumbrado', []);
    return;
  }
  limpiarAnalisis();
  document.getElementById('mapa-capa-activa').textContent = '💡 Alumbrado faltante activo';

  const prioridades = filtrados.map(r => r.prioridad);
  const normalizadas = normalizar(prioridades);

  const features = filtrados.map((r, i) => ({
    ...r.feature,
    properties: {
      ...r.feature.properties,
      _prioridad: r.prioridad,
      _habTransita: r.habitantes,
      _longNoCub: Math.round(r.longNoCubierta_m),
      _norm: normalizadas[i],
    }
  }));

  capaAnalisisActual = L.geoJSON(
    { type: 'FeatureCollection', features },
    {
      style: f => ({
        color: colorPrioridad(f.properties._norm),
        weight: 5,
        opacity: 0.92,
      }),
      onEachFeature: (f, layer) => {
        const p = f.properties;
        layer.bindTooltip(
          `💡 <strong>${p.nombre || 'Camino'}</strong><br>
       Sin cobertura: <strong>${p._longNoCub} m</strong><br>
       Habitantes: <strong>${p._habTransita}</strong><br>
       Prioridad: <strong>${Math.round(p._prioridad).toLocaleString()}</strong>`,
          { sticky: true }
        );
      }
    }
  ).addTo(mapa);

  mostrarEstadisticas('alumbrado', resultadoAlumbrado);
}

/* ---- CAPA PAVIMENTACIÓN ---- */
function mostrarCapaPavimentacion() {
  const filtrados = filtrarPorPercentil(resultadoPavimentacion);
  if (!filtrados.length) {
    limpiarAnalisis();
    mostrarEstadisticas('pavimentacion', []);
    return;
  }
  limpiarAnalisis();
  document.getElementById('mapa-capa-activa').textContent = '🛣️ Pavimentación faltante activa';

  const prioridades = filtrados.map(r => r.prioridad);
  const normalizadas = normalizar(prioridades);

  const features = filtrados.map((r, i) => ({
    ...r.feature,
    properties: {
      ...r.feature.properties,
      _prioridad: r.prioridad,
      _habTransita: r.habitantes,
      _long: Math.round(r.longitud_m),
      _norm: normalizadas[i],
    }
  }));

  capaAnalisisActual = L.geoJSON(
    { type: 'FeatureCollection', features },
    {
      style: f => ({
        color: colorPrioridad(f.properties._norm),
        weight: 6,
        opacity: 0.9,
      }),
      onEachFeature: (f, layer) => {
        const p = f.properties;
        layer.bindTooltip(
          `🛣️ <strong>${p.nombre || 'Terracería'}</strong><br>
       Longitud: <strong>${p._long} m</strong><br>
       Habitantes: <strong>${p._habTransita}</strong><br>
       Prioridad: <strong>${Math.round(p._prioridad).toLocaleString()}</strong>`,
          { sticky: true }
        );
      }
    }
  ).addTo(mapa);

  mostrarEstadisticas('pavimentacion', resultadoPavimentacion);
}

/* ---- CAPA BANQUETAS ---- */
function mostrarCapaBanquetas() {
  const filtradosTotal = resultadoBanquetas.filter(r => !r.tieneBanqueta && r.habitantes > 0);
  const filtrados = filtrarPorPercentil(filtradosTotal);

  if (!filtrados.length) {
    limpiarAnalisis();
    mostrarEstadisticas('banquetas', []);
    return;
  }
  limpiarAnalisis();
  document.getElementById('mapa-capa-activa').textContent = '🚶 Banquetas faltantes activa';

  const prioridades = filtrados.map(r => r.prioridad);
  const normalizadas = normalizar(prioridades);

  const features = filtrados.map((r, i) => ({
    ...r.feature,
    properties: {
      ...r.feature.properties,
      _prioridad: r.prioridad,
      _habTransita: r.habitantes,
      _long: Math.round(r.longitud_m),
      _norm: normalizadas[i],
    }
  }));

  capaAnalisisActual = L.geoJSON(
    { type: 'FeatureCollection', features },
    {
      style: f => ({
        color: colorPrioridad(f.properties._norm),
        weight: 6,
        opacity: 0.9,
      }),
      onEachFeature: (f, layer) => {
        const p = f.properties;
        layer.bindTooltip(
          `🚶 <strong>${p.nombre || 'Calle sin banqueta'}</strong><br>
       Longitud: <strong>${p._long} m</strong><br>
       Habitantes: <strong>${p._habTransita}</strong><br>
       Prioridad: <strong>${Math.round(p._prioridad).toLocaleString()}</strong>`,
          { sticky: true }
        );
      }
    }
  ).addTo(mapa);

  mostrarEstadisticas('banquetas', filtrados);
}

/* ---- CAPA TRÁNSITO (HEATMAP) ---- */
function mostrarCapaTransito() {
  limpiarAnalisis();
  document.getElementById('mapa-capa-activa').textContent = '🔥 Línea de Calor de Tránsito activa';

  const todosCaminos = [...geojsonTerraceria, ...geojsonPavimentada]
    .filter(f => f.properties.habitantesPonderados > 0);

  // Mapear a formato compatible con filtrarPorPercentil
  const resultados = todosCaminos.map(f => ({
    feature: f,
    prioridad: f.properties.habitantesPonderados, // para el filtro
  }));

  const filtradosComp = filtrarPorPercentil(resultados);
  const filtrados = filtradosComp.map(r => r.feature);

  if (!filtrados.length) {
    document.getElementById('stats-contenido').innerHTML = '<div class="stat-item"><span>Sin tramos en este rango</span></div>';
    return;
  }

  const valsH = filtrados.map(f => f.properties.habitantesPonderados);
  const maxH = Math.max(...valsH, 1);

  capaAnalisisActual = L.geoJSON(
    { type: 'FeatureCollection', features: filtrados },
    {
      style: f => {
        const h = f.properties.habitantesPonderados || 0;
        const norm = h / maxH;
        // Negro (0,0,0) -> Rojo (255,0,0)
        const r = Math.round(255 * norm);
        return {
          color: `rgb(${r}, 0, 0)`,
          weight: 4 + (norm * 6),
          opacity: 0.6 + (norm * 0.4),
        };
      },
      onEachFeature: (f, layer) => {
        layer.bindTooltip(
          `🔥 <strong>Flujo de Tránsito</strong><br>
        Habitantes: <strong>${f.properties.habitantesPonderados.toLocaleString()}</strong>`,
          { sticky: true }
        );
      }
    }
  ).addTo(mapa);

  // Mostrar estadísticas para tránsito
  const totalH = filtrados.reduce((a, b) => a + b.properties.habitantesPonderados, 0);
  const cont = document.getElementById('stats-contenido');
  cont.innerHTML = `
    <div class="stat-item">
      <span>Tramos en el rango</span>
      <span class="stat-val">${filtrados.length}</span>
    </div>
    <div class="stat-item">
      <span>Mayor flujo en rango</span>
      <span class="stat-val">${maxH.toLocaleString()} hab</span>
    </div>
    <div class="stat-item">
      <span>Suma flujo visible</span>
      <span class="stat-val">${totalH.toLocaleString()}</span>
    </div>
  `;
}

/* ============================================================
   ESTADÍSTICAS DEL PANEL LATERAL
   ============================================================ */

function mostrarEstadisticas(tipo, resultados) {
  const cont = document.getElementById('stats-contenido');

  if (!resultados.length) {
    cont.innerHTML = '<div class="stat-item"><span>Sin datos para este análisis</span></div>';
    return;
  }

  const prioridades = resultados.map(r => r.prioridad);
  const maxP = Math.max(...prioridades);
  const umbralAlta = maxP * 0.66;
  const umbralMedia = maxP * 0.33;

  const alta = resultados.filter(r => r.prioridad >= umbralAlta).length;
  const media = resultados.filter(r => r.prioridad >= umbralMedia && r.prioridad < umbralAlta).length;
  const baja = resultados.filter(r => r.prioridad < umbralMedia).length;
  const totalHab = resultados.reduce((s, r) => s + r.habitantes, 0);
  const totalLong = Math.round(resultados.reduce((s, r) => s + (r.longNoCubierta_m || r.longitud_m || 0), 0));

  const etiquetas = {
    alumbrado: ['Tramos sin cobertura', 'Metros sin alumbrado'],
    pavimentacion: ['Tramos de terracería', 'Metros sin pavimentar'],
    banquetas: ['Calles sin banqueta', 'Metros sin banqueta'],
  };
  const [labTram, labLong] = etiquetas[tipo] || ['Segmentos', 'Metros'];

  cont.innerHTML = `
<div class="stat-item">
  <span>${labTram}</span>
  <span class="stat-val">${resultados.length}</span>
</div>
<div class="stat-item">
  <span>${labLong}</span>
  <span class="stat-val">${totalLong.toLocaleString()} m</span>
</div>
<div class="stat-item">
  <span>Habitantes afectados</span>
  <span class="stat-val">${totalHab.toLocaleString()}</span>
</div>
<div class="stat-item">
  <span>🔴 Prioridad alta</span>
  <span class="stat-val stat-alta">${alta}</span>
</div>
<div class="stat-item">
  <span>🟠 Prioridad media</span>
  <span class="stat-val stat-media">${media}</span>
</div>
<div class="stat-item">
  <span>🟢 Prioridad baja</span>
  <span class="stat-val stat-baja">${baja}</span>
</div>
`;
}

/* ============================================================
   UTILIDADES DE UI
   ============================================================ */

function actualizarMensaje(msg) {
  document.getElementById('cargando-mensaje').textContent = msg;
}

/* ============================================================
   ARRANQUE
   ============================================================ */
inicializar().catch(err => {
  console.error('Error en inicialización:', err);
  document.getElementById('cargando-mensaje').textContent = '❌ Error al cargar datos. Revisa la consola.';
});
/* ============================================================
 TOGGLE VISIBILIDAD DE CAPAS BASE
 ============================================================ */

// Mapa de nombre de capa → referencia a la variable de capa Leaflet
const CAPAS_BASE = {
  terraceria: () => capasTerraceria,
  pavimentada: () => capasPavimentada,
  banquetas: () => capasBanquetas,
  transporte: () => capasTransporte,
  lamparas: () => capasLamparas,
  poblacion: () => capasPoblacion,
  comerciosLR: () => capasComerciosLR,
};

/**
 * Alterna la visibilidad de una capa base en el mapa.
 * Si la capa está visible la oculta; si está oculta la muestra.
 */
function toggleCapa(nombre) {
  const getLayer = CAPAS_BASE[nombre];
  if (!getLayer) return;
  const capa = getLayer();
  if (!capa) return; // aún no cargada

  const item = document.getElementById('li-' + nombre);

  if (mapa.hasLayer(capa)) {
    // Estaba visible → ocultar
    mapa.removeLayer(capa);
    if (item) item.classList.add('capa-oculta');
  } else {
    // Estaba oculta → mostrar
    capa.addTo(mapa);
    if (item) item.classList.remove('capa-oculta');
  }
}
