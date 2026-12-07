// Representative dates; Moscow, 55.76° N / 37.62° E, UTC+3.
function courtyardSun(month, hour) {
  const day = [80, 172, 355][month];
  const rad = Math.PI / 180;
  const phase = 2 * Math.PI * (day - 81) / 364;
  const equationMinutes = 9.87 * Math.sin(2 * phase) - 7.53 * Math.cos(phase) - 1.5 * Math.sin(phase);
  const angle = (15 * (hour - 12) + 37.62 - 45 + equationMinutes / 4) * rad;
  const lat = 55.76 * rad, dec = 23.44 * Math.sin(2 * Math.PI * (day - 81) / 365) * rad;
  const up = Math.sin(lat)*Math.sin(dec) + Math.cos(lat)*Math.cos(dec)*Math.cos(angle);
  const south = Math.sin(lat)*Math.cos(dec)*Math.cos(angle) - Math.cos(lat)*Math.sin(dec);
  const east = -Math.cos(dec)*Math.sin(angle);
  return {up, south, east};
}
const loggia = { parapet: 1.10, ceiling: 2.63, front: [[24,38],[206,38],[482,99]] };
