import { defaultConfig, fechaInicioEnalia, fechaInicioRepesca, leadsPreviosIds } from '../data/config';

const CLINIC_MAP = {
  triana: 'triana',
  los_palacios: 'los_palacios',
  san_jose: 'san_jose',
  Triana: 'triana',
  'Los Palacios': 'los_palacios',
  'San José': 'san_jose',
  'San Jose': 'san_jose',
  'san josé': 'san_jose',
  'los palacios': 'los_palacios',
};

// Fecha de ENTRADA del lead. Prioriza el campo "Creada" (fecha_creada), de
// tipo createdTime en Airtable: inmutable y explicito. Respaldo a _createdTime
// (createdTime de la fila, equivalente). NUNCA usamos l.created_at porque ese
// campo custom es en realidad updated_at (mutable) y hacia que un lead saltase
// de mes al tocarlo, bajando los conteos historicos con el tiempo.
// fecha_meta = fecha real de entrada en Meta (la escribe el backfill/n8n).
// Es la que rige el MES del lead: una reentrada cuenta en el mes que vuelve a
// entrar, no en el de su primera fila. Si no hay fecha_meta, caemos a la fecha
// de creacion de la fila (Creada), que para la mayoria coincide con la entrada.
function leadDate(l) { return l.fecha_meta || l.fecha_creada || l._createdTime || l.created_at; }

function normalizeClinic(raw) {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  return CLINIC_MAP[trimmed] || CLINIC_MAP[trimmed.toLowerCase()] || null;
}

// Tratamiento del lead. El select "verdad" en Airtable es el campo
// `tratamiento` (implantologia / ortodoncia / estetica). Cuando viene vacío
// (leads antiguos sin clasificar) lo deducimos del nombre de campaña/anuncio.
// "estetica" es lo que el cliente llama "carillas".
const TRATAMIENTOS = ['implantologia', 'ortodoncia', 'estetica'];
const TRATAMIENTO_LABEL = {
  implantologia: 'Implantología',
  ortodoncia: 'Ortodoncia',
  estetica: 'Carillas',
};
function normalizeTratamiento(raw) {
  if (!raw) return null;
  const s = String(raw).trim().toLowerCase();
  if (!s) return null;
  if (s.startsWith('implant')) return 'implantologia';
  if (s.startsWith('ortodon')) return 'ortodoncia';
  if (s.startsWith('estetic') || s.startsWith('estétic') || s.includes('carilla')) return 'estetica';
  return null;
}
function tratamientoLead(lead) {
  if (!lead) return null;
  const direct = normalizeTratamiento(lead.tratamiento);
  if (direct) return direct;
  const txt = `${lead.campaign_name || ''} ${lead.adset_name || ''}`.toLowerCase();
  if (/implant/.test(txt)) return 'implantologia';
  if (/ortodon|invisalign|bracket/.test(txt)) return 'ortodoncia';
  if (/carilla|est[eé]tic|dise[nñ]o de sonrisa/.test(txt)) return 'estetica';
  return null;
}

// Plataforma del lead: campo `plataforma` en Airtable (meta_ads / google_ads).
// Los leads históricos lo tienen vacío (todo era Meta antes de abrir Google),
// así que vacío cuenta como Meta. Solo "google_ads" cuenta como Google.
function plataformaLead(lead) {
  const p = lead && lead.plataforma != null ? String(lead.plataforma).trim().toLowerCase() : '';
  return (p === 'google_ads' || p === 'google') ? 'google' : 'meta';
}
const PLATAFORMA_LABEL = { meta: 'Meta Ads', google: 'Google Ads' };

export function periodRange(period) {
  const now = new Date();
  const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

  switch (period) {
    case 'week': {
      const day = now.getDay();
      const diff = day === 0 ? 6 : day - 1;
      const start = startOfDay(new Date(now.getTime() - diff * 86400000));
      return { start, end: now };
    }
    case 'month': {
      const start = new Date(now.getFullYear(), now.getMonth(), 1);
      return { start, end: now };
    }
    case 'last_month': {
      const start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const end = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59);
      return { start, end };
    }
    case 'last_90': {
      const start = startOfDay(new Date(now.getTime() - 90 * 86400000));
      return { start, end: now };
    }
    case 'enalia': {
      const start = fechaInicioEnalia ? startOfDay(new Date(fechaInicioEnalia)) : new Date(0);
      return { start, end: now };
    }
    default:
      return { start: new Date(0), end: now };
  }
}

const MES_ES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
function fmtCorto(d) {
  return d.getDate() + ' ' + MES_ES[d.getMonth()];
}
export function describePeriod(period) {
  const { start, end } = periodRange(period);
  switch (period) {
    case 'week':       return { label: 'Esta semana', rango: 'del ' + fmtCorto(start) + ' al ' + fmtCorto(end) };
    case 'month':      return { label: 'Este mes',    rango: fmtCorto(start) + ' — ' + fmtCorto(end) };
    case 'last_month': return { label: 'Mes pasado',  rango: fmtCorto(start) + ' — ' + fmtCorto(end) };
    case 'last_90':    return { label: 'Últimos 90 días', rango: 'del ' + fmtCorto(start) + ' al ' + fmtCorto(end) };
    case 'enalia':     return { label: 'Histórico Enalia', rango: 'desde ' + fmtCorto(start) + ' hasta ' + fmtCorto(end) };
    default:           return { label: '', rango: '' };
  }
}

function inRange(dateStr, range) {
  if (!dateStr) return false;
  const d = new Date(dateStr);
  return d >= range.start && d <= range.end;
}

function dedup(arr, idField) {
  const seen = new Set();
  return arr.filter((r) => {
    const id = r[idField];
    if (!id || typeof id !== 'string' || id.length < 5) return false;
    const clean = id.trim();
    if (seen.has(clean)) return false;
    seen.add(clean);
    return true;
  });
}

