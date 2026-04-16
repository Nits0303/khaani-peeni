/** Amounts are stored in minor units (e.g. paise). */
export const formatMoney = (symbol: string, minorUnits: number): string => {
  const v = (minorUnits / 100).toFixed(2);
  return `${symbol}${v}`;
};
