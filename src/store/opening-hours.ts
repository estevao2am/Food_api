// Horário de funcionamento das lojas: se estão abertas agora, quando fecham e
// quando voltam a abrir, com pausas (intervalos ao longo do dia), pausas
// rápidas do dono, encerramentos por datas e horários que passam da
// meia-noite. As horas são sempre as de Lisboa (com a mudança de hora).
//
// O MESMO ficheiro existe na API (src/store/opening-hours.ts) e no web
// (src/lib/opening-hours.ts), para os dois darem sempre a mesma resposta.
// Se mudar um, copie-o para o outro. Sem dependências.

export const STORE_TIME_ZONE = 'Europe/Lisbon';

export const WEEKDAYS = [
  'mon',
  'tue',
  'wed',
  'thu',
  'fri',
  'sat',
  'sun',
] as const;
export type Weekday = (typeof WEEKDAYS)[number];

/** Um período aberto, em "HH:MM". Se `close` <= `open`, termina no dia seguinte. */
export type TimeRange = { open: string; close: string };
/** Os períodos de cada dia da semana; um dia sem períodos é de folga. */
export type WeeklyHours = Record<Weekday, TimeRange[]>;
/** Encerramento entre duas datas ("AAAA-MM-DD", inclusive), ex.: férias. */
export type StoreClosure = { from: string; to: string; reason?: string | null };

export type StoreAvailability = {
  /** null = sem horário definido: aberta a qualquer hora (ex.: loja online). */
  opening_hours?: WeeklyHours | null;
  closures?: StoreClosure[] | null;
  /** Pausa do dono: não recebe pedidos até esta hora. */
  paused_until?: string | Date | null;
  /** Fechada até o dono reabrir. */
  temporarily_closed?: boolean | null;
};

export type StoreStatus =
  | { open: true; reason: 'always' }
  | { open: true; reason: 'hours'; closesAt: Date }
  | { open: false; reason: 'temporarily_closed' }
  | { open: false; reason: 'paused'; until: Date; opensAt: Date | null }
  | {
      open: false;
      reason: 'closure';
      closure: StoreClosure;
      opensAt: Date | null;
    }
  | { open: false; reason: 'hours'; opensAt: Date | null };

export type OpenInterval = { start: Date; end: Date };

/** Limites do que se aceita ao guardar. */
export const MAX_RANGES_PER_DAY = 3;
export const MAX_CLOSURES = 30;
export const MAX_CLOSURE_DAYS = 366;
export const MAX_CLOSURE_REASON = 60;

/** Até onde se procura a próxima abertura (encerramentos longos incluídos). */
const LOOKAHEAD_DAYS = MAX_CLOSURE_DAYS + 8;
const DAY_MINUTES = 24 * 60;

