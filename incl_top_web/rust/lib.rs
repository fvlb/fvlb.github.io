// Calibration math for the inclinometer web app.
// Port of uCalcIncl.pas (Lazarus) -> WebAssembly (C ABI, no wasm-bindgen).
//
// getCoefIncl: least-squares fit of the 4x3 magnetometer correction matrix
// from a table of measured points.  All angles in degrees on the wire,
// trigonometry internally in radians (f64 like the Pascal `double`).

#![allow(clippy::needless_range_loop)]

use std::f64::consts::PI;

const MAX_POINTS: usize = 128;
const COEF_CNT: usize = 24;
const MAGN_ANGLE: f64 = 70.0; // magnetic field inclination at Ust-Kamenogorsk

const DEG: f64 = PI / 180.0;
const RAD: f64 = 180.0 / PI;

/// Point layout (must match CalcPoint in calc.js / TcalcPoint in Pascal):
/// x, y, z, ax, ay, az, a0, roll, incl, azim, err  (11 x f64)
const STRIDE: usize = 11;

pub struct CalcPoint {
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub ax: f64,
    pub ay: f64,
    pub az: f64,
    pub a0: f64,
    pub roll: f64,
    pub incl: f64,
    pub azim: f64,
    pub err: f64,
}

/// Invert a symmetric 4x4 matrix in place (Gauss-Jordan, partial pivoting).
/// Returns true on success, false when the matrix is singular.
fn inv4(m: &mut [[f64; 4]; 4]) -> bool {
    let mut inv = [[0.0f64; 4]; 4];
    for i in 0..4 {
        inv[i][i] = 1.0;
    }

    // scale for the singularity test
    let mut scale = 0.0f64;
    for i in 0..4 {
        scale = scale.max(m[i][i].abs());
    }
    if scale <= 0.0 {
        return false;
    }
    let eps = 1e-12 * scale;

    for col in 0..4 {
        // pivot search
        let mut piv = col;
        let mut best = m[col][col].abs();
        for r in col + 1..4 {
            let v = m[r][col].abs();
            if v > best {
                best = v;
                piv = r;
            }
        }
        if best <= eps {
            return false;
        }
        if piv != col {
            m.swap(piv, col);
            inv.swap(piv, col);
        }
        let d = m[col][col];
        for j in 0..4 {
            m[col][j] /= d;
            inv[col][j] /= d;
        }
        for r in 0..4 {
            if r == col {
                continue;
            }
            let f = m[r][col];
            if f != 0.0 {
                for j in 0..4 {
                    m[r][j] -= f * m[col][j];
                    inv[r][j] -= f * inv[col][j];
                }
            }
        }
    }
    *m = inv;
    true
}