// Dedup con clave derivada, para tablas cuyo id primario viene vacío.
function dedupBy(arr, keyFn) {
  const seen = new Set();
  return arr.filter((r) => {
    const key = keyFn(r);
    if (!key) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const DEMO_PHONES = new Set([
  '+34699115267', '+34619847854', '+34666938719',
  '+34695505252', '+34661450694', '+34637381497',
  '34699115267', '34619847854', '34666938719',
  '34695505252', '34661450694', '34637381497',
  '699115267', '619847854', '666938719',
  '695505252', '661450694', '637381497',
]);

function isDemoPhone(phone) {
  if (!phone) return false;
  const digits = String(phone).replace(/[\s\-().+]/g, '');
  return DEMO_PHONES.has(digits) || DEMO_PHONES.has('+' + digits) || DEMO_PHONES.has(digits.slice(-9));
}

// Registros de PRUEBA: llamadas cargadas a mano para tests. Se marcan con un
// lead_id que empieza por "TEST-" (ej. "TEST-l:7100000186"). No deben contar en
// NINGUNA métrica de rendimiento ni aparecer en los listados de llamadas ni en
// las campañas; lo único donde sí suman es en los minutos/coste facturables,
// porque son minutos reales de la centralita.
function isTestRecord(rec) {
  const lid = rec && rec.lead_id != null ? String(rec.lead_id).trim() : '';
  return /^test-/i.test(lid);
}

const OBJECTION_MAP = [
  { category: 'Precio', patterns: ['precio', 'caro', 'coste', 'cost', 'dinero', 'presupuesto', 'financ', 'pagar', 'económic', 'barato', 'money'] },
  { category: 'No interesado', patterns: ['no interesa', 'no quiero', 'no necesit', 'no me interesa', 'not interested', 'sin interés'] },
  { category: 'Ya tiene dentista', patterns: ['dentista', 'ya tiene', 'ya tengo', 'otro doctor', 'ya voy', 'mi clínica'] },
  { category: 'Tiempo', patterns: ['tiempo', 'ocupad', 'agenda', 'horario', 'no puedo', 'busy', 'momento'] },
  { category: 'Ubicación', patterns: ['lejos', 'ubicación', 'ubicacion', 'distancia', 'zona', 'location', 'cerca'] },
  { category: 'Miedo / Indecisión', patterns: ['miedo', 'pensar', 'decidir', 'duda', 'segur', 'nervios', 'dolor', 'consultar'] },
  { category: 'No contesta', patterns: ['no contesta', 'voicemail', 'buzón', 'buzon', 'no answer', 'no responde', 'unreachable'] },
  { category: 'Callback', patterns: ['callback', 'llamar después', 'llamar despues', 'volver a llamar', 'call back', 'devolver'] },
  { category: 'Ya agendado', patterns: ['ya tiene cita', 'agendad', 'ya reserv', 'appointment'] },
  { category: 'Información', patterns: ['información', 'informacion', 'info', 'pregunta', 'saber más', 'detalles'] },
  { category: 'Salud / Médica', patterns: ['diabetes', 'diabetica', 'diabetico', 'salud', 'enfermedad', 'medicac', 'medicament', 'anticoagul', 'sintrom', 'quimio', 'cardiac', 'hipertens', 'embaraz', 'embarazada', 'oncolog', 'osteoporos', 'contraindicac'] },
];

// Una llamada se considera ATENDIDA cuando dura al menos 15 s (por debajo
// suele ser un ring corto o alguien que descuelga y cuelga sin hablar).
// Usada por metricas generales de llamadas: llamadasAtendidas, topCalls,
// objeciones, evolucion, etc.
const MIN_CONTACT_SECONDS = 15;
function fueAtendida(call) {
  return Number(call.duration_seconds) >= MIN_CONTACT_SECONDS;
}

// Regla mas estricta usada SOLO para "Leads Contactados" y el ratio
// "Agendamiento / Contactados": ademas de los 15 s, descarta llamadas cuyo
// outcome indica que no hubo conversacion real (contestador, numero
// equivocado, no descuelgan, buzon, ocupado). Todo lo demas (unknown,
// qualified, appointment_booked, callback_requested, not_interested,
// human_transfer y las filas sin outcome) sigue el umbral de duracion.
const NO_CONTACT_OUTCOMES = new Set([
  'no_answer',
  'wrong_number',
  'voicemail',
  'busy',
  'failed',
]);
function esContactoRealLead(call) {
  const outcome = String(call.call_outcome || '').trim().toLowerCase();
  if (NO_CONTACT_OUTCOMES.has(outcome)) return false;
  return Number(call.duration_seconds) >= MIN_CONTACT_SECONDS;
}

// Estado de asistencia. En esta base el select "verdad" es appointment_status
// (no attendance_status, que quedo como columna auxiliar). Aceptamos cualquier
// valor que empiece por "attend" (attended, attendance, Attended...) y como
// fallback el checkbox showed_up = true por si solo se marco esa columna.
// La escritura desde este dashboard siempre manda "attended".
function estadoAsistencia(appt) {
  const st = String(appt.appointment_status || appt.attendance_status || '').trim().toLowerCase();
  return st;
}
function asistioACita(appt) {
  const st = estadoAsistencia(appt);
  if (st.startsWith('attend') || st === 'asistio' || st === 'asistido') return true;
  if (appt.showed_up === true || appt.showed_up === 1 || appt.showed_up === 'true') return true;
  return false;
}

// Ausencia registrada explicitamente. Vacio no cuenta como no-show,
// va al bucket de "pendiente de confirmar".
function fueNoShow(appt) {
  const st = estadoAsistencia(appt);
  return st === 'no_show' || st === 'no-show' || st === 'noshow';
}

// Cita cuya fecha ya paso y aun no tiene estado definitivo. Sirve como
// "hay que confirmar en el CRM".
function pendienteConfirmar(appt, now) {
  const t = appt.appointment_start ? new Date(appt.appointment_start).getTime() : NaN;
  if (!Number.isFinite(t)) return false;
  if (t >= now) return false;
  return !asistioACita(appt) && !fueNoShow(appt);
}

// Horario de llamadas del sistema (Europa/Madrid). Fuera de esta ventana no se
// puede llamar, así que el delta lead→llamada no mide reacción sino la espera
// hasta el arranque del horario. Excluimos esos leads del "Tiempo Respuesta".
const BUSINESS_HOUR_START = 9;
const BUSINESS_HOUR_END = 21;
const TZ_HOUR_FMT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Madrid', hour: '2-digit', hour12: false,
});
function entryEnHorario(iso) {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return false;
  const h = parseInt(TZ_HOUR_FMT.format(new Date(t)), 10);
  return h >= BUSINESS_HOUR_START && h < BUSINESS_HOUR_END;
}

function normalizeObjection(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const lower = raw.toLowerCase().trim();
  if (!lower) return null;
  for (const { category, patterns } of OBJECTION_MAP) {
    if (patterns.some((p) => lower.includes(p))) return category;
  }
  return 'Otros';
}

function maskPhone(phone) {
  if (!phone) return '—';
  const digits = String(phone).replace(/\D/g, '');
  if (digits.length < 6) return phone;
  return `+34 XXX XXX ${digits.slice(-3)}`;
}

let _cache = null;
let _cacheTime = 0;
const CACHE_TTL = 30_000;

export async function fetchAirtableData(bustCache = false) {
  if (!bustCache && _cache && Date.now() - _cacheTime < CACHE_TTL) return _cache;

  const url = bustCache ? `/api/airtable?_t=${Date.now()}` : '/api/airtable';
  const res = await fetch(url);
  if (!res.ok) {
    const body = await res.text();
    throw new Error(`API error ${res.status}: ${body}`);
  }
  _cache = await res.json();
  _cacheTime = Date.now();
  return _cache;
}

export function invalidateCache() {
  _cache = null;
  _cacheTime = 0;
}

export function transformData(raw, clinicId, period, vista = 'activacion') {
  const range = periodRange(period);

  // Airtable arrastra filas totalmente vacías: sin lead_id no hay dato utilizable.
  const leads = (raw.leads || []).filter((l) => l.lead_id);

  // Indice por telefono: la centralita escribe MUCHAS llamadas sin lead_id
  // (aprox. 1 de cada 3) aunque el telefono SI corresponde a un lead conocido.
  // Sin recuperar esas llamadas, esos leads no cuentan como contactados ni
  // suman en los intentos por lead. Guardamos el primer lead por telefono.
  const phoneKey = (p) => {
    const g = String(p || '').replace(/\D/g, '');
    return g.length >= 9 ? g.slice(-9) : g;
  };
  const leadByPhone = new Map();
  leads.forEach((l) => {
    const k = phoneKey(l.phone);
    if (k && !leadByPhone.has(k)) leadByPhone.set(k, l);
  });

  // Base cruda de llamadas: solo excluimos las filas de metadata basura de
  // Airtable. Mantenemos las WEBCALLS (sin lead_id) para el conteo de minutos
  // facturables. Los demas calculos usan "calls", que exige poder atribuir la
  // llamada a un lead: por lead_id, o por telefono si el lead_id viene vacio.
  const allCallsRaw = dedupBy(
    (raw.calls || []).filter(
      (c) => !['call_outcome', 'last_objection', 'call outcome'].includes(c.call_id)
    ),
    (c) => c.call_id || c._recordId
  );
  // Excluimos las llamadas de prueba (lead_id "TEST-...") de "calls": así quedan
  // fuera de todas las métricas y listados. Siguen en allCallsRaw, que es lo que
  // usa el cálculo de minutos/coste facturable, por lo que sí suman en minutos.
  const calls = allCallsRaw.filter(
    (c) => !isTestRecord(c) && (c.lead_id || (c.phone && leadByPhone.has(phoneKey(c.phone))))
  );

  const appointments = dedupBy(
    (raw.appointments || []).filter((a) => {
      // Descartar appointments fantasma: sin lead_id NI appointment_id,
      // o con datos claramente incompletos (sin appointment_start ni patient_name).
      if (!a.lead_id && !a.appointment_id) return false;
      if (!a.appointment_start && !a.patient_name) return false;
      return true;
    }),
    (a) => a._recordId
  );

  const tasks = dedup(raw.call_tasks || [], 'task_id');

  const leadMap = new Map();
  leads.forEach((l) => {
    if (l.lead_id) leadMap.set(String(l.lead_id).trim(), l);
  });

  // Matching por lead_id (clave real del sistema, viene de Meta Ads) y, si no
  // resuelve, por telefono como respaldo.
  const resolveLead = (rec) => {
    const lid = rec.lead_id ? String(rec.lead_id).trim() : null;
    if (lid && leadMap.has(lid)) return leadMap.get(lid);
    const k = phoneKey(rec.phone);
    if (k && leadByPhone.has(k)) return leadByPhone.get(k);
    return null;
  };
  // Devuelve el lead_id canonico de un registro (llamada/cita), resolviendo
  // por telefono cuando el lead_id viene vacio.
  const resolveLeadId = (rec) => {
    const lead = resolveLead(rec);
    if (lead && lead.lead_id) return String(lead.lead_id).trim();
    return rec.lead_id ? String(rec.lead_id).trim() : null;
  };

  // Rellenamos el lead_id que falta en las llamadas usando el telefono, UNA
  // sola vez. Asi TODAS las metricas por lead (contactados, intentos por lead,
  // evolucion, historico) cuentan esas llamadas de forma coherente. Nunca
  // sobreescribimos un lead_id que ya venga informado.
  calls.forEach((c) => {
    if (!c.lead_id) {
      const lid = resolveLeadId(c);
      if (lid) c.lead_id = lid;
    }
  });

  const demoLeadIds = new Set();
  leads.forEach((l) => {
    if (l.lead_id && isDemoPhone(l.phone)) demoLeadIds.add(String(l.lead_id).trim());
  });

  // Un registro es demo si su propio teléfono lo es, o el del lead al que apunta.
  const isDemoRecord = (rec) => {
    if (isDemoPhone(rec.phone)) return true;
    const lead = resolveLead(rec);
    return lead ? isDemoPhone(lead.phone) : false;
  };

  const callLeadClinic = (call) => {
    const lead = resolveLead(call);
    return lead ? normalizeClinic(lead.preferred_clinic_id) : null;
  };

  // Leads marcados "solo mes, no historico": cuentan en su vista mensual
  // normal, pero se excluyen del total Histórico Enalia (period === 'enalia').
  // Son leads recuperados a mano que no deben inflar el total histórico.
  const excluirHistorico = period === 'enalia';
  const noHistoricoLeadIds = new Set();
  if (excluirHistorico) {
    leads.forEach((l) => {
      if (l.lead_id && (l.solo_mes_no_historico === true || l.solo_mes_no_historico === 1)) {
        noHistoricoLeadIds.add(String(l.lead_id).trim());
      }
    });
  }
  const esNoHistorico = (rec) => {
    if (noHistoricoLeadIds.size === 0) return false;
    const lid = resolveLeadId(rec);
    return lid ? noHistoricoLeadIds.has(lid) : false;
  };

  const filterLeads = (clinicId === 'general'
    ? leads
    : leads.filter((l) => normalizeClinic(l.preferred_clinic_id) === clinicId)
  ).filter((l) => !isDemoPhone(l.phone) && !noHistoricoLeadIds.has(String(l.lead_id).trim()));

  let periodLeads = filterLeads.filter((l) => inRange(leadDate(l), range));

  const allPeriodCalls = calls.filter((c) => {
    const date = c.started_at || c._createdTime;
    if (!inRange(date, range)) return false;
    if (esNoHistorico(c)) return false;
    if (clinicId === 'general') return true;
    return callLeadClinic(c) === clinicId;
  });

  let periodCalls = allPeriodCalls.filter((c) => !isDemoRecord(c));

  let periodAppts = appointments.filter((a) => {
    const lid = a.lead_id ? String(a.lead_id).trim() : null;
    if (lid && demoLeadIds.has(lid)) return false;
    if (lid && noHistoricoLeadIds.has(lid)) return false;
    if (isDemoPhone(a.phone)) return false;
    // Fallback robusto: created_at puede venir mal cargado (fecha futura o
    // cruzada con appointment_start). Priorizamos created_at solo si es
    // plausible, si no caemos al _createdTime del record.
    const nowMs = Date.now();
    const createdCustom = a.created_at ? new Date(a.created_at).getTime() : NaN;
    const dateField = (Number.isFinite(createdCustom) && createdCustom <= nowMs + 86400000)
      ? a.created_at
      : a._createdTime;
    if (!inRange(dateField, range)) return false;
    if (clinicId === 'general') return true;
    const apptClinic = normalizeClinic(a.clinic_id);
    if (apptClinic) return apptClinic === clinicId;
    const lead = lid ? leadMap.get(lid) : null;
    return lead ? normalizeClinic(lead.preferred_clinic_id) === clinicId : false;
  });

  const periodTasks = tasks.filter((t) => {
    const lid = t.lead_id ? String(t.lead_id).trim() : null;
    if (lid && demoLeadIds.has(lid)) return false;
    if (isDemoPhone(t.phone)) return false;
    if (!inRange(t.callback_at || t.created_at || t._createdTime, range)) return false;
    if (clinicId === 'general') return true;
    const tClinic = normalizeClinic(t.clinic_id);
    if (tClinic) return tClinic === clinicId;
    const lead = lid ? leadMap.get(lid) : null;
    return lead ? normalizeClinic(lead.preferred_clinic_id) === clinicId : false;
  });

  // Snapshot pre-vista: fuentes cross-vista para metricas de rescate/reactivacion,
  // que por definicion incluyen los previos aunque el user este en pestana activacion.
  const periodLeadsAll = periodLeads.slice();
  const periodApptsAll = periodAppts.slice();

  // --- Vista: separar previos de activación antes de computar métricas ---
  const _previosSet = new Set((leadsPreviosIds || []).map((id) => String(id).trim()));
  const _usaLista = _previosSet.size > 0;
  const _corteInicio = fechaInicioEnalia ? new Date(fechaInicioEnalia).getTime() : 0;
  const esPrevio = (l) => (_usaLista
    ? _previosSet.has(String(l.lead_id).trim())
    : new Date(leadDate(l)).getTime() < _corteInicio);

  const leadsPrevios = periodLeads.filter(esPrevio);
  const leadsActivacion = periodLeads.filter((l) => !esPrevio(l));
  const hayPrevios = leadsPrevios.length > 0;

  if (hayPrevios) {
    const prevIds = new Set(leadsPrevios.map((l) => String(l.lead_id).trim()));
    if (vista === 'previos') {
      periodLeads = leadsPrevios;
      periodCalls = periodCalls.filter((c) => {
        const lid = c.lead_id ? String(c.lead_id).trim() : null;
        return lid && prevIds.has(lid);
      });
      periodAppts = periodAppts.filter((a) => {
        const lid = a.lead_id ? String(a.lead_id).trim() : null;
        return lid && prevIds.has(lid);
      });
    } else {
      periodLeads = leadsActivacion;
      periodCalls = periodCalls.filter((c) => {
        const lid = c.lead_id ? String(c.lead_id).trim() : null;
        if (!lid) return true;
        return !prevIds.has(lid);
      });
      periodAppts = periodAppts.filter((a) => {
        const lid = a.lead_id ? String(a.lead_id).trim() : null;
        return !lid || !prevIds.has(lid);
      });
    }
  }

  // Distinguimos intento de llamada (marcamos) de contacto real (descuelgan).
  // contactedLeadIds usa la regla general (>=15 s) — sirve para campanas,
  // leadsRecientes, evolucion, etc. sin cambiar su semantica historica.
  const dialedLeadIds = new Set();
  const contactedLeadIds = new Set();
  // Set aparte con la regla estricta (excluye contestador/wrong_number/etc.)
  // exclusivamente para el KPI "Leads Contactados" y su ratio derivado.
  const contactadosEstrictoLeadIds = new Set();
  periodCalls.forEach((c) => {
    const lid = resolveLeadId(c);
    if (!lid) return;
    dialedLeadIds.add(lid);
    if (fueAtendida(c)) contactedLeadIds.add(lid);
    if (esContactoRealLead(c)) contactadosEstrictoLeadIds.add(lid);
  });

  // Un lead cuenta como CONTACTADO si tiene al menos una llamada valida del
  // periodo (regla estricta) O si tiene una cita del periodo. Esto ultimo
  // cubre los casos manuales: cuando la asistente agenda directamente en
  // Airtable sin registrar la llamada, el lead SI hubo contacto humano y no
  // debe quedarse fuera del denominador de "agendamiento / contactados".
  const periodApptLeadIds = new Set();
  periodAppts.forEach((a) => {
    if (a.lead_id) periodApptLeadIds.add(String(a.lead_id).trim());
  });
  const totalLeads = periodLeads.length;
  const leadsContactados = periodLeads.filter((l) => {
    const lid = String(l.lead_id).trim();
    return contactadosEstrictoLeadIds.has(lid) || periodApptLeadIds.has(lid);
  }).length;
  // Leads del periodo con al menos una cita nueva. Se usa como numerador del
  // ratio "Agendamiento / Contactados" para garantizar que nunca supere el
  // 100 % (un lead puede tener varias citas; no debe contarse mas de una vez).
  const leadsAgendadosNuevos = periodLeads.filter((l) =>
    periodApptLeadIds.has(String(l.lead_id).trim())
  ).length;
  const leadsLlamados = periodLeads.filter((l) =>
    dialedLeadIds.has(String(l.lead_id).trim())
  ).length;
  const totalLlamadas = periodCalls.length;
  const llamadasAtendidas = periodCalls.filter(fueAtendida).length;

  // --- Split llamadas nuevas vs reintentos ---
  // Universo: TODAS las llamadas facturables del periodo (nuevas + previas +
  // sin_lead, sin demo). Vista activa NO filtra este calculo — reactivacion
  // es cross-vista por definicion.
  // Nueva = llamada del periodo cuyo lead entro en el periodo.
  // Reintento = llamada del periodo a un lead cuya entrada es anterior al
  //             inicio del periodo (rescate / seguimiento / callback / campana
  //             previa). Todo lo viejo cuenta como reactivacion.
  const periodLeadIdSet = new Set(periodLeads.map((l) => String(l.lead_id).trim()));
  const previosFijosSet = new Set((leadsPreviosIds || []).map((id) => String(id).trim()));
  const rangeStartMs = range.start.getTime();
  let llamadasNuevas = 0;
  let llamadasReintento = 0;
  const leadsReintentoSet = new Set();
  const reintentosPorFecha = new Map(); // yyyy-mm-dd -> count
  const callsForRetry = allPeriodCalls.filter((c) => !isDemoRecord(c));
  callsForRetry.forEach((c) => {
    const lid = c.lead_id ? String(c.lead_id).trim() : null;
    if (!lid) return;
    if (periodLeadIdSet.has(lid)) {
      llamadasNuevas += 1;
      return;
    }
    // Este lead NO esta en periodLeads. Puede ser: (a) previo fijo, (b) lead
    // viejo (entro antes del rangeStart) o (c) desconocido (sin registro).
    // (a) y (b) => reactivacion. (c) => se ignora.
    const lead = leadMap.get(lid);
    const entryMs = lead ? new Date(leadDate(lead)).getTime() : NaN;
    const esViejo = previosFijosSet.has(lid) || (Number.isFinite(entryMs) && entryMs < rangeStartMs);
    if (esViejo) {
      llamadasReintento += 1;
      leadsReintentoSet.add(lid);
      const t = c.started_at || c._createdTime;
      if (t) {
        const d = new Date(t);
        const key = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
        reintentosPorFecha.set(key, (reintentosPorFecha.get(key) || 0) + 1);
      }
    }
  });
  const leadsConReintento = leadsReintentoSet.size;
  const intentosPorLeadNuevo = periodLeads.length > 0
    ? parseFloat((llamadasNuevas / periodLeads.length).toFixed(2))
    : null;
  const reintentosPorLead = leadsConReintento > 0
    ? parseFloat((llamadasReintento / leadsConReintento).toFixed(2))
    : null;

  // Agendadas: conteo directo de la tabla appointments.
  // El set de lead_ids se mantiene para marcar status de leads en otras partes.
  const agendadaLeadIds = new Set();
  periodAppts.forEach((a) => {
    if (a.lead_id) agendadaLeadIds.add(String(a.lead_id).trim());
  });
  periodLeads.forEach((l) => {
    const st = l.status;
    if (st && typeof st === 'string' && /agendad|cita|appointment|scheduled/.test(st.toLowerCase())) {
      agendadaLeadIds.add(String(l.lead_id).trim());
    }
  });
  // citasAgendadas y desglose nuevas/rescate se computan SIEMPRE desde el
  // snapshot cross-vista: el rescate es por definicion citas de leads que
  // entraron antes del periodo — no depende de la pestana activa.
  const citasAgendadas = periodApptsAll.length;
  const nuevasLeadIds = new Set(periodLeadsAll.map((l) => String(l.lead_id).trim()));
  const citasNuevas = periodApptsAll.filter((a) => {
    const lid = a.lead_id ? String(a.lead_id).trim() : null;
    return lid && nuevasLeadIds.has(lid);
  }).length;
  const citasRescate = citasAgendadas - citasNuevas;

  // --- Asistencia (shows / no-shows) ---
  // OJO: la asistencia se mide por la FECHA REAL de la cita (appointment_start),
  // NO por cuando se agendo (created_at). Una cita agendada en septiembre que
  // ocurre en octubre es asistencia de OCTUBRE; una agendada en octubre para
  // noviembre todavia no es ni asistio ni no-show. Ademas solo contamos las
  // citas cuya fecha YA paso: las futuras siguen "pendientes de confirmar".
  // Es cross-vista (no depende de activacion/previos), igual que citasAgendadas.
  const ahoraAsistMs = Date.now();
  const apptPerteneceClinica = (a) => {
    if (clinicId === 'general') return true;
    const apptClinic = normalizeClinic(a.clinic_id);
    if (apptClinic) return apptClinic === clinicId;
    const lid = a.lead_id ? String(a.lead_id).trim() : null;
    const lead = lid ? leadMap.get(lid) : null;
    return lead ? normalizeClinic(lead.preferred_clinic_id) === clinicId : false;
  };
  const asistenciaAppts = appointments.filter((a) => {
    const lid = a.lead_id ? String(a.lead_id).trim() : null;
    if (lid && demoLeadIds.has(lid)) return false;
    if (lid && noHistoricoLeadIds.has(lid)) return false;
    if (isDemoPhone(a.phone)) return false;
    if (!a.appointment_start) return false;
    const t = new Date(a.appointment_start).getTime();
    if (!Number.isFinite(t) || t > ahoraAsistMs) return false; // solo citas ya pasadas
    if (!inRange(a.appointment_start, range)) return false;
    return apptPerteneceClinica(a);
  });

  const citasAsistidas = asistenciaAppts.filter(asistioACita).length;
  const citasNoShow = asistenciaAppts.filter(fueNoShow).length;

  // Lista detallada de asistencias/ausencias del periodo para el bloque
  // de "Asistencias" del dashboard (por fecha real de cita, ya pasadas).
  const asistenciasRecientes = asistenciaAppts
    .filter((a) => asistioACita(a) || fueNoShow(a))
    .map((a) => {
      const lid = a.lead_id ? String(a.lead_id).trim() : null;
      const lead = lid ? leadMap.get(lid) : null;
      const clinicKey = normalizeClinic(a.clinic_id)
        || (lead ? normalizeClinic(lead.preferred_clinic_id) : null)
        || 'otras';
      return {
        recordId: a._recordId,
        leadId: lid,
        nombre: a.patient_name || lead?.full_name || 'Sin nombre',
        clinicKey,
        clinicRaw: a.clinic_id || lead?.preferred_clinic_id || null,
        appointmentStart: a.appointment_start || null,
        phone: a.phone || lead?.phone || null,
        estado: asistioACita(a) ? 'attended' : 'no_show',
      };
    })
    .sort((a, b) => {
      const ta = a.appointmentStart ? new Date(a.appointmentStart).getTime() : 0;
      const tb = b.appointmentStart ? new Date(b.appointmentStart).getTime() : 0;
      return tb - ta;
    });
  // Base para % ausencia: solo citas ya confirmadas (asistio o no-show).
  const citasConfirmadas = citasAsistidas + citasNoShow;
  const tasaNoShow = citasConfirmadas > 0
    ? parseFloat(((citasNoShow / citasConfirmadas) * 100).toFixed(1))
    : null;

  // Distribución "agendado en la N-ésima llamada".
  // Universo: primera cita del periodo por lead.
  // Para cada lead con cita, contamos las llamadas del sistema (todas, no demo,
  // contestadores y 0:00 incluidos) cuyo started_at es <= created_at de la cita
  // (con 1h de margen por desfases de reloj). Buckets: 1, 2, 3, 4, 5, "+5".
  const agendamientoPorIntentoBuckets = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0, 8: 0, 9: 0, 10: 0, '11+': 0 };
  const callsPorLead = new Map();
  calls.forEach((c) => {
    if (!c.lead_id) return;
    if (isDemoRecord(c)) return;
    const lid = String(c.lead_id).trim();
    const t = new Date(c.started_at || c._createdTime).getTime();
    if (!Number.isFinite(t)) return;
    if (!callsPorLead.has(lid)) callsPorLead.set(lid, []);
    callsPorLead.get(lid).push(t);
  });
  callsPorLead.forEach((arr) => arr.sort((a, b) => a - b));

  const primeraCitaPorLead = new Map();
  periodAppts.forEach((a) => {
    const lid = a.lead_id ? String(a.lead_id).trim() : null;
    if (!lid) return;
    const t = new Date(a.created_at || a._createdTime).getTime();
    if (!Number.isFinite(t)) return;
    const prev = primeraCitaPorLead.get(lid);
    if (prev === undefined || t < prev) primeraCitaPorLead.set(lid, t);
  });

  const HOUR_MS = 60 * 60 * 1000;
  let agendadosSinLlamada = 0;
  primeraCitaPorLead.forEach((tCita, lid) => {
    const llamadasDelLead = callsPorLead.get(lid) || [];
    const n = llamadasDelLead.filter((t) => t <= tCita + HOUR_MS).length;
    if (n === 0) {
      agendadosSinLlamada += 1;
      agendamientoPorIntentoBuckets[1] += 1;
      return;
    }
    const key = n >= 11 ? '11+' : String(n);
    agendamientoPorIntentoBuckets[key] += 1;
  });
  const agendamientoPorIntento = {
    buckets: agendamientoPorIntentoBuckets,
    total: primeraCitaPorLead.size,
    sinLlamada: agendadosSinLlamada,
  };

  // --- Experimento: llamada en fin de semana ---
  // Leads del periodo que marcaron en el formulario que aceptan ser llamados
  // en fin de semana / fuera de horario. A estos solo se les hace la PRIMERA
  // llamada en fin de semana; los reintentos van en horario normal.
  // Medimos: cuantos aceptan, cuantos de esos agendan, y de los agendados
  // cuantos cerraron en esa primera llamada de fin de semana.
  const finSemanaLeadsArr = periodLeads.filter((l) => l.acepta_llamada_fin_semana === true);
  const finSemanaAceptan = finSemanaLeadsArr.length;
  let finSemanaAgendados = 0;
  let finSemanaPrimera = 0;
  finSemanaLeadsArr.forEach((l) => {
    const lid = String(l.lead_id).trim();
    const tCita = primeraCitaPorLead.get(lid);
    if (tCita === undefined) return; // sin cita
    finSemanaAgendados += 1;
    const llamadasDelLead = callsPorLead.get(lid) || [];
    const n = llamadasDelLead.filter((t) => t <= tCita + HOUR_MS).length;
    if (n <= 1) finSemanaPrimera += 1; // cerrada en la 1a llamada (la de finde)
  });

  // Minutos y coste facturables: cuenta TODAS las llamadas de la centralita
  // del periodo (nuevas, previas, salientes), EXCEPTO las demo internas y
  // webcalls con telefono de prueba, que se descartan tanto en el conteo
  // como en el coste.
  const billableCalls = allCallsRaw.filter((c) => {
    const date = c.started_at || c._createdTime;
    if (!inRange(date, range)) return false;
    if (isDemoRecord(c)) return false;
    if (clinicId === 'general') return true;
    return callLeadClinic(c) === clinicId; // requiere lead_id => webcalls quedan fuera
  });
  const costSeconds = billableCalls.reduce((s, c) => s + (Number(c.duration_seconds) || 0), 0);
  const callMinutes = parseFloat((costSeconds / 60).toFixed(1));
  const costeLlamadas = parseFloat(((costSeconds / 60) * defaultConfig.costePorMinuto).toFixed(2));
  // Total de llamadas facturables del periodo (incluye webcalls sin lead_id).
  // Es el numero que ve el cliente en la factura de la centralita. periodCalls
  // solo cuenta las que tienen lead_id, por eso "Llamadas a leads entrantes"
  // puede salir mucho menor que este total.
  const totalLlamadasFacturables = billableCalls.length;
  const tiempoContactoMin = billableCalls.length > 0
    ? parseFloat(((costSeconds / 60) / billableCalls.length).toFixed(1))
    : 0;

  // Tiempo de respuesta: minutos desde que entra el lead hasta su primera llamada.
  // Se une por lead_id, la clave real del sistema.
  const firstCallByLead = new Map();
  periodCalls.forEach((c) => {
    const t = new Date(c.started_at || c._createdTime).getTime();
    if (!Number.isFinite(t)) return;
    const lid = String(c.lead_id).trim();
    const prev = firstCallByLead.get(lid);
    if (prev === undefined || t < prev) firstCallByLead.set(lid, t);
  });

  const MAX_RESPONSE_SEG = 24 * 60 * 60;
  const responseDeltas = [];
  if (vista !== 'previos') {
    periodLeads.forEach((l) => {
      if (!entryEnHorario(leadDate(l))) return;
      const leadT = new Date(leadDate(l)).getTime();
      const callT = firstCallByLead.get(String(l.lead_id).trim());
      if (!Number.isFinite(leadT) || callT === undefined) return;
      const deltaSeg = (callT - leadT) / 1000;
      if (deltaSeg >= 0 && deltaSeg <= MAX_RESPONSE_SEG) responseDeltas.push(deltaSeg);
    });
  }

  // Valor fijo por decision de negocio: el calculo real se inflaba porque
  // muchos leads entran de noche/fuera de horario y la primera llamada sale
  // al abrir el horario, dando medianas absurdas (p.ej. 1433 min). Hasta que
  // el dato sea fiable (lead_id completo en calls + ventana horaria afinada)
  // mostramos 37 s fijo. El calculo de arriba se mantiene pero no se usa.
  const tiempoRespuestaSeg = 37;

  const prevRange = computePrevRange(period);
  const prevLeads = filterLeads.filter((l) => inRange(leadDate(l), prevRange));
  const leadsDelta = prevLeads.length > 0 && totalLeads > 0
    ? Math.round(((totalLeads - prevLeads.length) / prevLeads.length) * 100)
    : null;

  // Clínica de una cita: la propia del registro y, si falta, la del lead.
  const apptClinicKey = (a) => {
    const ac = normalizeClinic(a.clinic_id);
    if (ac) return ac;
    const lid = a.lead_id ? String(a.lead_id).trim() : null;
    const lead = lid ? leadMap.get(lid) : null;
    return lead ? normalizeClinic(lead.preferred_clinic_id) : null;
  };

  let porClinica = null;
  if (clinicId === 'general') {
    const clinicIds = ['triana', 'los_palacios', 'san_jose'];
    porClinica = {};
    const keyMap = { triana: 'triana', los_palacios: 'losPalacios', san_jose: 'sanJose' };
    clinicIds.forEach((cid) => {
      const clinicLeads = periodLeads.filter((l) => normalizeClinic(l.preferred_clinic_id) === cid);
      const cCitas = periodAppts.filter((a) => apptClinicKey(a) === cid).length;
      // Asistencias / ausencias: cruzamos las citas ya pasadas (asistenciaAppts)
      // de vuelta a su clínica para marcar quién de verdad acudió.
      const clinicAsist = asistenciaAppts.filter((a) => apptClinicKey(a) === cid);
      const asistencias = clinicAsist.filter(asistioACita).length;
      const ausencias = clinicAsist.filter(fueNoShow).length;
      const confirmadas = asistencias + ausencias;
      const tasaAsistencia = confirmadas > 0
        ? parseFloat(((asistencias / confirmadas) * 100).toFixed(1))
        : null;
      porClinica[keyMap[cid]] = { leads: clinicLeads.length, citas: cCitas, asistencias, ausencias, tasaAsistencia };
    });
  }

  // Ausencias por tratamiento (implantología / ortodoncia / carillas): cruzamos
  // las citas ya pasadas con el tratamiento del lead, para ver a qué tipo de
  // tratamiento se falta más. Respeta el filtro de clínica activo.
  const ausenciasPorTratamiento = TRATAMIENTOS.map((k) => ({
    key: k, label: TRATAMIENTO_LABEL[k], asistencias: 0, ausencias: 0,
  }));
  const tratIndex = { implantologia: 0, ortodoncia: 1, estetica: 2 };
  asistenciaAppts.forEach((a) => {
    const lid = a.lead_id ? String(a.lead_id).trim() : null;
    const lead = lid ? leadMap.get(lid) : null;
    const t = tratamientoLead(lead);
    if (t == null || tratIndex[t] === undefined) return;
    const o = ausenciasPorTratamiento[tratIndex[t]];
    if (asistioACita(a)) o.asistencias += 1;
    else if (fueNoShow(a)) o.ausencias += 1;
  });
  ausenciasPorTratamiento.forEach((o) => {
    const conf = o.asistencias + o.ausencias;
    o.confirmadas = conf;
    o.tasaAusencia = conf > 0 ? parseFloat(((o.ausencias / conf) * 100).toFixed(1)) : null;
  });

  const evolucion = buildEvolution(periodLeads, periodCalls, periodAppts, range, leadMap, agendadaLeadIds);

  // Objeciones: se agrupan por categoría pero se conserva el texto literal
  // que dijo cada persona, para poder desplegar el detalle.
  const objMap = {};
  const addObjecion = (textoCrudo, nombre, fecha, detalle) => {
    if (!textoCrudo || typeof textoCrudo !== 'string' || !textoCrudo.trim()) return;
    const texto = textoCrudo.trim();
    const label = normalizeObjection(texto) === 'Otros' ? texto : normalizeObjection(texto);
    if (!objMap[label]) objMap[label] = { label, count: 0, detalles: [] };
    objMap[label].count += 1;
    objMap[label].detalles.push({ nombre, fecha, texto, ...detalle });
  };

  const callsForObjeciones = allPeriodCalls.filter((c) => !isDemoRecord(c));
  callsForObjeciones.forEach((c) => {
    const lead = resolveLead(c);
    addObjecion(c.main_objection, c.full_name || lead?.full_name || '—',
      c.started_at ? new Date(c.started_at).toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—',
      {
        resumen: c.summary || null,
        recordingUrl: c.recording_url || null,
        duracion: Number(c.duration_seconds) || 0,
        atendida: fueAtendida(c),
        outcome: c.call_outcome || null,
      });
  });
  periodLeads.forEach((l) => {
    addObjecion(l.main_objection, l.full_name || '—',
      new Date(leadDate(l)).toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit' }),
      { resumen: null, recordingUrl: null, duracion: 0, atendida: null, outcome: null });
  });

  const totalObj = Object.values(objMap).reduce((a, o) => a + o.count, 0) || 1;
  const objeciones = Object.values(objMap)
    .sort((a, b) => b.count - a.count)
    .map((o) => ({ ...o, pct: Math.round((o.count / totalObj) * 100) }));

  const campMap = {};
  const nuevaCampania = (camp, ad) => ({ campaña: camp, anuncio: ad, leads: 0, llamados: 0, contactados: 0, citas: 0, asistencias: 0, tratCount: { implantologia: 0, ortodoncia: 0, estetica: 0 }, platCount: { meta: 0, google: 0 }, detalles: [] });
  periodLeads.forEach((l) => {
    const camp = l.campaign_name || 'Sin campaña';
    const ad = l.adset_name || 'Sin anuncio';
    const key = `${camp}|||${ad}`;
    if (!campMap[key]) campMap[key] = nuevaCampania(camp, ad);
    const lid = String(l.lead_id).trim();
    const tl = tratamientoLead(l);
    if (tl && campMap[key].tratCount[tl] !== undefined) campMap[key].tratCount[tl] += 1;
    campMap[key].platCount[plataformaLead(l)] += 1;
    const agendado = agendadaLeadIds.has(lid);
    const llamado = dialedLeadIds.has(lid) || agendado;
    // Un lead con cita SIEMPRE cuenta como contactado (se habló con él para
    // agendar), aunque no haya una llamada >=15 s registrada. Asi nunca salen
    // mas citas que contactados en la tabla de campañas.
    const contactado = contactedLeadIds.has(lid) || agendado;
    campMap[key].leads++;
    if (llamado) campMap[key].llamados++;
    if (contactado) campMap[key].contactados++;
    if (agendado) campMap[key].citas++;
    campMap[key].detalles.push({
      nombre: l.full_name || '—',
      fecha: new Date(leadDate(l)).toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit' }),
      clinica: l.preferred_clinic_id || '—',
      llamado,
      contactado,
      agendado,
      estado: agendado ? 'Agendado' : contactado ? 'Contactado' : 'Sin respuesta',
    });
  });
  // Asistencias por campaña: cruzamos de vuelta cada cita ya pasada a la que se
  // acudió (asistenciaAppts) con la campaña por la que entró el lead, AUNQUE el
  // lead entrara en un mes anterior y su cita caiga en este periodo. Así la suma
  // de asistencias de las campañas cuadra con el bloque de asistencia (que cuenta
  // por fecha de cita). Si esa campaña aún no tiene fila en el periodo, la creamos.
  asistenciaAppts.forEach((a) => {
    if (!asistioACita(a)) return;
    const lead = resolveLead(a);
    if (!lead) return; // sin lead resoluble no se puede atribuir a una campaña
    const camp = lead.campaign_name || 'Sin campaña';
    const ad = lead.adset_name || 'Sin anuncio';
    const key = `${camp}|||${ad}`;
    if (!campMap[key]) {
      campMap[key] = nuevaCampania(camp, ad);
      const tl = tratamientoLead(lead);
      if (tl && campMap[key].tratCount[tl] !== undefined) campMap[key].tratCount[tl] += 1;
      campMap[key].platCount[plataformaLead(lead)] += 1;
    }
    campMap[key].asistencias += 1;
  });

  // Tratamiento dominante de cada campaña: el más frecuente entre sus leads
  // (implantologia / ortodoncia / estetica). Sirve para agrupar la tabla de
  // campañas en desplegables por tratamiento.
  const campanas = Object.values(campMap)
    .map((c) => {
      const tc = c.tratCount || {};
      let tratamiento = null;
      let best = 0;
      for (const k of ['implantologia', 'ortodoncia', 'estetica']) {
        if ((tc[k] || 0) > best) { best = tc[k]; tratamiento = k; }
      }
      const pc = c.platCount || {};
      const plataforma = (pc.google || 0) > (pc.meta || 0) ? 'google' : 'meta';
      const { tratCount, platCount, ...rest } = c;
      return { ...rest, tratamiento, plataforma, conv: c.leads > 0 ? parseFloat(((c.citas / c.leads) * 100).toFixed(1)) : 0 };
    })
    .sort((a, b) => b.citas - a.citas);

  // Comparativa Meta vs Google: intención de agendamiento (citas/leads) y de
  // asistencia (asistió / citas confirmadas) por plataforma, sobre los leads del
  // periodo. Las asistencias/ausencias se cruzan por la cita ya pasada (mismo
  // criterio que el bloque de asistencia).
  const comparativaBase = { meta: { leads: 0, citas: 0, asistencias: 0, ausencias: 0 }, google: { leads: 0, citas: 0, asistencias: 0, ausencias: 0 } };
  periodLeads.forEach((l) => {
    const p = plataformaLead(l);
    comparativaBase[p].leads += 1;
    if (agendadaLeadIds.has(String(l.lead_id).trim())) comparativaBase[p].citas += 1;
  });
  asistenciaAppts.forEach((a) => {
    const lead = resolveLead(a);
    if (!lead) return;
    const p = plataformaLead(lead);
    if (asistioACita(a)) comparativaBase[p].asistencias += 1;
    else if (fueNoShow(a)) comparativaBase[p].ausencias += 1;
  });
  const comparativaPlataformas = ['meta', 'google'].map((p) => {
    const b = comparativaBase[p];
    const confirmadas = b.asistencias + b.ausencias;
    return {
      key: p,
      label: PLATAFORMA_LABEL[p],
      leads: b.leads,
      citas: b.citas,
      asistencias: b.asistencias,
      ausencias: b.ausencias,
      tasaAgendamiento: b.leads > 0 ? parseFloat(((b.citas / b.leads) * 100).toFixed(1)) : null,
      tasaAsistencia: confirmadas > 0 ? parseFloat(((b.asistencias / confirmadas) * 100).toFixed(1)) : null,
    };
  });

  const segmentos = { hayPrevios };

  const recentLeads = [...periodLeads]
    .sort((a, b) => new Date(leadDate(b)) - new Date(leadDate(a)))
    .slice(0, 10);
  const leadsRecientes = recentLeads.map((l) => {
    const lid = String(l.lead_id).trim();
    const hasCalls = contactedLeadIds.has(lid);
    const leadAppts = periodAppts.filter((a) => a.lead_id && String(a.lead_id).trim() === lid);
    const lastAppt = leadAppts.length > 0 ? leadAppts[leadAppts.length - 1] : null;
    const leadCalls = periodCalls.filter((c) => c.lead_id && String(c.lead_id).trim() === lid);
    const lastCall = leadCalls.length > 0 ? leadCalls[leadCalls.length - 1] : null;

    let status = 'nuevo';
    if (agendadaLeadIds.has(lid)) status = 'agendado';
    else if (l.callback_needed) status = 'callback';
    else if (hasCalls) status = 'contactado';

    const cita = lastAppt?.appointment_start
      ? new Date(lastAppt.appointment_start).toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
      : null;

    return {
      nombre: l.full_name || '—',
      telefono: maskPhone(l.phone),
      status,
      score: null,
      anuncio: l.adset_name || l.campaign_name || '—',
      cita,
      objection: lastCall?.main_objection || l.main_objection || null,
      summary: lastCall?.summary || null,
    };
  });

  const callbacks = periodTasks
    .filter((t) => t.task_status !== 'completed' && t.task_status !== 'cancelled')
    .sort((a, b) => new Date(a.callback_at || 0) - new Date(b.callback_at || 0))
    .slice(0, 5)
    .map((t) => ({
      nombre: t.full_name || '—',
      telefono: maskPhone(t.phone),
      hora: t.callback_at
        ? new Date(t.callback_at).toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
        : '—',
      motivo: t.callback_reason || '—',
    }));

  // periodCalls ya viene sin llamadas demo (isDemoRecord).
  const rated = periodCalls.filter((c) => c.calificacion && Number(c.calificacion) > 0);
  const valoracionMedia = rated.length > 0
    ? parseFloat((rated.reduce((s, c) => s + Number(c.calificacion), 0) / rated.length).toFixed(1))
    : null;

  // Solo llamadas con algo que enseñar: grabación o resumen, y que se atendieran.
  const llamadasUtiles = periodCalls.filter(
    (c) => fueAtendida(c) && (c.recording_url || c.summary)
  );
  const esAgendada = (c) => agendadaLeadIds.has(String(c.lead_id).trim());

  // Se priorizan las de leads agendados, pero se reservan huecos para el resto
  // para que no parezca que solo enseñamos lo que salió bien.
  const MAX_LLAMADAS = 5;
  const MIN_NO_AGENDADAS = 2;
  const orden = (a, b) => {
    const r = (Number(b.calificacion) || 0) - (Number(a.calificacion) || 0);
    if (r !== 0) return r;
    return new Date(b.started_at || 0) - new Date(a.started_at || 0);
  };
  const conCita = llamadasUtiles.filter(esAgendada).sort(orden);
  const sinCita = llamadasUtiles.filter((c) => !esAgendada(c)).sort(orden);
  const huecoAgendadas = Math.max(0, MAX_LLAMADAS - Math.min(MIN_NO_AGENDADAS, sinCita.length));
  const seleccion = [
    ...conCita.slice(0, huecoAgendadas),
    ...sinCita.slice(0, MAX_LLAMADAS - Math.min(conCita.length, huecoAgendadas)),
  ].slice(0, MAX_LLAMADAS);

  const topCalls = seleccion
    .map((c) => {
      const lead = resolveLead(c);
      return {
        nombre: c.full_name || lead?.full_name || '—',
        calificacion: c.calificacion ? Number(c.calificacion) : null,
        duracion: Number(c.duration_seconds) || 0,
        fecha: c.started_at
          ? new Date(c.started_at).toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit' })
          : '—',
        resumen: c.summary || null,
        recordingUrl: c.recording_url || null,
        outcome: c.call_outcome || null,
        agendado: esAgendada(c),
      };
    });

  const NOW_MS = Date.now();
  const pendientesRaw = appointments.filter((a) => {
    const lid = a.lead_id ? String(a.lead_id).trim() : null;
    if (lid && demoLeadIds.has(lid)) return false;
    if (isDemoPhone(a.phone)) return false;
    if (!pendienteConfirmar(a, NOW_MS)) return false;
    if (clinicId === 'general') return true;
    const ac = normalizeClinic(a.clinic_id);
    if (ac) return ac === clinicId;
    const lead = lid ? leadMap.get(lid) : null;
    return lead ? normalizeClinic(lead.preferred_clinic_id) === clinicId : false;
  });
  const citasPendientesConfirmar = pendientesRaw
    .sort((a, b) => new Date(b.appointment_start) - new Date(a.appointment_start))
    .map((a) => {
      const lid = a.lead_id ? String(a.lead_id).trim() : null;
      const lead = lid ? leadMap.get(lid) : null;
      const clinicKey = normalizeClinic(a.clinic_id)
        || (lead ? normalizeClinic(lead.preferred_clinic_id) : null)
        || 'otras';
      return {
        recordId: a._recordId,
        appointmentId: a.appointment_id || null,
        leadId: lid,
        nombre: a.patient_name || lead?.full_name || 'Sin nombre',
        clinicKey,
        clinicRaw: a.clinic_id || lead?.preferred_clinic_id || null,
        tratamiento: a.appointment_status || null,
        appointmentStart: a.appointment_start || null,
        phone: a.phone || lead?.phone || null,
        appointmentStatus: a.appointment_status || null,
        attendanceStatus: a.attendance_status || null,
        confirmo: a.confirmo || null,
        recordatorioCanal: a.recordatorio_canal || null,
        semaforo: a.semaforo || null,
        motivoGestion: a.motivo_gestion || null,
        uid: a.uid || null,
        rescheduleUrl: a.uid ? `https://cal.com/reschedule/${String(a.uid).trim()}` : null,
      };
    });

  // Próximas citas: las que AÚN NO han pasado (fecha futura) y no están
  // canceladas. Aquí viven los recordatorios: mostramos si el lead ha confirmado
  // (confirmo si/no/no_preguntado) y por qué canal (WhatsApp o llamada).
  const citasProximas = appointments
    .filter((a) => {
      const lid = a.lead_id ? String(a.lead_id).trim() : null;
      if (lid && demoLeadIds.has(lid)) return false;
      if (isDemoPhone(a.phone)) return false;
      if (!a.appointment_start) return false;
      const t = new Date(a.appointment_start).getTime();
      if (!Number.isFinite(t) || t <= NOW_MS) return false; // solo futuras
      const st = String(a.appointment_status || '').trim().toLowerCase();
      if (st === 'cancelled' || st === 'cancelada') return false;
      if (clinicId === 'general') return true;
      const ac = normalizeClinic(a.clinic_id);
      if (ac) return ac === clinicId;
      const lead = lid ? leadMap.get(lid) : null;
      return lead ? normalizeClinic(lead.preferred_clinic_id) === clinicId : false;
    })
    .sort((a, b) => new Date(a.appointment_start) - new Date(b.appointment_start))
    .map((a) => {
      const lid = a.lead_id ? String(a.lead_id).trim() : null;
      const lead = lid ? leadMap.get(lid) : null;
      const clinicKey = normalizeClinic(a.clinic_id)
        || (lead ? normalizeClinic(lead.preferred_clinic_id) : null)
        || 'otras';
      return {
        recordId: a._recordId,
        appointmentId: a.appointment_id || null,
        leadId: lid,
        nombre: a.patient_name || lead?.full_name || 'Sin nombre',
        clinicKey,
        clinicRaw: a.clinic_id || lead?.preferred_clinic_id || null,
        appointmentStart: a.appointment_start || null,
        phone: a.phone || lead?.phone || null,
        confirmo: a.confirmo || null,
        recordatorioCanal: a.recordatorio_canal || null,
        semaforo: a.semaforo || null,
        motivoGestion: a.motivo_gestion || null,
        uid: a.uid || null,
        rescheduleUrl: a.uid ? `https://cal.com/reschedule/${String(a.uid).trim()}` : null,
      };
    });

  // Citas canceladas: las marcadas como canceladas en el CRM. Mostramos el
  // motivo/contexto (motivo_gestion) cuando lo haya, para poder revisarlas.
  const citasCanceladas = appointments
    .filter((a) => {
      const lid = a.lead_id ? String(a.lead_id).trim() : null;
      if (lid && demoLeadIds.has(lid)) return false;
      if (isDemoPhone(a.phone)) return false;
      const st = String(a.appointment_status || '').trim().toLowerCase();
      if (st !== 'cancelled' && st !== 'cancelada') return false;
      if (clinicId === 'general') return true;
      const ac = normalizeClinic(a.clinic_id);
      if (ac) return ac === clinicId;
      const lead = lid ? leadMap.get(lid) : null;
      return lead ? normalizeClinic(lead.preferred_clinic_id) === clinicId : false;
    })
    .sort((a, b) => new Date(b.appointment_start || b._createdTime) - new Date(a.appointment_start || a._createdTime))
    .map((a) => {
      const lid = a.lead_id ? String(a.lead_id).trim() : null;
      const lead = lid ? leadMap.get(lid) : null;
      const clinicKey = normalizeClinic(a.clinic_id)
        || (lead ? normalizeClinic(lead.preferred_clinic_id) : null)
        || 'otras';
      return {
        recordId: a._recordId,
        appointmentId: a.appointment_id || null,
        leadId: lid,
        nombre: a.patient_name || lead?.full_name || 'Sin nombre',
        clinicKey,
        clinicRaw: a.clinic_id || lead?.preferred_clinic_id || null,
        appointmentStart: a.appointment_start || null,
        phone: a.phone || lead?.phone || null,
        motivoGestion: a.motivo_gestion || null,
      };
    });

  // Serie temporal de reintentos: N buckets segun la longitud del periodo.
  // Semana => 7 buckets (uno por dia). Mes/90d/enalia => 12 buckets uniformes.
  const _rDays = Math.max(1, Math.ceil((range.end - range.start) / 86400000));
  const _rBucketCount = period === 'week' ? Math.min(_rDays, 7) : Math.min(_rDays, 12);
  const _rBucketSize = _rDays / _rBucketCount;
  const _rBuckets = [];
  for (let i = 0; i < _rBucketCount; i++) {
    const bStart = new Date(range.start.getTime() + i * _rBucketSize * 86400000);
    _rBuckets.push({
      label: bStart.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' }),
      value: 0,
    });
  }
  // Rellenar contando reintentos por bucket usando el mapa por fecha.
  reintentosPorFecha.forEach((count, key) => {
    const parts = key.split('-');
    const d = new Date(parseInt(parts[0]), parseInt(parts[1]) - 1, parseInt(parts[2]));
    const idx = Math.min(
      Math.floor((d - range.start) / (_rBucketSize * 86400000)),
      _rBucketCount - 1
    );
    if (idx >= 0) _rBuckets[idx].value += count;
  });
  const serieReintentos = _rBuckets;

  // --- Repesca: citas agendadas desde callback (call_tasks) ---
  // Corte FIJO desde fechaInicioRepesca (no depende del periodo del dashboard).
  // Un task cuenta si su estado es 'agendado' y su updated_at (ultima edicion)
  // es posterior al corte. Mide cuantas citas sacamos reactivando leads que no
  // agendaron a la primera, y en cuantos intentos de media.
  const repescaCorteMs = fechaInicioRepesca ? new Date(fechaInicioRepesca).getTime() : 0;
  const repescaTasks = tasks.filter((t) => {
    if (String(t.task_status || '').trim().toLowerCase() !== 'agendado') return false;
    const upd = t.updated_at ? new Date(t.updated_at).getTime() : NaN;
    if (!Number.isFinite(upd) || upd < repescaCorteMs) return false;
    if (isDemoPhone(t.phone)) return false;
    const lead = t.lead_id ? leadMap.get(String(t.lead_id).trim()) : null;
    if (lead && isDemoPhone(lead.phone)) return false;
    if (clinicId === 'general') return true;
    const tClinic = normalizeClinic(t.clinic_id)
      || (lead ? normalizeClinic(lead.preferred_clinic_id) : null);
    return tClinic === clinicId;
  });
  const repescaAgendados = repescaTasks.length;
  const repescaIntentosArr = repescaTasks
    .map((t) => Number(t.attempt_count))
    .filter((n) => Number.isFinite(n) && n > 0);
  const repescaLlamadasTotales = repescaIntentosArr.reduce((s, n) => s + n, 0);
  const repescaIntentosMedios = repescaIntentosArr.length > 0
    ? parseFloat((repescaLlamadasTotales / repescaIntentosArr.length).toFixed(1))
    : null;

  const historico = buildHistorico(leads, calls, appointments, clinicId, leadMap, demoLeadIds);

  return {
    periodInfo: describePeriod(period),
    leadsContactados,
    totalLlamadas,
    totalLeads,
    citasAgendadas,
    citasNuevas,
    citasRescate,
    leadsAgendadosNuevos,
    totalLlamadasFacturables,
    repescaAgendados,
    repescaIntentosMedios,
    repescaLlamadasTotales,
    finSemanaAceptan,
    finSemanaAgendados,
    finSemanaPrimera,
    citasAsistidas,
    citasNoShow,
    tasaNoShow,
    asistenciasRecientes,
    llamadasNuevas,
    llamadasReintento,
    leadsConReintento,
    intentosPorLeadNuevo,
    reintentosPorLead,
    serieReintentos,
    citasPendientesConfirmar,
    citasProximas,
    citasCanceladas,
    tiempoContactoMin,
    tiempoRespuestaSeg,
    costeLlamadas,
    callMinutes,
    leadsDelta,
    porClinica,
    ausenciasPorTratamiento,
    comparativaPlataformas,
    evolucion,
    objeciones,
    leadsLlamados,
    segmentos,
    llamadasAtendidas,
    campanas,
    leadsRecientes,
    callbacks,
    topCalls,
    valoracionMedia,
    historico,
    agendamientoPorIntento,
  };
}

