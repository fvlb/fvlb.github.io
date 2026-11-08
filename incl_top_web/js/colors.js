// Gradient colors (port of uGradientcolor.pas). Returns CSS '#rrggbb'.
(function (global) {
  'use strict';

  function pigment(p1, p2, percent) {
    var r = Math.round((p2 - p1) * percent + p1);
    return Math.max(0, Math.min(255, r));
  }

  function gradient2(c1, c2, percent) {
    percent = Math.max(0, Math.min(1, percent));
    return 'rgb(' +
      pigment(c1[0], c2[0], percent) + ',' +
      pigment(c1[1], c2[1], percent) + ',' +
      pigment(c1[2], c2[2], percent) + ')';
  }

  function gradient3(c1, c2, c3, percent) {
    if (percent < 0.5) return gradient2(c1, c2, percent * 2);
    return gradient2(c2, c3, (percent - 0.5) * 2);
  }

  // error degrees 0..4: green-yellow-red
  function gradientColor04(value) {
    var v = (Math.max(0.5, Math.min(value, 3.5)) - 0.5) / 3;
    return gradient3([100, 190, 120], [255, 230, 130], [250, 100, 110], v);
  }

  // tilt angle 0..90: green-red-blue
  function gradientColor90(value) {
    var v = Math.max(0, Math.min(value, 90)) / 90;
    v = Math.sqrt(v);
    return gradient3([170, 220, 180], [255, 120, 150], [30, 180, 240], v);
  }

  // A0 table angle 0..240: blue-white-red
  function gradientColor240(value) {
    var v = Math.max(0, Math.min(value, 240)) / 240;
    return gradient3([100, 140, 200], [255, 255, 255], [250, 100, 100], v);
  }

  global.Colors = {
    gradientColor04: gradientColor04,
    gradientColor90: gradientColor90,
    gradientColor240: gradientColor240
  };
})(typeof window !== 'undefined' ? window : globalThis);