// ---------- Horas e datas ----------

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** "HH:MM" → minutos desde a meia-noite (null se inválido). */
export function parseTime(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const match = TIME_RE.exec(value);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

function isValidDate(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return (
    date.getUTCFullYear() === y &&
    date.getUTCMonth() === m - 1 &&
    date.getUTCDate() === d
  );
}

/** Soma dias a uma data "AAAA-MM-DD". */
export function addDays(day: string, days: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Dias entre duas datas "AAAA-MM-DD" (b - a). */
function daysBetween(a: string, b: string): number {
  const [ya, ma, da] = a.split('-').map(Number);
  const [yb, mb, db] = b.split('-').map(Number);
  return Math.round(
    (Date.UTC(yb, mb - 1, db) - Date.UTC(ya, ma - 1, da)) / 86_400_000,
  );
}

export function weekdayOf(day: string): Weekday {
  const [y, m, d] = day.split('-').map(Number);
  const sundayFirst = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return WEEKDAYS[(sundayFirst + 6) % 7];
}

const partsFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: STORE_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** A data ("AAAA-MM-DD") e a hora (minutos) em Lisboa de um instante. */
export function lisbonParts(date: Date): { day: string; minutes: number } {
  const parts: Record<string, string> = {};
  for (const part of partsFormat.formatToParts(date)) {
    parts[part.type] = part.value;
  }
  return {
    day: `${parts.year}-${parts.month}-${parts.day}`,
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

/** Diferença entre a hora de Lisboa e a UTC nesse instante (ms). */
function lisbonOffsetMs(date: Date): number {
  const { day, minutes } = lisbonParts(date);
  const [y, m, d] = day.split('-').map(Number);
  const asUtc = Date.UTC(y, m - 1, d, Math.floor(minutes / 60), minutes % 60);
  const wholeMinute = date.getTime() - (date.getTime() % 60_000);
  return asUtc - wholeMinute;
}

/** O instante de uma hora de Lisboa ("AAAA-MM-DD" + minutos, até 24:00). */
export function lisbonTime(day: string, minutes: number): Date {
  const extraDays = Math.floor(minutes / DAY_MINUTES);
  const date = addDays(day, extraDays);
  const rest = minutes - extraDays * DAY_MINUTES;
  const [y, m, d] = date.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d, Math.floor(rest / 60), rest % 60);
  // Duas passagens: a primeira pode cair do outro lado da mudança de hora
  const first = guess - lisbonOffsetMs(new Date(guess));
  return new Date(guess - lisbonOffsetMs(new Date(first)));
}

function toDate(value: string | Date | null | undefined): Date | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

// ---------- Validação (ao guardar) ----------

/** Mensagem de erro, ou null se o horário estiver bem. */
export function validateWeeklyHours(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return 'O horário tem de ter os 7 dias da semana.';
  }
  const hours = value as Record<string, unknown>;
  const extra = Object.keys(hours).filter(
    (key) => !(WEEKDAYS as readonly string[]).includes(key),
  );
  if (extra.length) return `Dia desconhecido no horário: ${extra[0]}.`;

  for (const [index, day] of WEEKDAYS.entries()) {
    const ranges = hours[day];
    if (!Array.isArray(ranges)) {
      return 'O horário tem de ter os 7 dias da semana.';
    }
    if (ranges.length > MAX_RANGES_PER_DAY) {
      return `No máximo ${MAX_RANGES_PER_DAY} períodos por dia.`;
    }
    const parsed: { open: number; close: number }[] = [];
    for (const range of ranges as unknown[]) {
      const open = parseTime((range as TimeRange | null)?.open);
      const close = parseTime((range as TimeRange | null)?.close);
      if (open === null || close === null) {
        return 'As horas têm de estar no formato HH:MM.';
      }
      parsed.push({ open, close });
    }
    parsed.sort((a, b) => a.open - b.open);

    // Ao longo do dia (o que passa da meia-noite conta até 24:00 + o resto)
    for (const [i, range] of parsed.entries()) {
      const end =
        range.close > range.open ? range.close : range.close + DAY_MINUTES;
      if (range.close === range.open && parsed.length > 1) {
        return 'Um período de 24 horas tem de ser o único desse dia.';
      }
      const next = parsed[i + 1];
      if (next && next.open < end) {
        return 'Os períodos de um dia não se podem sobrepor.';
      }
      // O que passa da meia-noite não pode entrar no primeiro período do dia seguinte
      if (end > DAY_MINUTES) {
        const following = (hours[WEEKDAYS[(index + 1) % 7]] as TimeRange[])
          .map((r) => parseTime(r?.open))
          .filter((m): m is number => m !== null);
        if (following.some((open) => open < end - DAY_MINUTES)) {
          return 'Um período que passa da meia-noite sobrepõe-se ao dia seguinte.';
        }
      }
    }
  }
  return null;
}

/** Mensagem de erro, ou null se os encerramentos estiverem bem. */
export function validateClosures(value: unknown): string | null {
  if (!Array.isArray(value)) return 'Os encerramentos têm de ser uma lista.';
  if (value.length > MAX_CLOSURES) {
    return `No máximo ${MAX_CLOSURES} encerramentos.`;
  }
  for (const item of value as unknown[]) {
    const closure = item as StoreClosure | null;
    if (!closure || !isValidDate(closure.from) || !isValidDate(closure.to)) {
      return 'As datas dos encerramentos têm de estar no formato AAAA-MM-DD.';
    }
    if (closure.to < closure.from) {
      return 'Um encerramento não pode acabar antes de começar.';
    }
    if (daysBetween(closure.from, closure.to) >= MAX_CLOSURE_DAYS) {
      return `Um encerramento pode durar no máximo ${MAX_CLOSURE_DAYS} dias.`;
    }
    if (
      closure.reason != null &&
      (typeof closure.reason !== 'string' ||
        closure.reason.length > MAX_CLOSURE_REASON)
    ) {
      return `O motivo pode ter até ${MAX_CLOSURE_REASON} caracteres.`;
    }
  }
  return null;
}

// ---------- Estado ----------

/** Sem horário definido: aberta todos os dias, a toda a hora. */
const ALWAYS: WeeklyHours = Object.fromEntries(
  WEEKDAYS.map((day) => [day, [{ open: '00:00', close: '00:00' }]]),
) as WeeklyHours;

function closureOn(
  closures: StoreClosure[] | null | undefined,
  day: string,
): StoreClosure | null {
  return closures?.find((c) => c.from <= day && day <= c.to) ?? null;
}

/**
 * Os períodos abertos (instantes reais), dos dias em Lisboa de `fromDay` em
 * diante, sem os dias de encerramento, por ordem e já juntos quando seguidos
 * (ex.: 20:00–00:00 e 00:00–02:00 do dia seguinte).
 */
function intervalsFrom(
  store: StoreAvailability,
  fromDay: string,
  days: number,
): OpenInterval[] {
  const hours = store.opening_hours ?? ALWAYS;
  const intervals: OpenInterval[] = [];
  for (let i = 0; i < days; i++) {
    const day = addDays(fromDay, i);
    if (closureOn(store.closures, day)) continue;
    for (const range of hours[weekdayOf(day)] ?? []) {
      const open = parseTime(range.open);
      const close = parseTime(range.close);
      if (open === null || close === null) continue;
      const end = close > open ? close : close + DAY_MINUTES;
      intervals.push({
        start: lisbonTime(day, open),
        end: lisbonTime(day, end),
      });
    }
  }
  intervals.sort((a, b) => a.start.getTime() - b.start.getTime());

  const merged: OpenInterval[] = [];
  for (const interval of intervals) {
    const last = merged[merged.length - 1];
    if (last && interval.start.getTime() <= last.end.getTime()) {
      if (interval.end > last.end) last.end = interval.end;
    } else {
      merged.push({ ...interval });
    }
  }
  return merged;
}

/**
 * Os períodos em que a loja recebe pedidos, de `from` até `days` dias depois:
 * horário, encerramentos e a pausa do dono (cortada no início).
 */
export function openingIntervals(
  store: StoreAvailability,
  from: Date,
  days = 7,
): OpenInterval[] {
  if (store.temporarily_closed) return [];
  const pausedUntil = toDate(store.paused_until);
  const notBefore = pausedUntil && pausedUntil > from ? pausedUntil : from;
  // Começa no dia anterior: um período da véspera pode passar da meia-noite
  const firstDay = addDays(lisbonParts(from).day, -1);
  return intervalsFrom(store, firstDay, days + 2)
    .filter((i) => i.end > notBefore)
    .map((i) => ({
      start: i.start < notBefore ? notBefore : i.start,
      end: i.end,
    }))
    .filter((i) => i.start < addDaysTo(from, days));
}

function addDaysTo(date: Date, days: number) {
  return new Date(date.getTime() + days * 86_400_000);
}

/** Quando volta a abrir depois de `after` (o próprio `after`, se aberta). */
export function nextOpening(
  store: StoreAvailability,
  after: Date,
): Date | null {
  if (store.temporarily_closed) return null;
  // Por janelas de uma semana: quase sempre abre na primeira, e só um
  // encerramento longo obriga a ir mais à frente
  const WINDOW = 8;
  for (let offset = 0; offset < LOOKAHEAD_DAYS; offset += WINDOW) {
    const found = openingIntervals(store, addDaysTo(after, offset), WINDOW)[0];
    if (found) return found.start;
  }
  return null;
}

/** A loja recebe pedidos nesse instante. */
export function isOpenAt(store: StoreAvailability, at: Date): boolean {
  const first = openingIntervals(store, at, 1)[0];
  return !!first && first.start <= at && at < first.end;
}

/** O estado da loja agora: aberta (até quando) ou fechada (porquê, e quando abre). */
export function storeStatus(
  store: StoreAvailability,
  now: Date = new Date(),
): StoreStatus {
  if (store.temporarily_closed) {
    return { open: false, reason: 'temporarily_closed' };
  }
  const pausedUntil = toDate(store.paused_until);
  if (pausedUntil && pausedUntil > now) {
    return {
      open: false,
      reason: 'paused',
      until: pausedUntil,
      opensAt: nextOpening(store, pausedUntil),
    };
  }
  const closure = closureOn(store.closures, lisbonParts(now).day);
  if (closure) {
    return {
      open: false,
      reason: 'closure',
      closure,
      opensAt: nextOpening(store, now),
    };
  }

  const current = openingIntervals(store, now, 1)[0];
  const openNow = !!current && current.start <= now && now < current.end;
  if (!store.opening_hours) {
    return { open: true, reason: 'always' };
  }
  if (openNow) return { open: true, reason: 'hours', closesAt: current.end };
  return { open: false, reason: 'hours', opensAt: nextOpening(store, now) };
}

/** Os encerramentos que ainda não acabaram (para guardar sem lixo). */
export function upcomingClosures(
  closures: StoreClosure[] | null | undefined,
  now: Date = new Date(),
): StoreClosure[] {
  const today = lisbonParts(now).day;
  return (closures ?? [])
    .filter((c) => c.to >= today)
    .sort((a, b) => a.from.localeCompare(b.from));
}