function computePrevRange(period) {
  const now = new Date();
  switch (period) {
    case 'week': {
      const day = now.getDay();
      const diff = day === 0 ? 6 : day - 1;
      const thisStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - diff);
      const prevEnd = new Date(thisStart.getTime() - 1);
      const prevStart = new Date(thisStart.getTime() - 7 * 86400000);
      return { start: prevStart, end: prevEnd };
    }
    case 'month': {
      const start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const end = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59);
      return { start, end };
    }
    case 'last_month': {
      const start = new Date(now.getFullYear(), now.getMonth() - 2, 1);
      const end = new Date(now.getFullYear(), now.getMonth() - 1, 0, 23, 59, 59);
      return { start, end };
    }
    case 'last_90': {
      const end = new Date(now.getTime() - 90 * 86400000);
      const start = new Date(end.getTime() - 90 * 86400000);
      return { start, end };
    }
    case 'enalia':
      return { start: new Date(0), end: new Date(0) };
    default:
      return { start: new Date(0), end: new Date(0) };
  }
}

function buildEvolution(periodLeads, periodCalls, periodAppts, range, leadMap, agendadaLeadIds) {
  // No enseñamos rendimiento antes del arranque de Enalia: si el rango del
  // periodo empieza antes de esa fecha, recortamos a ese dia. Asi nunca sale
  // ese salto de "0 → 28 leads" cuando pedimos 90 dias y solo hay actividad
  // desde el 31/08.
  const inicioReal = fechaInicioEnalia ? new Date(fechaInicioEnalia).getTime() : 0;
  const start = new Date(Math.max(range.start.getTime(), inicioReal));
  const end = range.end;
  const days = Math.max(1, Math.ceil((end - start) / 86400000));

  // Bucket size dinamico:
  //   <= 14 dias -> por dia
  //   <= 60 dias -> por semana
  //   > 60 dias  -> por semana (max 16 buckets)
  let bucketSize;
  if (days <= 14) bucketSize = 1;
  else if (days <= 60) bucketSize = 7;
  else bucketSize = Math.max(7, Math.ceil(days / 16));

  const bucketCount = Math.max(1, Math.ceil(days / bucketSize));

  const fmtDia = (d) => d.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' });

  const buckets = [];
  for (let i = 0; i < bucketCount; i++) {
    const bStart = new Date(start.getTime() + i * bucketSize * 86400000);
    const bEnd = new Date(Math.min(start.getTime() + (i + 1) * bucketSize * 86400000, end.getTime()));
    const label = bucketSize >= 7
      ? fmtDia(bStart) + '–' + fmtDia(new Date(bEnd.getTime() - 86400000))
      : fmtDia(bStart);
    buckets.push({ start: bStart, end: bEnd, dia: label, leads: 0, contactados: 0, citas: 0 });
  }

  const contactedIds = new Set();
  periodCalls.forEach((c) => {
    if (c.lead_id && fueAtendida(c)) contactedIds.add(String(c.lead_id).trim());
  });

  periodLeads.forEach((l) => {
    const d = new Date(leadDate(l));
    if (d < start || d > end) return;
    const idx = Math.min(Math.floor((d - start) / (bucketSize * 86400000)), bucketCount - 1);
    if (idx >= 0) {
      const lid = String(l.lead_id).trim();
      buckets[idx].leads++;
      if (contactedIds.has(lid)) buckets[idx].contactados++;
      if (agendadaLeadIds && agendadaLeadIds.has(lid)) buckets[idx].citas++;
    }
  });

  let cumLeads = 0, cumContactados = 0, cumCitas = 0;
  return buckets.map((b) => {
    cumLeads += b.leads;
    cumContactados += b.contactados;
    cumCitas += b.citas;
    return { dia: b.dia, leads: cumLeads, contactados: cumContactados, citas: cumCitas };
  });
}

