/** Datas no fuso do consultório (env.TIMEZONE, São Paulo). ISO no fio; "AAAA-MM-DD" e "HH:MM" na tela. */

const formatos = new Map<string, Intl.DateTimeFormat>();

function formato(tz: string): Intl.DateTimeFormat {
  let f = formatos.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    formatos.set(tz, f);
  }
  return f;
}

function partes(ms: number, tz: string): { ano: number; mes: number; dia: number; hora: number; minuto: number; segundo: number } {
  const p = formato(tz).formatToParts(new Date(ms));
  const n = (t: string) => Number(p.find((x) => x.type === t)?.value ?? "0");
  return { ano: n("year"), mes: n("month"), dia: n("day"), hora: n("hour") % 24, minuto: n("minute"), segundo: n("second") };
}

const dois = (n: number) => String(n).padStart(2, "0");

/** "AAAA-MM-DD" do instante no fuso. */
export function diaNoFuso(instante: Date | string | number, tz: string): string {
  const ms = new Date(instante).getTime();
  const p = partes(ms, tz);
  return `${p.ano}-${dois(p.mes)}-${dois(p.dia)}`;
}

/** "HH:MM" do instante no fuso; "" se a data não vale. */
export function horaNoFuso(instante: string, tz: string): string {
  const ms = new Date(instante).getTime();
  if (!Number.isFinite(ms)) return "";
  const p = partes(ms, tz);
  return `${dois(p.hora)}:${dois(p.minuto)}`;
}

/** Diferença (ms) entre a hora local do fuso e UTC naquele instante. */
function deslocamento(ms: number, tz: string): number {
  const p = partes(ms, tz);
  const comoUtc = Date.UTC(p.ano, p.mes - 1, p.dia, p.hora, p.minuto, p.segundo);
  return comoUtc - Math.floor(ms / 1000) * 1000;
}

/** Instante (ms) da meia-noite de `dia` ("AAAA-MM-DD") no fuso. */
export function meiaNoite(dia: string, tz: string): number {
  const [a, m, d] = dia.split("-").map(Number) as [number, number, number];
  const ingenuo = Date.UTC(a, m - 1, d, 0, 0, 0);
  let ms = ingenuo - deslocamento(ingenuo, tz);
  // Segunda volta para dias com mudança de horário.
  ms = ingenuo - deslocamento(ms, tz);
  return ms;
}

/** Dia de hoje no fuso e o intervalo [de, ate) em ISO para a agenda. */
export function intervaloDoDia(agora: Date, tz: string): { dia: string; de: string; ate: string } {
  const dia = diaNoFuso(agora, tz);
  const de = meiaNoite(dia, tz);
  const amanha = diaNoFuso(de + 36 * 3600_000, tz);
  return { dia, de: new Date(de).toISOString(), ate: new Date(meiaNoite(amanha, tz)).toISOString() };
}
