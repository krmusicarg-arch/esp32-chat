export const foldBirthday = value => String(value || "").normalize("NFD")
  .replace(/\p{Diacritic}/gu, "").toLowerCase();
export function isBirthdayContent(value) {
  const s = foldBirthday(value);
  return /\b(?:cumpleanos|cumpleanios|birthday|fecha de nacimiento)\b/.test(s)
    || /\b(?:cumple|cumplen|cumpleano)\s+(?:de\b|el\b|la\b|anos\b|\d)/.test(s)
    || /\b(?:nacio|nacido|nacida)\s+(?:el|en)\b/.test(s);
}
export function isBirthdayRequest(value) {
  const s = foldBirthday(value);
  return isBirthdayContent(s) || /\b(?:cuando|que dia|quien(?:es)?)\s+(?:es el cumple(?:anos)?|cumple(?:n)?|nacio)\b/.test(s)
    || /\bcumple(?:n)?\s+(?:[a-z]+\s+){0,3}el\s+\d/.test(s);
}
