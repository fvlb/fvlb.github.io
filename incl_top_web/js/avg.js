// Moving average + max deviation (port of myType in uMain.pas).
(function (global) {
  'use strict';

  var ARRAY_SIZE = 100;

  function Averager() {
    this.arr = new Float64Array(ARRAY_SIZE + 1);
    this.arrPos = 0;
    this.delta = 0;
    this.last = 0;
    this.avg = 0;
    this.size = 0; // AVG_SIZE: 0 = off, 20 = "Усреднять за 20 значений"
  }

  Averager.prototype.addValue = function (value) {
    var i, summ, t;
    this.last = value;
    this.arr[this.arrPos] = value;
    this.arrPos++;
    if (this.arrPos > this.size) this.arrPos = 1;

    this.delta = 0;
    this.avg = value;
    if (this.size > 0) {
      summ = 0;
      for (i = 1; i <= this.size; i++) summ += this.arr[i];
      t = summ / this.size;
      for (i = 1; i <= this.size; i++) {
        this.delta = Math.max(this.delta, Math.abs(this.arr[i] - t));
      }
      this.delta = Math.min(999, this.delta);
      this.avg = t;
    }
  };

  Averager.prototype.getAvgInt = function () {
    return Math.round(this.avg);
  };

  Averager.prototype.getAvgString = function () {
    return String(Math.round(this.avg));
  };

  Averager.prototype.clear = function () {
    for (var i = 1; i <= this.size; i++) this.arr[i] = 0;
    this.last = 0;
    this.delta = 0;
    this.avg = 0;
    this.arrPos = 0;
  };

  global.Averager = Averager;
})(typeof window !== 'undefined' ? window : globalThis);