/// Core calculation.  `pts` is read/write (roll/incl/err are filled in),
/// `coefs` receives 24 calibration coefficients.
/// Return: 1 = ok, 2 = matrix singular, 3 = incorrect data.
fn calc_core(pts: &mut [CalcPoint], n: usize, incl_by_angle: bool, coefs: &mut [f64]) -> i32 {
    if n < 3 || n > MAX_POINTS || coefs.len() < COEF_CNT {
        return 3;
    }

    let defx = (MAGN_ANGLE * DEG).cos();
    let defz = (MAGN_ANGLE * DEG).sin();

    // theoretical field + actual measurements
    let mut at = [[0.0f64; 3]; MAX_POINTS];
    let mut af = [[0.0f64; 4]; MAX_POINTS];

    for (i, p) in pts.iter().enumerate().take(n) {
        let cm = -p.a0;
        let (nc, kr) = if incl_by_angle {
            (90.0 * (1.0 + p.az / 16384.0), -(p.ay.atan2(p.ax) * RAD))
        } else {
            (
                (p.ay.hypot(p.ax)).atan2(-p.az) * RAD,
                -(p.ay.atan2(p.ax) * RAD),
            )
        };

        // body -> field: compass turn
        let mut hx = defx * (cm * DEG).cos();
        let mut hy = -defx * (cm * DEG).sin();

        // tilt turn
        let (s, c) = ((nc * DEG).sin(), (nc * DEG).cos());
        let t = hx * c - defz * s;
        let hz = hx * s + defz * c;
        hx = t;

        // body turn
        let (s, c) = ((kr * DEG).sin(), (kr * DEG).cos());
        let t = hx * c + hy * s;
        hy = -hx * s + hy * c;
        hx = t;

        at[i] = [hx, hy, hz];
        af[i] = [p.x, p.y, p.z, 1.0];
    }

    // normal equations:  ata = Af^T * Af (4x4),  atb = Af^T * At (4x3)
    let mut ata = [[0.0f64; 4]; 4];
    let mut atb = [[0.0f64; 3]; 4];
    for i in 0..n {
        for k in 0..4 {
            for l in 0..4 {
                ata[k][l] += af[i][k] * af[i][l];
            }
            for l in 0..3 {
                atb[k][l] += af[i][k] * at[i][l];
            }
        }
    }

    if !inv4(&mut ata) {
        return 2;
    }

    // X = (Af^T Af)^-1 * (Af^T At)   -> 4x3
    let mut x = [[0.0f64; 3]; 4];
    for k in 0..4 {
        for l in 0..3 {
            let mut s = 0.0;
            for m in 0..4 {
                s += ata[k][m] * atb[m][l];
            }
            x[k][l] = s;
        }
    }

    // azimuth error per point, computed like the firmware does
    for (i, p) in pts.iter_mut().enumerate().take(n) {
        // body rotation ("поворот корпуса"), normalized to 0..359
        p.roll = p.ay.atan2(p.ax) * RAD;
        if (p.roll < 0.0) {
            p.roll += 360.0;
        }
        p.incl = if incl_by_angle {
            90.0 * (1.0 + p.az / 16384.0)
        } else {
            (p.ay.hypot(p.ax)).atan2(-p.az) * RAD
        };

        let mut hx = x[0][0] * af[i][0] + x[1][0] * af[i][1] + x[2][0] * af[i][2] + x[3][0];
        let mut hy = x[0][1] * af[i][0] + x[1][1] * af[i][1] + x[2][1] * af[i][2] + x[3][1];
        let hz = x[0][2] * af[i][0] + x[1][2] * af[i][1] + x[2][2] * af[i][2] + x[3][2];

        // derotate: -roll first
        let (s, c) = ((-p.roll * DEG).sin(), (-p.roll * DEG).cos());
        let t = hx * c - hy * s;
        hy = hx * s + hy * c;
        hx = t;

        // derotate: -incl
        let (s, c) = ((-p.incl * DEG).sin(), (-p.incl * DEG).cos());
        hx = hx * c - hz * s;

        let mut t = hy.atan2(hx);
        if t < 0.0 {
            t += 2.0 * PI;
        }
        t = t * RAD - p.a0;
        if t > 300.0 {
            t -= 360.0;
        }
        p.err = t;
    }

    // 24 coefficients: 12 magnetometer matrix (4 per output axis) + 12 identity
    for l in 0..3 {
        for k in 0..4 {
            coefs[l * 4 + k] = x[k][l];
        }
    }
    for i in 12..COEF_CNT {
        coefs[i] = 0.0;
    }
    coefs[12] = 1.0;
    coefs[17] = 1.0;
    coefs[22] = 1.0;

    1
}

// ---- C ABI for the JS host ----

#[no_mangle]
pub extern "C" fn calc_alloc(len: usize) -> *mut f64 {
    let v = vec![0.0f64; len];
    Box::leak(v.into_boxed_slice()).as_mut_ptr()
}

#[no_mangle]
pub unsafe extern "C" fn calc_free(ptr: *mut f64, len: usize) {
    if !ptr.is_null() {
        drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr, len)));
    }
}

/// pts: n*11 doubles (see STRIDE), coefs: 24 doubles.
/// incl_by_angle: 1 = "Наклон углами" (ADIS16201 mode), 0 = from accel vector.
/// Returns 1 ok / 2 singular / 3 incorrect data.
#[no_mangle]
pub unsafe extern "C" fn calc_run(
    pts: *mut f64,
    n: usize,
    incl_by_angle: i32,
    coefs: *mut f64,
) -> i32 {
    if pts.is_null() || coefs.is_null() || n == 0 || n > MAX_POINTS {
        return 3;
    }
    let raw = std::slice::from_raw_parts_mut(pts, n * STRIDE);
    let mut points: Vec<CalcPoint> = raw
        .chunks_exact(STRIDE)
        .map(|c| CalcPoint {
            x: c[0],
            y: c[1],
            z: c[2],
            ax: c[3],
            ay: c[4],
            az: c[5],
            a0: c[6],
            roll: c[7],
            incl: c[8],
            azim: c[9],
            err: c[10],
        })
        .collect();

    let mut out = vec![0.0f64; COEF_CNT];
    let res = calc_core(&mut points, n, incl_by_angle != 0, &mut out);

    // write back roll/incl/err into the shared buffer
    for (i, p) in points.iter().enumerate().take(n) {
        raw[i * STRIDE + 7] = p.roll;
        raw[i * STRIDE + 8] = p.incl;
        raw[i * STRIDE + 9] = p.azim;
        raw[i * STRIDE + 10] = p.err;
    }
    std::slice::from_raw_parts_mut(coefs, COEF_CNT).copy_from_slice(&out);
    res
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inv4_identity() {
        let mut m = [[0.0; 4]; 4];
        for i in 0..4 {
            m[i][i] = 1.0;
        }
        assert!(inv4(&mut m));
        for i in 0..4 {
            for j in 0..4 {
                assert_eq!(m[i][j], if i == j { 1.0 } else { 0.0 });
            }
        }
    }
}
