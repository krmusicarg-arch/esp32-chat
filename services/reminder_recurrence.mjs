const fold = value => String(value || "").toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "");

export function requestedRecurrence(question) {
  const s = fold(question);
  if (/\b(?:diariamente|diario|todos los dias|cada dia|cada manana|cada noche)\b/.test(s)) return "daily";
  if (/\b(?:mensualmente|cada mes|todos los meses)\b/.test(s)) return "monthly";
  if (/\b(?:semanalmente|cada semana|todas? las semanas|todos los semanas|(?:todos los|todos|cada|cada el|cada la)\s+(?:lunes|martes|miercoles|jueves|viernes|sabados?|domingos?))\b/.test(s)) return "weekly";
  return null;
}

export function isOneOffReminderRequest(question) {
  const s = fold(question).trim().replace(/^[¿¡]+/, "");
  return /^(?:recordame|recorda|recuerdame|recuerda|acordame|no te olvides|no olvidarme)\b/.test(s)
    && !requestedRecurrence(s)
    && !/\b(?:que|cuales|cuantos)\s+(?:recordatorios|tareas|pendientes)\b/.test(s);
}