function buildHistorico(allLeads, allCalls, allAppts, clinicId, leadMap, demoLeadIds) {
  const now = new Date();
  const months = [];
  for (let i = 3; i >= 0; i--) {
    const start = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const end = new Date(now.getFullYear(), now.getMonth() - i + 1, 0, 23, 59, 59);
    months.push({
      start,
      end,
      mes: start.toLocaleDateString('es-ES', { month: 'short', year: '2-digit' }).replace('.', ''),
    });
  }

  return months.map((m) => {
    const mLeads = allLeads.filter((l) => {
      if (isDemoPhone(l.phone)) return false;
      if (!inRange(leadDate(l), m)) return false;
      if (clinicId === 'general') return true;
      return normalizeClinic(l.preferred_clinic_id) === clinicId;
    });

    const callLeadClinic = (c) => {
      const lid = c.lead_id ? String(c.lead_id).trim() : null;
      const lead = lid ? leadMap.get(lid) : null;
      return lead ? normalizeClinic(lead.preferred_clinic_id) : null;
    };

    const mCallsAll = allCalls.filter((c) => {
      if (!inRange(c.started_at, m)) return false;
      if (clinicId === 'general') return true;
      return callLeadClinic(c) === clinicId;
    });

    const mAppts = allAppts.filter((a) => {
      const lid = a.lead_id ? String(a.lead_id).trim() : null;
      if (lid && demoLeadIds.has(lid)) return false;
      if (isDemoPhone(a.phone)) return false;
      const dateField = a.created_at || a._createdTime;
      if (!inRange(dateField, m)) return false;
      if (clinicId === 'general') return true;
      const ac = normalizeClinic(a.clinic_id);
      if (ac) return ac === clinicId;
      const lead = lid ? leadMap.get(lid) : null;
      return lead ? normalizeClinic(lead.preferred_clinic_id) === clinicId : false;
    });

    // Asistidas: por fecha REAL de la cita (appointment_start) y ya pasada,
    // no por cuando se agendo. 'citas' (agendadas) si va por created_at.
    const ahoraHistMs = Date.now();
    const mAsist = allAppts.filter((a) => {
      const lid = a.lead_id ? String(a.lead_id).trim() : null;
      if (lid && demoLeadIds.has(lid)) return false;
      if (isDemoPhone(a.phone)) return false;
      if (!a.appointment_start) return false;
      const t = new Date(a.appointment_start).getTime();
      if (!Number.isFinite(t) || t > ahoraHistMs) return false;
      if (!inRange(a.appointment_start, m)) return false;
      if (clinicId === 'general') return true;
      const ac = normalizeClinic(a.clinic_id);
      if (ac) return ac === clinicId;
      const lead = lid ? leadMap.get(lid) : null;
      return lead ? normalizeClinic(lead.preferred_clinic_id) === clinicId : false;
    });

    const leads = mLeads.length;
    const citas = mAppts.length;
    const asistidas = mAsist.filter(asistioACita).length || null;

    const secs = mCallsAll.reduce((s, c) => s + (Number(c.duration_seconds) || 0), 0);
    const coste = parseFloat(((secs / 60) * defaultConfig.costePorMinuto).toFixed(1));
    const eurPorCita = citas > 0 ? parseFloat((coste / citas).toFixed(2)) : null;

    return {
      mes: m.mes.charAt(0).toUpperCase() + m.mes.slice(1),
      leads,
      citas,
      asistidas,
      coste,
      eurPorCita,
    };
  });
}
