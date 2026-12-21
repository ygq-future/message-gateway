const CN_ID_WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2] as const;
const CN_ID_CHECK_CODES = '10X98765432';

export function isValidCnIdCard(value: string): boolean {
  if (!/^\d{17}[\dXx]$/.test(value)) return false;

  const year = Number(value.slice(6, 10));
  const month = Number(value.slice(10, 12));
  const day = Number(value.slice(12, 14));
  if (year < 1800 || year > 2099 || month < 1 || month > 12 || day < 1) return false;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > daysInMonth) return false;

  let sum = 0;
  for (let i = 0; i < 17; i += 1) {
    const digit = Number(value[i]);
    const weight = CN_ID_WEIGHTS[i];
    if (!Number.isInteger(digit) || weight === undefined) return false;
    sum += digit * weight;
  }
  const expected = CN_ID_CHECK_CODES[sum % 11];
  return expected !== undefined && expected === value[17]?.toUpperCase();
}

export function isValidLuhn(value: string): boolean {
  const digits = value.replace(/[\s-]/g, '');
  if (!/^\d{12,19}$/.test(digits)) return false;
  if (new Set(digits).size < 2) return false;

  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    const digit = Number(digits[i]);
    if (!Number.isInteger(digit)) return false;
    let contribution = digit;
    if (double) {
      contribution = digit * 2;
      if (contribution > 9) contribution -= 9;
    }
    sum += contribution;
    double = !double;
  }
  return sum % 10 === 0;
}
